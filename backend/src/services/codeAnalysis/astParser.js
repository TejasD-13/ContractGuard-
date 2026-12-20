import { performance } from "node:perf_hooks";
import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../config/codeAnalysisConfig.js";
import { CodeAnalysisError } from "./astParserError.js";
import { classifySourceFile } from "./sourceFileClassifier.js";
import { traverseAst } from "./astTraverser.js";

const SCRIPT_KIND_MAP = Object.freeze({
    JS: ts.ScriptKind.JS,
    JSX: ts.ScriptKind.JSX,
    TS: ts.ScriptKind.TS,
    TSX: ts.ScriptKind.TSX
});

const DIAGNOSTIC_CATEGORY_MAP = Object.freeze({
    [ts.DiagnosticCategory.Error]: "ERROR",
    [ts.DiagnosticCategory.Warning]: "WARNING",
    [ts.DiagnosticCategory.Suggestion]: "SUGGESTION",
    [ts.DiagnosticCategory.Message]: "MESSAGE"
});

export const getNodeLocation = (sourceFile, node, filePath) => {
    const startPos = node.getStart(sourceFile);
    const endPos = node.getEnd();
    const start = sourceFile.getLineAndCharacterOfPosition(startPos);
    const end = sourceFile.getLineAndCharacterOfPosition(endPos);

    return {
        filePath,
        startLine: start.line + 1,
        startColumn: start.character + 1,
        endLine: end.line + 1,
        endColumn: end.character + 1
    };
};

const formatDiagnostics = (sourceFile, filePath, maxDiagnostics) => {
    const rawDiagnostics = Array.isArray(sourceFile.parseDiagnostics)
        ? sourceFile.parseDiagnostics
        : [];
    const totalCount = rawDiagnostics.length;
    const capped = rawDiagnostics.slice(0, maxDiagnostics);

    const diagnostics = capped.map((diagnostic) => {
        const position =
            typeof diagnostic.start === "number"
                ? sourceFile.getLineAndCharacterOfPosition(diagnostic.start)
                : { line: 0, character: 0 };

        return {
            code: diagnostic.code,
            message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
            severity: DIAGNOSTIC_CATEGORY_MAP[diagnostic.category] || "ERROR",
            location: {
                filePath,
                line: position.line + 1,
                column: position.character + 1
            }
        };
    });

    return {
        diagnosticCount: totalCount,
        diagnosticsTruncated: totalCount > maxDiagnostics,
        diagnostics
    };
};

const countLines = (content) => {
    if (content.length === 0) {
        return 0;
    }
    let count = 1;
    for (let i = 0; i < content.length; i += 1) {
        if (content.charCodeAt(i) === 10) {
            count += 1;
        }
    }
    return count;
};

/**
 * Pure syntactic AST parser built on ts.createSourceFile().
 * Never reads tsconfig.json, resolves node_modules, loads plugins, or executes code.
 */
export const parseSourceFile = ({ filePath, content, options = {} }) => {
    if (typeof content !== "string") {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "Source file content must be a UTF-8 string",
            { filePath }
        );
    }

    const includeDeclarationFiles = Boolean(options.includeDeclarationFiles);
    const maxFileBytes = options.maxFileBytes ?? CODE_ANALYSIS_LIMITS.MAX_PARSE_FILE_BYTES;
    const maxAstDepth = options.maxAstDepth ?? CODE_ANALYSIS_LIMITS.MAX_AST_DEPTH;
    const maxAstNodes = options.maxAstNodes ?? CODE_ANALYSIS_LIMITS.MAX_AST_NODES_PER_FILE;
    const maxDiagnostics = options.maxDiagnostics ?? CODE_ANALYSIS_LIMITS.MAX_DIAGNOSTICS_PER_FILE;

    const classification = classifySourceFile(filePath, { includeDeclarationFiles });

    if (!classification.analyzable) {
        throw new CodeAnalysisError(
            classification.skipReason,
            `File is not eligible for AST parsing (${classification.skipReason})`,
            { filePath: classification.filePath }
        );
    }

    const byteLength = Buffer.byteLength(content, "utf8");
    if (byteLength > maxFileBytes) {
        throw new CodeAnalysisError(
            "FILE_TOO_LARGE",
            `Source file exceeds maximum parse size of ${maxFileBytes} bytes`,
            {
                statusCode: 413,
                filePath: classification.filePath,
                details: { byteLength, maxFileBytes }
            }
        );
    }

    const tsScriptKind = SCRIPT_KIND_MAP[classification.scriptKind];
    const startTime = performance.now();

    const sourceFile = ts.createSourceFile(
        classification.filePath,
        content,
        ts.ScriptTarget.Latest,
        true,
        tsScriptKind
    );

    const traversalStats = traverseAst(sourceFile, null, {
        filePath: classification.filePath,
        maxDepth: maxAstDepth,
        maxNodes: maxAstNodes,
        signal: options.signal
    });

    const parseDurationMs = Number((performance.now() - startTime).toFixed(3));
    const diagnosticInfo = formatDiagnostics(
        sourceFile,
        classification.filePath,
        maxDiagnostics
    );

    return {
        filePath: classification.filePath,
        language: classification.language,
        scriptKind: classification.scriptKind,
        isDeclarationFile: classification.isDeclarationFile,
        sourceFile,
        metadata: {
            byteLength,
            lineCount: countLines(content),
            nodeCount: traversalStats.nodeCount,
            maxDepthReached: traversalStats.maxDepthReached,
            parseDurationMs,
            diagnosticCount: diagnosticInfo.diagnosticCount,
            diagnosticsTruncated: diagnosticInfo.diagnosticsTruncated
        },
        diagnostics: diagnosticInfo.diagnostics
    };
};

/**
 * Returns a JSON-safe summary containing metadata and diagnostics only.
 * Explicitly strips the raw TypeScript SourceFile AST so circular AST nodes
 * never enter MongoDB documents or API responses.
 */
export const serializeParseSummary = (parseResult) => {
    if (!parseResult || typeof parseResult !== "object") {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "Cannot serialize an invalid parse result"
        );
    }

    return {
        filePath: parseResult.filePath,
        language: parseResult.language,
        scriptKind: parseResult.scriptKind,
        isDeclarationFile: Boolean(parseResult.isDeclarationFile),
        metadata: { ...parseResult.metadata },
        diagnostics: Array.isArray(parseResult.diagnostics)
            ? parseResult.diagnostics.map((diagnostic) => ({
                  code: diagnostic.code,
                  message: diagnostic.message,
                  severity: diagnostic.severity,
                  location: { ...diagnostic.location }
              }))
            : []
    };
};
