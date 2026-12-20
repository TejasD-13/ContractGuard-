import mongoose from "mongoose";

import { ANALYSIS_LIMITS } from "../../config/analysisConfig.js";
import AnalysisFinding from "../../models/AnalysisFinding.js";

const CONFIDENCE_RANK = Object.freeze({
    HIGH: 3,
    MEDIUM: 2,
    LOW: 1
});

const SEVERITY_RANK = Object.freeze({
    BREAKING: 3,
    POTENTIALLY_BREAKING: 2,
    NON_BREAKING: 1
});

const toConfidenceRank = (confidence) => {
    if (typeof confidence === "string" && Object.hasOwn(CONFIDENCE_RANK, confidence)) {
        return CONFIDENCE_RANK[confidence];
    }
    return 0;
};

const toSeverityRank = (severity) => {
    if (typeof severity === "string" && Object.hasOwn(SEVERITY_RANK, severity)) {
        return SEVERITY_RANK[severity];
    }
    return 0;
};

const mapCorrelationItem = (runId, projectId, item) => ({
    analysisRun: runId,
    project: projectId,
    recordKind: "CORRELATION",
    correlationId: item.correlationId ?? null,
    changeId: item.changeId ?? null,
    changeType: item.changeType ?? null,
    severity: item.severity ?? null,
    severityRank: toSeverityRank(item.severity),
    direction: item.direction ?? null,
    matchScope: item.matchScope ?? null,
    impactClassification: item.impactClassification ?? null,
    confidence: item.confidence ?? null,
    confidenceRank: toConfidenceRank(item.confidence),
    isAmbiguous: Boolean(item.isAmbiguous),
    impactUsage: item.impactUsage ?? null,
    isReadImpact: Boolean(item.isReadImpact),
    endpoint: item.endpoint ?? null,
    method: item.method ?? null,
    statusCode: item.statusCode ?? null,
    propertyPath: item.propertyPath ?? null,
    filePath: item.filePath ?? null,
    payload: item
});

const mapExplicitRootCandidate = (runId, projectId, item) => ({
    analysisRun: runId,
    project: projectId,
    recordKind: "EXPLICIT_ROOT_CANDIDATE",
    correlationId: null,
    changeId: null,
    changeType: null,
    severity: null,
    severityRank: 0,
    direction: "RESPONSE",
    matchScope: null,
    impactClassification: "AMBIGUOUS_CANDIDATE",
    confidence: item.confidence ?? "LOW",
    confidenceRank: toConfidenceRank(item.confidence ?? "LOW"),
    isAmbiguous: true,
    impactUsage: item.propertyRef?.usage === "WRITE" ? "WRITE_ONLY" : "READ",
    isReadImpact: item.propertyRef?.usage !== "WRITE",
    endpoint: null,
    method: null,
    statusCode: null,
    propertyPath: item.propertyRef?.normalizedPath ?? item.propertyRef?.propertyPath ?? null,
    filePath: item.filePath ?? null,
    payload: item
});

const mapUnresolvedReference = (runId, projectId, item) => ({
    analysisRun: runId,
    project: projectId,
    recordKind: "UNRESOLVED_REFERENCE",
    correlationId: null,
    changeId: null,
    changeType: null,
    severity: null,
    severityRank: 0,
    direction: "RESPONSE",
    matchScope: null,
    impactClassification: null,
    confidence: null,
    confidenceRank: 0,
    isAmbiguous: true,
    impactUsage: item.propertyRef?.usage === "WRITE" ? "WRITE_ONLY" : "READ",
    isReadImpact: false,
    endpoint: null,
    method: null,
    statusCode: null,
    propertyPath: item.propertyRef?.normalizedPath ?? item.propertyRef?.propertyPath ?? null,
    filePath: item.filePath ?? null,
    payload: item
});

const mapOutOfScopeChange = (runId, projectId, item) => ({
    analysisRun: runId,
    project: projectId,
    recordKind: "OUT_OF_SCOPE_CHANGE",
    correlationId: null,
    changeId: item.changeId ?? null,
    changeType: item.type ?? null,
    severity: item.severity ?? null,
    severityRank: toSeverityRank(item.severity),
    direction: item.direction ?? null,
    matchScope: null,
    impactClassification: null,
    confidence: null,
    confidenceRank: 0,
    isAmbiguous: false,
    impactUsage: null,
    isReadImpact: false,
    endpoint: item.path ?? null,
    method: item.method ?? null,
    statusCode: null,
    propertyPath: null,
    filePath: null,
    payload: item
});

const mapUnmatchedChange = (runId, projectId, item) => ({
    analysisRun: runId,
    project: projectId,
    recordKind: "UNMATCHED_CHANGE",
    correlationId: null,
    changeId: item.changeId ?? null,
    changeType: item.type ?? null,
    severity: item.severity ?? null,
    severityRank: toSeverityRank(item.severity),
    direction: item.direction ?? null,
    matchScope: null,
    impactClassification: null,
    confidence: null,
    confidenceRank: 0,
    isAmbiguous: false,
    impactUsage: null,
    isReadImpact: false,
    endpoint: item.path ?? null,
    method: item.method ?? null,
    statusCode: item.statusCode ?? null,
    propertyPath: item.propertyPath ?? null,
    filePath: null,
    payload: item
});

/**
 * Builds normalized AnalysisFinding documents from worker correlation output.
 */
export const buildAnalysisFindingDocuments = ({ runId, projectId, correlation }) => {
    const docs = [];

    if (!correlation || typeof correlation !== "object") {
        return docs;
    }

    for (const item of correlation.correlations || []) {
        docs.push(mapCorrelationItem(runId, projectId, item));
    }
    for (const item of correlation.explicitRootCandidates || []) {
        docs.push(mapExplicitRootCandidate(runId, projectId, item));
    }
    for (const item of correlation.unresolvedReferences || []) {
        docs.push(mapUnresolvedReference(runId, projectId, item));
    }
    for (const item of correlation.outOfScopeChanges || []) {
        docs.push(mapOutOfScopeChange(runId, projectId, item));
    }
    for (const item of correlation.unmatchedChanges || []) {
        docs.push(mapUnmatchedChange(runId, projectId, item));
    }

    return docs;
};

/**
 * Idempotently persists AnalysisFinding documents in bounded batches.
 * Clears any prior findings for the same analysisRun before writing, and rolls back
 * partial inserts if a batch fails so partial results are never exposed as complete.
 */
export const persistAnalysisFindings = async ({
    runId,
    projectId,
    correlation,
    batchSize = ANALYSIS_LIMITS.MAX_FINDING_BATCH_SIZE
}) => {
    const safeBatchSize = Math.max(
        1,
        Math.min(ANALYSIS_LIMITS.MAX_FINDING_BATCH_SIZE, Number.parseInt(batchSize, 10) || ANALYSIS_LIMITS.MAX_FINDING_BATCH_SIZE)
    );

    const docs = buildAnalysisFindingDocuments({ runId, projectId, correlation });

    // Remove any findings from an earlier failed/retried attempt for this run
    await AnalysisFinding.deleteMany({ analysisRun: runId, project: projectId });

    if (docs.length === 0) {
        return { totalStored: 0, batchCount: 0 };
    }

    let totalStored = 0;
    let batchCount = 0;

    try {
        for (let i = 0; i < docs.length; i += safeBatchSize) {
            const batch = docs.slice(i, i + safeBatchSize);
            await AnalysisFinding.insertMany(batch, { ordered: true });
            totalStored += batch.length;
            batchCount += 1;
        }
        return { totalStored, batchCount };
    } catch (error) {
        await AnalysisFinding.deleteMany({ analysisRun: runId, project: projectId }).catch(() => {});
        throw error;
    }
};

/**
 * Paginated query helper for persisted AnalysisFinding records (Batch 4.3 HTTP API ready).
 */
export const queryAnalysisFindings = async ({
    projectId,
    runId,
    recordKind,
    confidence,
    severity,
    filePath,
    page = 1,
    limit = 20
}) => {
    if (!mongoose.isValidObjectId(projectId) || !mongoose.isValidObjectId(runId)) {
        throw new Error("Invalid project or analysis run ID");
    }

    const filter = { project: projectId, analysisRun: runId };
    if (recordKind) {
        filter.recordKind = recordKind;
    }
    if (confidence) {
        filter.confidence = confidence;
    }
    if (severity) {
        filter.severity = severity;
    }
    if (filePath) {
        filter.filePath = filePath;
    }

    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    const skip = (safePage - 1) * safeLimit;

    const [items, total] = await Promise.all([
        AnalysisFinding.find(filter)
            .sort({ confidenceRank: -1, severityRank: -1, filePath: 1, _id: 1 })
            .skip(skip)
            .limit(safeLimit),
        AnalysisFinding.countDocuments(filter)
    ]);

    return {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
        findings: items.map((doc) => ({
            id: doc._id,
            recordKind: doc.recordKind,
            correlationId: doc.correlationId,
            changeId: doc.changeId,
            changeType: doc.changeType,
            severity: doc.severity,
            direction: doc.direction,
            matchScope: doc.matchScope,
            impactClassification: doc.impactClassification,
            confidence: doc.confidence,
            isAmbiguous: doc.isAmbiguous,
            impactUsage: doc.impactUsage,
            isReadImpact: doc.isReadImpact,
            endpoint: doc.endpoint,
            method: doc.method,
            statusCode: doc.statusCode,
            propertyPath: doc.propertyPath,
            filePath: doc.filePath,
            payload: doc.payload
        }))
    };
};
