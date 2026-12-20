export const ANALYSIS_STATUSES = Object.freeze({
    PENDING: "PENDING",
    PROCESSING: "PROCESSING",
    COMPLETED: "COMPLETED",
    FAILED: "FAILED",
    CANCELLED: "CANCELLED"
});

export const ANALYSIS_STATUS_LIST = Object.freeze(Object.values(ANALYSIS_STATUSES));

export const ANALYSIS_TERMINAL_STATUSES = Object.freeze([
    ANALYSIS_STATUSES.COMPLETED,
    ANALYSIS_STATUSES.FAILED,
    ANALYSIS_STATUSES.CANCELLED
]);

export const ANALYSIS_ALLOWED_TRANSITIONS = Object.freeze({
    [ANALYSIS_STATUSES.PENDING]: Object.freeze([
        ANALYSIS_STATUSES.PROCESSING,
        ANALYSIS_STATUSES.FAILED,
        ANALYSIS_STATUSES.CANCELLED
    ]),
    [ANALYSIS_STATUSES.PROCESSING]: Object.freeze([
        ANALYSIS_STATUSES.COMPLETED,
        ANALYSIS_STATUSES.FAILED,
        ANALYSIS_STATUSES.CANCELLED
    ]),
    [ANALYSIS_STATUSES.COMPLETED]: Object.freeze([]),
    [ANALYSIS_STATUSES.FAILED]: Object.freeze([]),
    [ANALYSIS_STATUSES.CANCELLED]: Object.freeze([])
});

export const ANALYSIS_FINDING_KINDS = Object.freeze([
    "CORRELATION",
    "EXPLICIT_ROOT_CANDIDATE",
    "UNRESOLVED_REFERENCE",
    "OUT_OF_SCOPE_CHANGE",
    "UNMATCHED_CHANGE"
]);

export const ANALYSIS_LIMITS = Object.freeze({
    // Maximum worker threads executing AST analysis concurrently
    MAX_CONCURRENT_WORKERS: 2,

    // Maximum pending worker jobs waiting for a free worker slot
    MAX_QUEUED_RUNS: 10,

    // Maximum wall-clock duration for a single worker execution (60 seconds)
    WORKER_TIMEOUT_MS: 60_000,

    // V8 heap bounds passed to node:worker_threads resourceLimits
    WORKER_MAX_OLD_GEN_MB: 256,
    WORKER_MAX_YOUNG_GEN_MB: 64,

    // Bounds for arrays embedded inside a single AnalysisRun document
    MAX_WARNINGS_STORED: 200,
    MAX_DIAGNOSTICS_STORED: 200,
    MAX_AFFECTED_FILES_STORED: 500,
    MAX_AFFECTED_ENDPOINTS_STORED: 200,
    MAX_CONSUMER_IMPACTS_STORED: 100,
    MAX_MIGRATION_SUGGESTIONS_STORED: 200,

    // Bulk write batch size when persisting AnalysisFinding documents (Batch 4.2)
    MAX_FINDING_BATCH_SIZE: 500,

    // Threshold after which a PROCESSING run is considered stale and recoverable (5 minutes)
    STALE_PROCESSING_MS: 5 * 60_000,

    // Pagination defaults for AnalysisRun history queries
    DEFAULT_PAGE_LIMIT: 10,
    MAX_PAGE_LIMIT: 50
});
