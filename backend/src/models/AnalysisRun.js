import mongoose from "mongoose";

import { ANALYSIS_STATUS_LIST, ANALYSIS_STATUSES } from "../config/analysisConfig.js";

const analysisOptionsSchema = new mongoose.Schema(
    {
        includeNonBreaking: { type: Boolean, default: false },
        includeNon2xxStatuses: { type: Boolean, default: false },
        allowUndeclaredApiPrefix: { type: Boolean, default: true },
        includeDeclarationFiles: { type: Boolean, default: false },
        basePaths: { type: [String], default: [] }
    },
    { _id: false }
);

const confidenceCountsSchema = new mongoose.Schema(
    {
        HIGH: { type: Number, default: 0, min: 0 },
        MEDIUM: { type: Number, default: 0, min: 0 },
        LOW: { type: Number, default: 0, min: 0 }
    },
    { _id: false }
);

const severityCountsSchema = new mongoose.Schema(
    {
        BREAKING: { type: Number, default: 0, min: 0 },
        POTENTIALLY_BREAKING: { type: Number, default: 0, min: 0 },
        NON_BREAKING: { type: Number, default: 0, min: 0 }
    },
    { _id: false }
);

const analysisSummarySchema = new mongoose.Schema(
    {
        compatibility: {
            type: String,
            enum: ["BACKWARD_COMPATIBLE", "POTENTIALLY_BREAKING", "BREAKING", null],
            default: null
        },
        totalChanges: { type: Number, default: 0, min: 0 },
        breakingChanges: { type: Number, default: 0, min: 0 },
        potentiallyBreakingChanges: { type: Number, default: 0, min: 0 },
        nonBreakingChanges: { type: Number, default: 0, min: 0 },
        affectedEndpointsCount: { type: Number, default: 0, min: 0 },
        totalChangesEvaluated: { type: Number, default: 0, min: 0 },
        totalFilesDiscovered: { type: Number, default: 0, min: 0 },
        totalFilesAnalyzed: { type: Number, default: 0, min: 0 },
        totalFilesSkipped: { type: Number, default: 0, min: 0 },
        totalCorrelations: { type: Number, default: 0, min: 0 },
        affectedCodeReferences: { type: Number, default: 0, min: 0 },
        totalFindingsStored: { type: Number, default: 0, min: 0 },
        totalAffectedFiles: { type: Number, default: 0, min: 0 },
        confirmedReadImpacts: { type: Number, default: 0, min: 0 },
        likelyReadImpacts: { type: Number, default: 0, min: 0 },
        potentiallyBreakingReadImpacts: { type: Number, default: 0, min: 0 },
        ambiguousCount: { type: Number, default: 0, min: 0 },
        writeOnlyCount: { type: Number, default: 0, min: 0 },
        endpointOnlyCount: { type: Number, default: 0, min: 0 },
        explicitRootCandidateCount: { type: Number, default: 0, min: 0 },
        unresolvedReferenceCount: { type: Number, default: 0, min: 0 },
        outOfScopeChangeCount: { type: Number, default: 0, min: 0 },
        unmatchedChangeCount: { type: Number, default: 0, min: 0 },
        totalConsumers: { type: Number, default: 0, min: 0 },
        impactedConsumers: { type: Number, default: 0, min: 0 },
        recommendedMigrationActions: { type: Number, default: 0, min: 0 },
        unsupportedMigrationChanges: { type: Number, default: 0, min: 0 },
        warningCount: { type: Number, default: 0, min: 0 },
        diagnosticCount: { type: Number, default: 0, min: 0 },
        byConfidence: { type: confidenceCountsSchema, default: () => ({}) },
        bySeverity: { type: severityCountsSchema, default: () => ({}) }
    },
    { _id: false }
);

const analysisFailureSchema = new mongoose.Schema(
    {
        code: { type: String, required: true, maxlength: 100 },
        message: { type: String, required: true, maxlength: 500 },
        stage: { type: String, default: "UNKNOWN", maxlength: 100 },
        occurredAt: { type: Date, default: Date.now },
        recoverable: { type: Boolean, default: false }
    },
    { _id: false }
);

const analysisMetadataSchema = new mongoose.Schema(
    {
        filesTruncated: { type: Boolean, default: false },
        correlationsTruncated: { type: Boolean, default: false },
        indexTruncated: { type: Boolean, default: false },
        pathInventoryTruncated: { type: Boolean, default: false },
        hasCompletePathInventory: { type: Boolean, default: false },
        warningsTruncated: { type: Boolean, default: false },
        diagnosticsTruncated: { type: Boolean, default: false },
        affectedFilesTruncated: { type: Boolean, default: false },
        affectedEndpointsTruncated: { type: Boolean, default: false },
        consumerImpactsTruncated: { type: Boolean, default: false },
        migrationSuggestionsTruncated: { type: Boolean, default: false },
        declaredBasePaths: { type: [String], default: [] },
        workerTimeoutMs: { type: Number, default: null },
        sourceArchiveSha256: { type: String, default: null }
    },
    { _id: false }
);

/**
 * Stores metadata, lifecycle state, summary statistics, and bounded warnings/diagnostics
 * for a unified pre-change impact analysis run.
 *
 * Unbounded correlation findings are stored separately in the `AnalysisFinding`
 * collection to avoid MongoDB's 16 MB BSON document size limit and support pagination.
 */
const analysisRunSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            index: true
        },
        sourceArtifact: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "SourceArtifact",
            required: true,
            index: true
        },
        oldSpecification: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Specification",
            required: true
        },
        newSpecification: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Specification",
            required: true
        },
        comparison: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Comparison",
            default: null
        },
        requestedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },
        sourceLabel: {
            type: String,
            trim: true,
            maxlength: 100,
            default: ""
        },
        sourceVersion: {
            type: String,
            trim: true,
            maxlength: 50,
            default: ""
        },
        oldVersion: {
            type: String,
            trim: true,
            maxlength: 50,
            default: ""
        },
        newVersion: {
            type: String,
            trim: true,
            maxlength: 50,
            default: ""
        },
        status: {
            type: String,
            enum: ANALYSIS_STATUS_LIST,
            default: ANALYSIS_STATUSES.PENDING,
            required: true,
            index: true
        },
        options: {
            type: analysisOptionsSchema,
            default: () => ({})
        },
        startedAt: {
            type: Date,
            default: null
        },
        completedAt: {
            type: Date,
            default: null
        },
        cancelledAt: {
            type: Date,
            default: null
        },
        durationMs: {
            type: Number,
            default: null,
            min: 0
        },
        summary: {
            type: analysisSummarySchema,
            default: () => ({})
        },
        affectedFiles: {
            type: [String],
            default: []
        },
        warnings: {
            type: [mongoose.Schema.Types.Mixed],
            default: []
        },
        diagnostics: {
            type: [mongoose.Schema.Types.Mixed],
            default: []
        },
        unifiedReport: {
            type: mongoose.Schema.Types.Mixed,
            default: null
        },
        failure: {
            type: analysisFailureSchema,
            default: null
        },
        metadata: {
            type: analysisMetadataSchema,
            default: () => ({})
        }
    },
    {
        timestamps: true,
        toJSON: {
            transform: (doc, ret) => {
                delete ret.__v;
                return ret;
            }
        },
        toObject: {
            transform: (doc, ret) => {
                delete ret.__v;
                return ret;
            }
        }
    }
);

analysisRunSchema.index({ project: 1, createdAt: -1 });
analysisRunSchema.index({ project: 1, status: 1, createdAt: -1 });
analysisRunSchema.index({
    project: 1,
    sourceArtifact: 1,
    oldSpecification: 1,
    newSpecification: 1,
    status: 1
});
analysisRunSchema.index({ status: 1, startedAt: 1 });

export const serializeAnalysisRun = (run) => ({
    id: run._id,
    project: run.project,
    sourceArtifact: run.sourceArtifact,
    oldSpecification: run.oldSpecification,
    newSpecification: run.newSpecification,
    comparison: run.comparison ?? null,
    requestedBy: run.requestedBy,
    sourceLabel: run.sourceLabel ?? "",
    sourceVersion: run.sourceVersion ?? "",
    oldVersion: run.oldVersion ?? "",
    newVersion: run.newVersion ?? "",
    status: run.status,
    options: run.options ?? {},
    startedAt: run.startedAt ?? null,
    completedAt: run.completedAt ?? null,
    cancelledAt: run.cancelledAt ?? null,
    durationMs: run.durationMs ?? null,
    summary: run.summary ?? {},
    affectedFiles: Array.isArray(run.affectedFiles) ? run.affectedFiles : [],
    warnings: Array.isArray(run.warnings) ? run.warnings : [],
    diagnostics: Array.isArray(run.diagnostics) ? run.diagnostics : [],
    unifiedReport: run.unifiedReport ?? null,
    failure: run.failure ?? null,
    metadata: run.metadata ?? {},
    createdAt: run.createdAt,
    updatedAt: run.updatedAt
});

const AnalysisRun = mongoose.model("AnalysisRun", analysisRunSchema);

export default AnalysisRun;
