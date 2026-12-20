import mongoose from "mongoose";

import { ANALYSIS_FINDING_KINDS } from "../config/analysisConfig.js";

/**
 * Companion collection storing individual findings emitted by an AnalysisRun.
 * Keeps AnalysisRun documents compact and well under MongoDB's 16 MB BSON cap
 * while enabling indexed pagination and filtering by kind, confidence, severity, and file.
 */
const analysisFindingSchema = new mongoose.Schema(
    {
        analysisRun: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AnalysisRun",
            required: true,
            index: true
        },
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            index: true
        },
        recordKind: {
            type: String,
            enum: ANALYSIS_FINDING_KINDS,
            required: true
        },
        correlationId: {
            type: String,
            default: null
        },
        changeId: {
            type: String,
            default: null
        },
        changeType: {
            type: String,
            default: null
        },
        severity: {
            type: String,
            enum: ["BREAKING", "POTENTIALLY_BREAKING", "NON_BREAKING", null],
            default: null
        },
        severityRank: {
            type: Number,
            default: 0
        },
        direction: {
            type: String,
            default: null
        },
        matchScope: {
            type: String,
            default: null
        },
        impactClassification: {
            type: String,
            default: null
        },
        confidence: {
            type: String,
            enum: ["HIGH", "MEDIUM", "LOW", null],
            default: null
        },
        confidenceRank: {
            type: Number,
            default: 0
        },
        isAmbiguous: {
            type: Boolean,
            default: false
        },
        impactUsage: {
            type: String,
            default: null
        },
        isReadImpact: {
            type: Boolean,
            default: false
        },
        endpoint: {
            type: String,
            default: null
        },
        method: {
            type: String,
            default: null
        },
        statusCode: {
            type: String,
            default: null
        },
        propertyPath: {
            type: String,
            default: null
        },
        filePath: {
            type: String,
            default: null
        },
        payload: {
            type: mongoose.Schema.Types.Mixed,
            required: true
        }
    },
    {
        timestamps: true,
        toJSON: {
            transform: (doc, ret) => {
                delete ret.__v;
                return ret;
            }
        }
    }
);

analysisFindingSchema.index({
    analysisRun: 1,
    recordKind: 1,
    confidenceRank: -1,
    severityRank: -1,
    filePath: 1
});
analysisFindingSchema.index({ project: 1, analysisRun: 1, filePath: 1 });

const AnalysisFinding = mongoose.model("AnalysisFinding", analysisFindingSchema);

export default AnalysisFinding;
