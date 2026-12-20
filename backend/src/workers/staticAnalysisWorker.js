import { parentPort, workerData } from "node:worker_threads";

import { CODE_ANALYSIS_LIMITS } from "../config/codeAnalysisConfig.js";
import { parseSourceFile } from "../services/codeAnalysis/astParser.js";
import { sanitizeRelativeFilePathForError } from "../services/codeAnalysis/astParserError.js";
import { extractApiCallsFromParsedFile } from "../services/codeAnalysis/apiCalls/apiCallExtractor.js";
import { extractPropertyReferencesFromParsedFile } from "../services/codeAnalysis/propertyRefs/propertyReferenceExtractor.js";
import { compareSpecifications } from "../services/comparisonEngine.js";
import { correlateChangesWithCode } from "../services/codeAnalysis/correlation/changeCodeCorrelator.js";

/**
 * Trusted worker-thread entrypoint for static JS/TS AST analysis and OpenAPI correlation.
 * Strictly NEVER executes, imports, evaluates, or spawns child processes on uploaded source code.
 * All outputs returned over parentPort are strictly JSON-safe (no raw ts.Node AST objects).
 */
const runStaticAnalysis = (payload) => {
    if (!payload || typeof payload !== "object") {
        throw new Error("Worker payload must be an object");
    }

    const files = Array.isArray(payload.files) ? payload.files : [];
    const options = payload.options && typeof payload.options === "object" ? payload.options : {};
    const oldSpec = payload.oldSpec ?? null;
    const newSpec = payload.newSpec ?? null;

    const maxFiles = Math.min(
        files.length,
        CODE_ANALYSIS_LIMITS.MAX_FILES_PER_ANALYSIS
    );

    const fileAnalyses = [];
    const diagnostics = [];
    const workerWarnings = [];
    let filesSkipped = 0;

    for (let i = 0; i < maxFiles; i += 1) {
        const entry = files[i];
        if (!entry || typeof entry.filePath !== "string" || typeof entry.content !== "string") {
            filesSkipped += 1;
            continue;
        }

        const safePath = sanitizeRelativeFilePathForError(entry.filePath);

        try {
            const parsed = parseSourceFile({
                filePath: entry.filePath,
                content: entry.content,
                options: {
                    includeDeclarationFiles: Boolean(options.includeDeclarationFiles)
                }
            });

            if (Array.isArray(parsed.diagnostics) && parsed.diagnostics.length > 0) {
                for (const diag of parsed.diagnostics) {
                    diagnostics.push(diag);
                }
            }

            const apiCallsResult = extractApiCallsFromParsedFile(parsed, {
                includeDiagnostics: false
            });
            const propertyRefsResult = extractPropertyReferencesFromParsedFile(parsed, {
                apiCallsResult,
                includeDiagnostics: false
            });

            fileAnalyses.push({
                filePath: parsed.filePath,
                apiCallsResult,
                propertyRefsResult
            });
        } catch (fileError) {
            filesSkipped += 1;
            workerWarnings.push({
                code: fileError?.code || "FILE_ANALYSIS_SKIPPED",
                filePath: safePath,
                message: fileError?.message || `Failed to statically analyze '${safePath}'`
            });
        }
    }

    const comparison = payload.comparison && typeof payload.comparison === "object"
        ? payload.comparison
        : oldSpec && newSpec
            ? compareSpecifications(oldSpec, newSpec)
            : { totalChanges: 0, compatibility: "BACKWARD_COMPATIBLE", summary: { breaking: 0, nonBreaking: 0, potentiallyBreaking: 0 }, changes: [], warnings: [] };

    const correlation = correlateChangesWithCode({
        comparison,
        fileAnalyses,
        oldSpec,
        newSpec,
        options: {
            includeNonBreaking: Boolean(options.includeNonBreaking),
            includeNon2xxStatuses: Boolean(options.includeNon2xxStatuses),
            allowUndeclaredApiPrefix: options.allowUndeclaredApiPrefix !== false,
            basePaths: Array.isArray(options.basePaths) ? options.basePaths : []
        }
    });

    return {
        comparison: {
            totalChanges: comparison.totalChanges ?? 0,
            compatibility: comparison.compatibility ?? "BACKWARD_COMPATIBLE",
            summary: comparison.summary ?? { breaking: 0, nonBreaking: 0, potentiallyBreaking: 0 },
            changes: Array.isArray(comparison.changes) ? comparison.changes : [],
            warnings: Array.isArray(comparison.warnings) ? comparison.warnings : []
        },
        correlation,
        diagnostics,
        warnings: [...workerWarnings, ...(Array.isArray(comparison.warnings) ? comparison.warnings : []), ...(Array.isArray(correlation.warnings) ? correlation.warnings : [])],
        stats: {
            totalFilesDiscovered: files.length,
            totalFilesAnalyzed: fileAnalyses.length,
            totalFilesSkipped: filesSkipped
        }
    };
};

if (parentPort) {
    try {
        const result = runStaticAnalysis(workerData);
        parentPort.postMessage({ ok: true, result });
    } catch (error) {
        parentPort.postMessage({
            ok: false,
            error: {
                code: typeof error?.code === "string" ? error.code : "WORKER_EXECUTION_FAILED",
                message: typeof error?.message === "string" ? error.message : "Static analysis worker failed",
                statusCode: typeof error?.statusCode === "number" ? error.statusCode : 500,
                stage: "STATIC_ANALYSIS_WORKER"
            }
        });
    }
}
