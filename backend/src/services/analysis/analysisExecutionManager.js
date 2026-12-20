import mongoose from "mongoose";

import { ANALYSIS_STATUSES } from "../../config/analysisConfig.js";
import AnalysisRun, { serializeAnalysisRun } from "../../models/AnalysisRun.js";
import { executeAnalysisRun } from "./analysisPipelineService.js";
import {
    AnalysisServiceError,
    markRunCancelled
} from "./analysisRunService.js";
import { defaultAnalysisWorkerRunner } from "./analysisWorkerRunner.js";

/**
 * Tracks active in-process analysis executions so DELETE /:analysisId and
 * project deletion can abort running or queued worker threads immediately.
 */
export const createAnalysisExecutionManager = ({
    workerRunner = defaultAnalysisWorkerRunner,
    tempRoot
} = {}) => {
    const activeRuns = new Map();

    const enqueue = ({ runId, projectId, timeoutMs, customWorkerRunner, customTempRoot }) => {
        const key = String(runId);
        const controller = new AbortController();

        const executionPromise = executeAnalysisRun({
            runId,
            projectId,
            signal: controller.signal,
            timeoutMs,
            workerRunner: customWorkerRunner ?? workerRunner,
            tempRoot: customTempRoot ?? tempRoot
        })
            .catch(() => {
                // Terminal status (FAILED / CANCELLED) is already persisted inside executeAnalysisRun.
                // Suppress unhandled rejection for background execution while keeping the error recorded in DB.
            })
            .finally(() => {
                const current = activeRuns.get(key);
                if (current?.controller === controller) {
                    activeRuns.delete(key);
                }
            });

        activeRuns.set(key, {
            runId: key,
            projectId: String(projectId),
            controller,
            promise: executionPromise
        });

        return executionPromise;
    };

    const cancelRun = async ({
        runId,
        projectId,
        reason = "Analysis run was cancelled by user"
    }) => {
        if (!mongoose.isValidObjectId(runId)) {
            throw new AnalysisServiceError("INVALID_ANALYSIS_RUN_ID", "Invalid analysis run ID", 400);
        }
        if (!mongoose.isValidObjectId(projectId)) {
            throw new AnalysisServiceError("INVALID_PROJECT_ID", "Invalid project ID", 400);
        }

        const existing = await AnalysisRun.findOne({ _id: runId, project: projectId });
        if (!existing) {
            throw new AnalysisServiceError(
                "ANALYSIS_RUN_NOT_FOUND",
                "Analysis run not found in this project",
                404
            );
        }

        if (
            existing.status !== ANALYSIS_STATUSES.PENDING &&
            existing.status !== ANALYSIS_STATUSES.PROCESSING
        ) {
            throw new AnalysisServiceError(
                "INVALID_STATUS_TRANSITION",
                `Cannot cancel analysis run while status is '${existing.status}'`,
                409
            );
        }

        const key = String(runId);
        const active = activeRuns.get(key);

        if (active && !active.controller.signal.aborted) {
            active.controller.abort();
        }

        // Persist CANCELLED immediately if still PENDING/PROCESSING, or wait for active promise
        // to finalize cleanly without racing on terminal transitions.
        let updatedRun = null;
        try {
            updatedRun = await markRunCancelled({ runId, projectId, reason });
        } catch (err) {
            if (err instanceof AnalysisServiceError && err.code === "INVALID_STATUS_TRANSITION") {
                const latest = await AnalysisRun.findOne({ _id: runId, project: projectId });
                if (latest?.status === ANALYSIS_STATUSES.CANCELLED) {
                    updatedRun = latest;
                } else {
                    throw new AnalysisServiceError(
                        "INVALID_STATUS_TRANSITION",
                        `Cannot cancel analysis run while status is '${latest?.status || "FINALIZED"}'`,
                        409
                    );
                }
            } else {
                throw err;
            }
        }

        if (active) {
            await active.promise.catch(() => {});
        }

        return serializeAnalysisRun(updatedRun);
    };

    const cancelProjectRuns = async (projectId) => {
        const projKey = String(projectId);
        const matching = [];

        for (const entry of activeRuns.values()) {
            if (entry.projectId === projKey) {
                matching.push(entry);
            }
        }

        for (const entry of matching) {
            if (!entry.controller.signal.aborted) {
                entry.controller.abort();
            }
        }

        await AnalysisRun.updateMany(
            {
                project: projectId,
                status: { $in: [ANALYSIS_STATUSES.PENDING, ANALYSIS_STATUSES.PROCESSING] }
            },
            {
                $set: {
                    status: ANALYSIS_STATUSES.CANCELLED,
                    cancelledAt: new Date(),
                    completedAt: new Date(),
                    failure: {
                        code: "PROJECT_DELETED",
                        message: "Analysis run was cancelled because the project was deleted",
                        stage: "CANCELLED",
                        occurredAt: new Date(),
                        recoverable: false
                    }
                }
            }
        );

        await Promise.all(matching.map((entry) => entry.promise.catch(() => {})));
        return { cancelledCount: matching.length };
    };

    const getActiveCount = () => activeRuns.size;

    const waitForAll = async () => {
        const pending = Array.from(activeRuns.values()).map((entry) => entry.promise.catch(() => {}));
        await Promise.all(pending);
    };

    return {
        enqueue,
        cancelRun,
        cancelProjectRuns,
        getActiveCount,
        waitForAll
    };
};

export const defaultAnalysisExecutionManager = createAnalysisExecutionManager();
