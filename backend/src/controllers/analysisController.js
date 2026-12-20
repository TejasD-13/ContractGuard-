import mongoose from "mongoose";

import { serializeAnalysisRun } from "../models/AnalysisRun.js";
import { queryAnalysisFindings } from "../services/analysis/analysisFindingPersistence.js";
import { defaultAnalysisExecutionManager } from "../services/analysis/analysisExecutionManager.js";
import {
    AnalysisServiceError,
    createAnalysisRun,
    getAnalysisRunById,
    listAnalysisRuns
} from "../services/analysis/analysisRunService.js";
import {
    listAnalysesQuerySchema,
    listFindingsQuerySchema,
    startAnalysisSchema
} from "../validators/analysisValidator.js";

const formatZodIssues = (issues) =>
    issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message
    }));

const handleServiceError = (res, error, fallbackCode, fallbackMessage) => {
    if (error instanceof AnalysisServiceError) {
        return res.status(error.statusCode || 400).json({
            success: false,
            code: error.code,
            message: error.message
        });
    }

    console.error(`${fallbackCode}:`, error);
    return res.status(500).json({
        success: false,
        code: fallbackCode,
        message: fallbackMessage
    });
};

export const createAnalysisController = ({
    executionManager = defaultAnalysisExecutionManager
} = {}) => {
    // POST /api/projects/:projectId/analyses
    const startAnalysis = async (req, res) => {
        try {
            const parsed = startAnalysisSchema.safeParse(req.body || {});
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    code: "VALIDATION_ERROR",
                    message: "Validation failed",
                    errors: formatZodIssues(parsed.error.issues)
                });
            }

            const {
                sourceArtifactId,
                existingSpecificationId,
                proposedSpecificationId,
                options
            } = parsed.data;

            const run = await createAnalysisRun({
                projectId: req.project._id,
                sourceArtifactId,
                oldSpecificationId: existingSpecificationId,
                newSpecificationId: proposedSpecificationId,
                requestedBy: req.user._id,
                options
            });

            // Non-blocking background execution inside bounded worker-thread runner
            executionManager.enqueue({
                runId: run._id,
                projectId: req.project._id
            });

            return res.status(202).json({
                success: true,
                message: "Source-code impact analysis queued successfully",
                data: serializeAnalysisRun(run)
            });
        } catch (error) {
            return handleServiceError(
                res,
                error,
                "ANALYSIS_START_FAILED",
                "Failed to start source-code impact analysis"
            );
        }
    };

    // GET /api/projects/:projectId/analyses
    const getAnalysisHistory = async (req, res) => {
        try {
            const parsed = listAnalysesQuerySchema.safeParse(req.query || {});
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    code: "VALIDATION_ERROR",
                    message: "Invalid query parameters",
                    errors: formatZodIssues(parsed.error.issues)
                });
            }

            const result = await listAnalysisRuns({
                projectId: req.project._id,
                status: parsed.data.status,
                page: parsed.data.page,
                limit: parsed.data.limit
            });

            return res.status(200).json({
                success: true,
                total: result.total,
                page: result.page,
                limit: result.limit,
                totalPages: result.totalPages,
                data: result.runs
            });
        } catch (error) {
            return handleServiceError(
                res,
                error,
                "ANALYSIS_LIST_FAILED",
                "Failed to fetch analysis history"
            );
        }
    };

    // GET /api/projects/:projectId/analyses/:analysisId
    const getAnalysisById = async (req, res) => {
        try {
            const { analysisId } = req.params;
            if (!mongoose.isValidObjectId(analysisId)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ANALYSIS_RUN_ID",
                    message: "Invalid analysis run ID"
                });
            }

            const run = await getAnalysisRunById({
                runId: analysisId,
                projectId: req.project._id
            });

            return res.status(200).json({
                success: true,
                data: run
            });
        } catch (error) {
            return handleServiceError(
                res,
                error,
                "ANALYSIS_FETCH_FAILED",
                "Failed to fetch analysis run"
            );
        }
    };

    // GET /api/projects/:projectId/analyses/:analysisId/findings
    const getAnalysisFindings = async (req, res) => {
        try {
            const { analysisId } = req.params;
            if (!mongoose.isValidObjectId(analysisId)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ANALYSIS_RUN_ID",
                    message: "Invalid analysis run ID"
                });
            }

            const parsed = listFindingsQuerySchema.safeParse(req.query || {});
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    code: "VALIDATION_ERROR",
                    message: "Invalid query parameters",
                    errors: formatZodIssues(parsed.error.issues)
                });
            }

            // Verify run ownership under req.project._id before querying findings
            await getAnalysisRunById({
                runId: analysisId,
                projectId: req.project._id
            });

            const result = await queryAnalysisFindings({
                projectId: req.project._id,
                runId: analysisId,
                recordKind: parsed.data.recordKind,
                confidence: parsed.data.confidence,
                severity: parsed.data.severity,
                filePath: parsed.data.filePath,
                page: parsed.data.page,
                limit: parsed.data.limit
            });

            return res.status(200).json({
                success: true,
                total: result.total,
                page: result.page,
                limit: result.limit,
                totalPages: result.totalPages,
                data: result.findings
            });
        } catch (error) {
            return handleServiceError(
                res,
                error,
                "ANALYSIS_FINDINGS_FAILED",
                "Failed to fetch analysis findings"
            );
        }
    };

    // DELETE /api/projects/:projectId/analyses/:analysisId
    const cancelAnalysis = async (req, res) => {
        try {
            const { analysisId } = req.params;
            if (!mongoose.isValidObjectId(analysisId)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ANALYSIS_RUN_ID",
                    message: "Invalid analysis run ID"
                });
            }

            const cancelled = await executionManager.cancelRun({
                runId: analysisId,
                projectId: req.project._id
            });

            return res.status(200).json({
                success: true,
                message: "Analysis run cancelled successfully",
                data: cancelled
            });
        } catch (error) {
            return handleServiceError(
                res,
                error,
                "ANALYSIS_CANCEL_FAILED",
                "Failed to cancel analysis run"
            );
        }
    };

    return {
        startAnalysis,
        getAnalysisHistory,
        getAnalysisById,
        getAnalysisFindings,
        cancelAnalysis
    };
};

const defaultController = createAnalysisController();

export const {
    startAnalysis,
    getAnalysisHistory,
    getAnalysisById,
    getAnalysisFindings,
    cancelAnalysis
} = defaultController;
