import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { CODE_ANALYSIS_LIMITS } from "../../config/codeAnalysisConfig.js";
import { SOURCE_TEMP_STORAGE } from "../../config/sourceIngestionConfig.js";
import AnalysisRun from "../../models/AnalysisRun.js";
import Consumer from "../../models/Consumer.js";
import SourceArtifact from "../../models/SourceArtifact.js";
import Specification from "../../models/Specification.js";
import { classifySourceFile } from "../codeAnalysis/sourceFileClassifier.js";
import { loadAnalyzableSourceFile } from "../codeAnalysis/sourceFileLoader.js";
import {
    SourceStorageError,
    openStoredArchiveStream
} from "../sourceIngestion/sourceStorageService.js";
import { extractZipArchive } from "../sourceIngestion/zipExtractor.js";
import { withTempDirectory } from "../../utils/source/tempStorage.js";
import { persistAnalysisFindings } from "./analysisFindingPersistence.js";
import {
    AnalysisServiceError,
    createAnalysisRun,
    markRunCancelled,
    markRunCompleted,
    markRunFailed,
    markRunProcessing
} from "./analysisRunService.js";
import {
    AnalysisExecutionError,
    defaultAnalysisWorkerRunner
} from "./analysisWorkerRunner.js";
import { synthesizeUnifiedReport } from "./unifiedReportService.js";

const checkAbort = (signal, stage) => {
    if (signal?.aborted) {
        throw new AnalysisExecutionError(
            "ANALYSIS_CANCELLED",
            "Analysis run was cancelled",
            409,
            { stage }
        );
    }
};

const downloadArchiveFromGridFs = async ({ storage, destinationZipPath, signal }) => {
    checkAbort(signal, "GRIDFS_RETRIEVAL");

    const downloadStream = openStoredArchiveStream(storage);
    const writeStream = fsSync.createWriteStream(destinationZipPath, {
        flags: "wx",
        mode: SOURCE_TEMP_STORAGE.FILE_MODE
    });

    try {
        await pipeline(downloadStream, writeStream, { signal });
    } catch (error) {
        if (error?.name === "AbortError" || signal?.aborted) {
            throw new AnalysisExecutionError(
                "ANALYSIS_CANCELLED",
                "Analysis run was cancelled during archive retrieval",
                409,
                { stage: "GRIDFS_RETRIEVAL", cause: error }
            );
        }
        throw new SourceStorageError(
            "ARCHIVE_RETRIEVAL_FAILED",
            error?.message || "Failed to retrieve source archive from GridFS",
            500,
            { cause: error }
        );
    }
};

const collectEligibleSourceFiles = async ({
    extractionRoot,
    extractedFiles,
    includeDeclarationFiles,
    signal
}) => {
    const files = [];
    const loadWarnings = [];
    let totalFilesDiscovered = 0;
    let totalFilesSkipped = 0;
    let totalBytesSoFar = 0;
    let filesTruncated = false;

    for (const relativePath of extractedFiles) {
        checkAbort(signal, "FILE_LOADING");

        let classification;
        try {
            classification = classifySourceFile(relativePath, { includeDeclarationFiles });
        } catch (classifyError) {
            loadWarnings.push({
                code: classifyError?.code || "INVALID_SOURCE_PATH",
                message: classifyError?.message || "Skipped invalid source file path"
            });
            continue;
        }

        if (!classification.analyzable) {
            continue;
        }

        totalFilesDiscovered += 1;

        if (files.length >= CODE_ANALYSIS_LIMITS.MAX_FILES_PER_ANALYSIS) {
            filesTruncated = true;
            totalFilesSkipped += 1;
            continue;
        }

        try {
            const loaded = await loadAnalyzableSourceFile({
                extractionRoot,
                relativePath: classification.filePath,
                options: {
                    includeDeclarationFiles,
                    totalBytesSoFar
                }
            });

            totalBytesSoFar += loaded.byteLength;
            files.push({
                filePath: loaded.filePath,
                content: loaded.content
            });
        } catch (loadError) {
            totalFilesSkipped += 1;
            loadWarnings.push({
                code: loadError?.code || "SOURCE_FILE_SKIPPED",
                filePath: classification.filePath,
                message: loadError?.message || `Skipped '${classification.filePath}'`
            });

            if (loadError?.code === "TOTAL_BYTES_LIMIT_EXCEEDED") {
                filesTruncated = true;
                break;
            }
        }
    }

    if (filesTruncated) {
        loadWarnings.push({
            code: "MAX_ANALYSIS_FILES_OR_BYTES_REACHED",
            message: "Source file loading reached configured file count or cumulative byte limit"
        });
    }

    return {
        files,
        loadWarnings,
        totalFilesDiscovered,
        totalFilesSkipped,
        filesTruncated
    };
};

const buildRunSummary = ({ workerResult, collectionStats, totalFindingsStored }) => {
    const comp = workerResult.comparison || {};
    const corrSummary = workerResult.correlation?.summary || {};
    const corr = workerResult.correlation || {};
    const byCls = corrSummary.byClassification || {};

    return {
        compatibility: comp.compatibility ?? null,
        totalChanges: comp.totalChanges ?? 0,
        totalChangesEvaluated: corrSummary.totalChangesEvaluated ?? 0,
        totalFilesDiscovered: collectionStats.totalFilesDiscovered,
        totalFilesAnalyzed: workerResult.stats?.totalFilesAnalyzed ?? 0,
        totalFilesSkipped:
            collectionStats.totalFilesSkipped + (workerResult.stats?.totalFilesSkipped ?? 0),
        totalCorrelations: corrSummary.totalCorrelations ?? 0,
        totalFindingsStored,
        totalAffectedFiles: corrSummary.totalAffectedFiles ?? 0,
        confirmedReadImpacts: corrSummary.confirmedReadImpacts ?? 0,
        likelyReadImpacts: byCls.LIKELY_BREAKING_READ ?? 0,
        potentiallyBreakingReadImpacts: byCls.POTENTIALLY_BREAKING_READ ?? 0,
        ambiguousCount: corrSummary.ambiguousCount ?? 0,
        writeOnlyCount: corrSummary.writeOnlyCount ?? 0,
        endpointOnlyCount: corrSummary.endpointOnlyCount ?? 0,
        explicitRootCandidateCount: Array.isArray(corr.explicitRootCandidates)
            ? corr.explicitRootCandidates.length
            : 0,
        unresolvedReferenceCount: Array.isArray(corr.unresolvedReferences)
            ? corr.unresolvedReferences.length
            : 0,
        outOfScopeChangeCount: Array.isArray(corr.outOfScopeChanges)
            ? corr.outOfScopeChanges.length
            : 0,
        unmatchedChangeCount: Array.isArray(corr.unmatchedChanges)
            ? corr.unmatchedChanges.length
            : 0,
        byConfidence: {
            HIGH: corrSummary.byConfidence?.HIGH ?? 0,
            MEDIUM: corrSummary.byConfidence?.MEDIUM ?? 0,
            LOW: corrSummary.byConfidence?.LOW ?? 0
        },
        bySeverity: {
            BREAKING: corrSummary.bySeverity?.BREAKING ?? 0,
            POTENTIALLY_BREAKING: corrSummary.bySeverity?.POTENTIALLY_BREAKING ?? 0,
            NON_BREAKING: corrSummary.bySeverity?.NON_BREAKING ?? 0
        }
    };
};

/**
 * Executes a PENDING AnalysisRun end-to-end:
 * 1. Atomically transitions PENDING -> PROCESSING.
 * 2. Validates project-scoped SourceArtifact & Specifications.
 * 3. Downloads ZIP from GridFS into an isolated temp directory, extracts safely,
 *    discovers & loads eligible JS/TS files under configured limits, and runs
 *    static AST + comparison + correlation inside a bounded worker thread.
 * 4. Cleans up the temp workspace in all success and failure paths.
 * 5. Persists AnalysisFinding records idempotently in bounded batches.
 * 6. Finalizes AnalysisRun as COMPLETED, FAILED, or CANCELLED.
 */
export const executeAnalysisRun = async ({
    runId,
    projectId,
    signal,
    timeoutMs,
    workerRunner = defaultAnalysisWorkerRunner,
    tempRoot
} = {}) => {
    let stage = "TRANSITION_PROCESSING";
    let run = await markRunProcessing({ runId, projectId });

    try {
        checkAbort(signal, "RESOURCE_LOOKUP");
        stage = "RESOURCE_LOOKUP";

        const [artifact, oldSpec, newSpec] = await Promise.all([
            SourceArtifact.findOne({
                _id: run.sourceArtifact,
                project: projectId,
                isActive: true
            }).select("+storage +extractedFiles"),
            Specification.findOne({
                _id: run.oldSpecification,
                project: projectId,
                isActive: true
            }),
            Specification.findOne({
                _id: run.newSpecification,
                project: projectId,
                isActive: true
            })
        ]);

        if (!artifact) {
            throw new AnalysisServiceError(
                "ARTIFACT_NOT_FOUND",
                "Source code artifact not found or was deleted",
                404
            );
        }

        if (artifact.status !== "READY") {
            throw new AnalysisServiceError(
                "ARTIFACT_NOT_READY",
                `Source code artifact is not ready (status: ${artifact.status})`,
                409
            );
        }

        if (!oldSpec || !newSpec) {
            throw new AnalysisServiceError(
                "SPECIFICATION_NOT_FOUND",
                "One or both selected OpenAPI specifications were not found in this project",
                404
            );
        }

        const runOptions = run.options?.toObject ? run.options.toObject() : (run.options || {});

        const executionOutput = await withTempDirectory(
            async (tempDir) => {
                stage = "GRIDFS_RETRIEVAL";
                const zipFilePath = path.join(tempDir, "archive.zip");
                await downloadArchiveFromGridFs({
                    storage: artifact.storage,
                    destinationZipPath: zipFilePath,
                    signal
                });

                checkAbort(signal, "ZIP_EXTRACTION");
                stage = "ZIP_EXTRACTION";
                const extractDir = path.join(tempDir, "extracted");
                await fs.mkdir(extractDir, { mode: SOURCE_TEMP_STORAGE.DIR_MODE });

                const extraction = await extractZipArchive({
                    zipFilePath,
                    destinationDir: extractDir,
                    tempRoot,
                    cleanupOnFailure: false
                });

                stage = "FILE_LOADING";
                const collected = await collectEligibleSourceFiles({
                    extractionRoot: extractDir,
                    extractedFiles: extraction.extractedFiles,
                    includeDeclarationFiles: Boolean(runOptions.includeDeclarationFiles),
                    signal
                });

                checkAbort(signal, "WORKER_EXECUTION");
                stage = "WORKER_EXECUTION";

                // Only plain JSON-serializable data crosses the worker boundary
                const workerPayload = {
                    oldSpec: oldSpec.specification,
                    newSpec: newSpec.specification,
                    files: collected.files,
                    options: {
                        includeNonBreaking: Boolean(runOptions.includeNonBreaking),
                        includeNon2xxStatuses: Boolean(runOptions.includeNon2xxStatuses),
                        allowUndeclaredApiPrefix: runOptions.allowUndeclaredApiPrefix !== false,
                        includeDeclarationFiles: Boolean(runOptions.includeDeclarationFiles),
                        basePaths: Array.isArray(runOptions.basePaths) ? [...runOptions.basePaths] : []
                    }
                };

                const workerResult = await workerRunner.run(workerPayload, {
                    signal,
                    timeoutMs
                });

                return {
                    workerResult,
                    collected
                };
            },
            { root: tempRoot }
        );

        checkAbort(signal, "PERSISTENCE");
        stage = "PERSISTENCE";

        const { workerResult, collected } = executionOutput;
        const persistence = await persistAnalysisFindings({
            runId: run._id,
            projectId,
            correlation: workerResult.correlation
        });

        const consumers = await Consumer.find({
            project: projectId,
            isActive: true
        });

        const synthesized = synthesizeUnifiedReport({
            comparison: workerResult.comparison,
            correlation: workerResult.correlation,
            consumers
        });

        const allWarnings = [
            ...collected.loadWarnings,
            ...(Array.isArray(workerResult.warnings) ? workerResult.warnings : [])
        ];

        const corrMeta = workerResult.correlation?.metadata || {};
        const summary = {
            ...buildRunSummary({
                workerResult,
                collectionStats: collected,
                totalFindingsStored: persistence.totalStored
            }),
            ...synthesized.summaryAdditions
        };

        run = await markRunCompleted({
            runId: run._id,
            projectId,
            summary,
            affectedFiles: workerResult.correlation?.affectedFiles || [],
            warnings: allWarnings,
            diagnostics: workerResult.diagnostics || [],
            unifiedReport: synthesized.unifiedReport,
            metadata: {
                filesTruncated: Boolean(collected.filesTruncated || corrMeta.filesTruncated),
                correlationsTruncated: Boolean(corrMeta.correlationsTruncated),
                indexTruncated: Boolean(corrMeta.indexTruncated),
                pathInventoryTruncated: Boolean(corrMeta.pathInventoryTruncated),
                hasCompletePathInventory: Boolean(corrMeta.hasCompletePathInventory),
                affectedEndpointsTruncated: synthesized.truncation.affectedEndpointsTruncated,
                consumerImpactsTruncated: synthesized.truncation.consumerImpactsTruncated,
                migrationSuggestionsTruncated: synthesized.truncation.migrationSuggestionsTruncated,
                declaredBasePaths: Array.isArray(corrMeta.declaredBasePaths)
                    ? corrMeta.declaredBasePaths
                    : [],
                workerTimeoutMs: timeoutMs ?? workerRunner.getLimits().timeoutMs
            }
        });

        return run;
    } catch (error) {
        const isCancelled =
            error?.code === "ANALYSIS_CANCELLED" ||
            error?.code === "ANALYSIS_ABORTED" ||
            signal?.aborted;

        try {
            if (isCancelled) {
                try {
                    await markRunCancelled({
                        runId: run._id,
                        projectId,
                        reason: error?.message || "Analysis run was cancelled"
                    });
                } catch (cancelErr) {
                    if (cancelErr?.code !== "INVALID_STATUS_TRANSITION") {
                        throw cancelErr;
                    }
                }
            } else {
                const recoverable =
                    error?.code === "WORKER_TIMEOUT" ||
                    error?.code === "ANALYSIS_QUEUE_FULL" ||
                    error?.code === "STORAGE_UNAVAILABLE";

                await markRunFailed({
                    runId: run._id,
                    projectId,
                    error,
                    stage: error?.stage || stage,
                    recoverable
                });
            }
        } catch (statusError) {
            console.error(
                "Failed to update AnalysisRun terminal status after pipeline error:",
                statusError
            );
        }

        throw error;
    }
};

/**
 * Convenience helper to create a PENDING AnalysisRun and execute it immediately.
 */
export const startAndExecuteAnalysisRun = async ({
    projectId,
    sourceArtifactId,
    oldSpecificationId,
    newSpecificationId,
    requestedBy,
    options = {},
    allowDuplicateInFlight = false,
    signal,
    timeoutMs,
    workerRunner = defaultAnalysisWorkerRunner,
    tempRoot
}) => {
    const run = await createAnalysisRun({
        projectId,
        sourceArtifactId,
        oldSpecificationId,
        newSpecificationId,
        requestedBy,
        options,
        allowDuplicateInFlight
    });

    return executeAnalysisRun({
        runId: run._id,
        projectId,
        signal,
        timeoutMs,
        workerRunner,
        tempRoot
    });
};

export { AnalysisRun };
