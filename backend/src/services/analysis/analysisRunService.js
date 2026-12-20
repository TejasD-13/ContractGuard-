import mongoose from "mongoose";

import {
    ANALYSIS_ALLOWED_TRANSITIONS,
    ANALYSIS_LIMITS,
    ANALYSIS_STATUS_LIST,
    ANALYSIS_STATUSES,
    ANALYSIS_TERMINAL_STATUSES
} from "../../config/analysisConfig.js";
import AnalysisRun, { serializeAnalysisRun } from "../../models/AnalysisRun.js";
import SourceArtifact from "../../models/SourceArtifact.js";
import Specification from "../../models/Specification.js";
import { sanitizeRelativeFilePathForError } from "../codeAnalysis/astParserError.js";

const ABSOLUTE_PATH_PATTERN = /(?:[a-zA-Z]:[\\/][^\s'"]+|\/(?:tmp|var|home|Users|root|opt|etc)[\\/][^\s'"]+)/g;

export class AnalysisServiceError extends Error {
    constructor(code, message, statusCode = 400) {
        super(message);
        this.name = "AnalysisServiceError";
        this.code = code;
        this.statusCode = statusCode;
    }
}

export const isValidStatusTransition = (fromStatus, toStatus) => {
    if (!Object.hasOwn(ANALYSIS_ALLOWED_TRANSITIONS, fromStatus)) {
        return false;
    }
    return ANALYSIS_ALLOWED_TRANSITIONS[fromStatus].includes(toStatus);
};

const sanitizeMessage = (rawMessage, fallback = "Analysis failed") => {
    if (typeof rawMessage !== "string" || rawMessage.trim().length === 0) {
        return fallback;
    }
    return rawMessage
        .replace(ABSOLUTE_PATH_PATTERN, (match) => sanitizeRelativeFilePathForError(match) || "[path-redacted]")
        .slice(0, 500);
};

const capArray = (items, maxCount) => {
    if (!Array.isArray(items)) {
        return { list: [], truncated: false };
    }
    if (items.length <= maxCount) {
        return { list: items, truncated: false };
    }
    return { list: items.slice(0, maxCount), truncated: true };
};

const sanitizeOptions = (rawOptions = {}) => {
    if (!rawOptions || typeof rawOptions !== "object") {
        return {};
    }

    const basePaths = Array.isArray(rawOptions.basePaths)
        ? rawOptions.basePaths
              .filter((p) => typeof p === "string" && p.trim().length > 0)
              .map((p) => p.trim().slice(0, 200))
              .slice(0, 20)
        : [];

    return {
        includeNonBreaking: Boolean(rawOptions.includeNonBreaking),
        includeNon2xxStatuses: Boolean(rawOptions.includeNon2xxStatuses),
        allowUndeclaredApiPrefix: rawOptions.allowUndeclaredApiPrefix !== false,
        includeDeclarationFiles: Boolean(rawOptions.includeDeclarationFiles),
        basePaths
    };
};

const assertValidObjectId = (value, code, label) => {
    if (!mongoose.isValidObjectId(value)) {
        throw new AnalysisServiceError(code, `Invalid ${label}`, 400);
    }
};

/**
 * Validates project-scoped references and creates a new AnalysisRun in PENDING status.
 */
export const createAnalysisRun = async ({
    projectId,
    sourceArtifactId,
    oldSpecificationId,
    newSpecificationId,
    requestedBy,
    options = {},
    allowDuplicateInFlight = false
}) => {
    assertValidObjectId(projectId, "INVALID_PROJECT_ID", "project ID");
    assertValidObjectId(sourceArtifactId, "INVALID_ARTIFACT_ID", "source artifact ID");
    assertValidObjectId(oldSpecificationId, "INVALID_SPECIFICATION_ID", "existing specification ID");
    assertValidObjectId(newSpecificationId, "INVALID_SPECIFICATION_ID", "proposed specification ID");
    assertValidObjectId(requestedBy, "INVALID_USER_ID", "user ID");

    if (String(oldSpecificationId) === String(newSpecificationId)) {
        throw new AnalysisServiceError(
            "IDENTICAL_SPECIFICATIONS",
            "Please select two different specifications for analysis",
            400
        );
    }

    const [artifact, oldSpec, newSpec] = await Promise.all([
        SourceArtifact.findOne({
            _id: sourceArtifactId,
            project: projectId,
            isActive: true
        }).select("label version status archiveSha256"),
        Specification.findOne({
            _id: oldSpecificationId,
            project: projectId,
            isActive: true
        }).select("version"),
        Specification.findOne({
            _id: newSpecificationId,
            project: projectId,
            isActive: true
        }).select("version")
    ]);

    if (!artifact) {
        throw new AnalysisServiceError(
            "ARTIFACT_NOT_FOUND",
            "Source code artifact not found in this project",
            404
        );
    }

    if (artifact.status !== "READY") {
        throw new AnalysisServiceError(
            "ARTIFACT_NOT_READY",
            `Source code artifact cannot be analyzed while status is '${artifact.status}'`,
            409
        );
    }

    if (!oldSpec) {
        throw new AnalysisServiceError(
            "OLD_SPECIFICATION_NOT_FOUND",
            "Existing specification not found in this project",
            404
        );
    }

    if (!newSpec) {
        throw new AnalysisServiceError(
            "NEW_SPECIFICATION_NOT_FOUND",
            "Proposed specification not found in this project",
            404
        );
    }

    if (!allowDuplicateInFlight) {
        const existing = await AnalysisRun.findOne({
            project: projectId,
            sourceArtifact: sourceArtifactId,
            oldSpecification: oldSpecificationId,
            newSpecification: newSpecificationId,
            status: { $in: [ANALYSIS_STATUSES.PENDING, ANALYSIS_STATUSES.PROCESSING] }
        }).select("_id status");

        if (existing) {
            throw new AnalysisServiceError(
                "ANALYSIS_ALREADY_IN_PROGRESS",
                "An analysis run with the same artifact and specifications is already pending or processing",
                409
            );
        }
    }

    const run = await AnalysisRun.create({
        project: projectId,
        sourceArtifact: sourceArtifactId,
        oldSpecification: oldSpecificationId,
        newSpecification: newSpecificationId,
        requestedBy,
        sourceLabel: artifact.label,
        sourceVersion: artifact.version ?? "",
        oldVersion: oldSpec.version,
        newVersion: newSpec.version,
        status: ANALYSIS_STATUSES.PENDING,
        options: sanitizeOptions(options),
        metadata: {
            workerTimeoutMs: ANALYSIS_LIMITS.WORKER_TIMEOUT_MS,
            sourceArchiveSha256: artifact.archiveSha256 ?? null
        }
    });

    return run;
};

/**
 * Atomically transitions an AnalysisRun's status, enforcing ANALYSIS_ALLOWED_TRANSITIONS.
 * Rejects invalid or concurrent conflicting transitions with AnalysisServiceError.
 */
export const transitionAnalysisRunStatus = async ({
    runId,
    projectId,
    toStatus,
    setFields = {}
}) => {
    assertValidObjectId(runId, "INVALID_ANALYSIS_RUN_ID", "analysis run ID");
    assertValidObjectId(projectId, "INVALID_PROJECT_ID", "project ID");

    const allowedFrom = Object.keys(ANALYSIS_ALLOWED_TRANSITIONS).filter((from) =>
        ANALYSIS_ALLOWED_TRANSITIONS[from].includes(toStatus)
    );

    if (allowedFrom.length === 0) {
        throw new AnalysisServiceError(
            "INVALID_STATUS_TRANSITION",
            `Cannot transition analysis run to '${toStatus}'`,
            409
        );
    }

    const now = new Date();
    const current = await AnalysisRun.findOne({
        _id: runId,
        project: projectId
    }).select("status startedAt metadata");

    if (!current) {
        throw new AnalysisServiceError(
            "ANALYSIS_RUN_NOT_FOUND",
            "Analysis run not found in this project",
            404
        );
    }

    if (!isValidStatusTransition(current.status, toStatus)) {
        throw new AnalysisServiceError(
            "INVALID_STATUS_TRANSITION",
            `Invalid status transition from '${current.status}' to '${toStatus}'`,
            409
        );
    }

    const updateSet = {
        ...setFields,
        status: toStatus
    };

    if (setFields.metadata && typeof setFields.metadata === "object") {
        const existingMeta = current.metadata?.toObject ? current.metadata.toObject() : (current.metadata || {});
        updateSet.metadata = {
            ...existingMeta,
            ...setFields.metadata
        };
    }

    if (toStatus === ANALYSIS_STATUSES.PROCESSING) {
        updateSet.startedAt = current.startedAt ?? now;
    }

    if (ANALYSIS_TERMINAL_STATUSES.includes(toStatus)) {
        updateSet.completedAt = now;
        const startTime = current.startedAt ? current.startedAt.getTime() : null;
        if (startTime !== null) {
            updateSet.durationMs = Math.max(0, now.getTime() - startTime);
        }
        if (toStatus === ANALYSIS_STATUSES.CANCELLED) {
            updateSet.cancelledAt = now;
        }
    }

    const updated = await AnalysisRun.findOneAndUpdate(
        {
            _id: runId,
            project: projectId,
            status: { $in: allowedFrom }
        },
        { $set: updateSet },
        { returnDocument: "after" }
    );

    if (!updated) {
        throw new AnalysisServiceError(
            "STATUS_TRANSITION_CONFLICT",
            `Analysis run status changed concurrently; could not transition to '${toStatus}'`,
            409
        );
    }

    return updated;
};

export const markRunProcessing = ({ runId, projectId }) =>
    transitionAnalysisRunStatus({
        runId,
        projectId,
        toStatus: ANALYSIS_STATUSES.PROCESSING
    });

export const markRunCompleted = ({
    runId,
    projectId,
    summary = {},
    affectedFiles = [],
    warnings = [],
    diagnostics = [],
    unifiedReport = null,
    metadata = {},
    comparisonId = null
}) => {
    const cappedFiles = capArray(affectedFiles, ANALYSIS_LIMITS.MAX_AFFECTED_FILES_STORED);
    const cappedWarnings = capArray(warnings, ANALYSIS_LIMITS.MAX_WARNINGS_STORED);
    const cappedDiagnostics = capArray(diagnostics, ANALYSIS_LIMITS.MAX_DIAGNOSTICS_STORED);

    const setFields = {
        summary: {
            ...summary,
            warningCount: warnings.length,
            diagnosticCount: diagnostics.length
        },
        affectedFiles: cappedFiles.list,
        warnings: cappedWarnings.list,
        diagnostics: cappedDiagnostics.list,
        unifiedReport,
        failure: null,
        metadata: {
            ...metadata,
            affectedFilesTruncated: Boolean(metadata.affectedFilesTruncated || cappedFiles.truncated),
            warningsTruncated: Boolean(metadata.warningsTruncated || cappedWarnings.truncated),
            diagnosticsTruncated: Boolean(metadata.diagnosticsTruncated || cappedDiagnostics.truncated)
        }
    };

    if (comparisonId && mongoose.isValidObjectId(comparisonId)) {
        setFields.comparison = comparisonId;
    }

    return transitionAnalysisRunStatus({
        runId,
        projectId,
        toStatus: ANALYSIS_STATUSES.COMPLETED,
        setFields
    });
};

export const markRunFailed = ({
    runId,
    projectId,
    error,
    stage = "UNKNOWN",
    recoverable = false
}) => {
    const failure = {
        code: typeof error?.code === "string" && error.code.length > 0
            ? error.code.slice(0, 100)
            : "ANALYSIS_FAILED",
        message: sanitizeMessage(error?.message, "Analysis run failed"),
        stage: typeof stage === "string" ? stage.slice(0, 100) : "UNKNOWN",
        occurredAt: new Date(),
        recoverable: Boolean(recoverable)
    };

    return transitionAnalysisRunStatus({
        runId,
        projectId,
        toStatus: ANALYSIS_STATUSES.FAILED,
        setFields: { failure }
    });
};

export const markRunCancelled = ({
    runId,
    projectId,
    reason = "Analysis run was cancelled"
}) => {
    const failure = {
        code: "ANALYSIS_CANCELLED",
        message: sanitizeMessage(reason, "Analysis run was cancelled"),
        stage: "CANCELLED",
        occurredAt: new Date(),
        recoverable: true
    };

    return transitionAnalysisRunStatus({
        runId,
        projectId,
        toStatus: ANALYSIS_STATUSES.CANCELLED,
        setFields: { failure }
    });
};

/**
 * Recovers runs left stuck in PROCESSING (e.g., after an abrupt server restart)
 * by transitioning them to FAILED with recoverable: true.
 */
export const recoverStaleProcessingRuns = async ({
    maxAgeMs = ANALYSIS_LIMITS.STALE_PROCESSING_MS
} = {}) => {
    const cutoff = new Date(Date.now() - maxAgeMs);
    const now = new Date();

    const result = await AnalysisRun.updateMany(
        {
            status: ANALYSIS_STATUSES.PROCESSING,
            startedAt: { $lte: cutoff }
        },
        {
            $set: {
                status: ANALYSIS_STATUSES.FAILED,
                completedAt: now,
                failure: {
                    code: "STALE_RUN_TIMEOUT",
                    message: "Analysis run exceeded maximum processing window and was marked failed",
                    stage: "RECOVERY",
                    occurredAt: now,
                    recoverable: true
                }
            }
        }
    );

    return {
        recoveredCount: result.modifiedCount ?? 0
    };
};

export const getAnalysisRunById = async ({ runId, projectId }) => {
    assertValidObjectId(runId, "INVALID_ANALYSIS_RUN_ID", "analysis run ID");
    assertValidObjectId(projectId, "INVALID_PROJECT_ID", "project ID");

    const run = await AnalysisRun.findOne({ _id: runId, project: projectId });
    if (!run) {
        throw new AnalysisServiceError(
            "ANALYSIS_RUN_NOT_FOUND",
            "Analysis run not found in this project",
            404
        );
    }

    return serializeAnalysisRun(run);
};

export const listAnalysisRuns = async ({
    projectId,
    status,
    page = 1,
    limit = ANALYSIS_LIMITS.DEFAULT_PAGE_LIMIT
}) => {
    assertValidObjectId(projectId, "INVALID_PROJECT_ID", "project ID");

    const filter = { project: projectId };
    if (status !== undefined && status !== "") {
        if (!ANALYSIS_STATUS_LIST.includes(status)) {
            throw new AnalysisServiceError(
                "INVALID_STATUS_FILTER",
                `Invalid analysis status filter '${status}'`,
                400
            );
        }
        filter.status = status;
    }

    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(
        ANALYSIS_LIMITS.MAX_PAGE_LIMIT,
        Math.max(1, Number.parseInt(limit, 10) || ANALYSIS_LIMITS.DEFAULT_PAGE_LIMIT)
    );
    const skip = (safePage - 1) * safeLimit;

    const [runs, total] = await Promise.all([
        AnalysisRun.find(filter)
            .select("-warnings -diagnostics -unifiedReport")
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(safeLimit),
        AnalysisRun.countDocuments(filter)
    ]);

    return {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
        runs: runs.map(serializeAnalysisRun)
    };
};
