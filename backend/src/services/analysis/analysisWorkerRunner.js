import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { ANALYSIS_LIMITS } from "../../config/analysisConfig.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_STATIC_ANALYSIS_WORKER_PATH = path.resolve(
    __dirname,
    "..",
    "..",
    "workers",
    "staticAnalysisWorker.js"
);

export class AnalysisExecutionError extends Error {
    constructor(code, message, statusCode = 500, options = {}) {
        super(message);
        this.name = "AnalysisExecutionError";
        this.code = code;
        this.statusCode = statusCode;
        if (options.stage !== undefined) {
            this.stage = options.stage;
        }
        if (options.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}

const validatePositiveInt = (value, fallback, name) => {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
        throw new AnalysisExecutionError(
            "INVALID_WORKER_CONFIG",
            `${name} must be a positive integer`,
            400
        );
    }
    return value;
};

/**
 * Bounded node:worker_threads executor for CPU-intensive static AST analysis.
 * Isolates synchronous TypeScript parsing/correlation from the Express event loop,
 * enforces concurrency, queue, memory, and timeout caps, and handles crashes/cancellation safely.
 *
 * Uploaded source code is NEVER executed — only passed as plain text data to a trusted worker.
 */
export const createAnalysisWorkerRunner = (options = {}) => {
    const workerPath = options.workerPath ?? DEFAULT_STATIC_ANALYSIS_WORKER_PATH;
    const maxConcurrent = validatePositiveInt(
        options.maxConcurrent,
        ANALYSIS_LIMITS.MAX_CONCURRENT_WORKERS,
        "maxConcurrent"
    );
    const maxQueued = validatePositiveInt(
        options.maxQueued,
        ANALYSIS_LIMITS.MAX_QUEUED_RUNS,
        "maxQueued"
    );
    const defaultTimeoutMs = validatePositiveInt(
        options.timeoutMs,
        ANALYSIS_LIMITS.WORKER_TIMEOUT_MS,
        "timeoutMs"
    );
    const maxOldGenerationSizeMb = validatePositiveInt(
        options.maxOldGenerationSizeMb,
        ANALYSIS_LIMITS.WORKER_MAX_OLD_GEN_MB,
        "maxOldGenerationSizeMb"
    );
    const maxYoungGenerationSizeMb = validatePositiveInt(
        options.maxYoungGenerationSizeMb,
        ANALYSIS_LIMITS.WORKER_MAX_YOUNG_GEN_MB,
        "maxYoungGenerationSizeMb"
    );

    const queue = [];
    const activeWorkers = new Set();
    let activeCount = 0;
    let isShuttingDown = false;

    const drainQueue = () => {
        while (!isShuttingDown && activeCount < maxConcurrent && queue.length > 0) {
            const task = queue.shift();
            if (task.cancelled) {
                continue;
            }
            startTask(task);
        }
    };

    const startTask = (task) => {
        activeCount += 1;

        let worker = null;
        let timeoutId = null;
        let settled = false;

        const cleanup = () => {
            if (timeoutId) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }
            if (task.signal && task.onAbort) {
                task.signal.removeEventListener("abort", task.onAbort);
            }
            if (worker) {
                activeWorkers.delete(worker);
            }
        };

        const terminateWorkerQuietly = (targetWorker) => {
            if (!targetWorker) {
                return;
            }
            targetWorker.terminate().catch(() => {
                // Worker may already have exited; error is reported via settled rejection.
            });
        };

        const settle = (fn, value) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            activeCount = Math.max(0, activeCount - 1);
            fn(value);
            drainQueue();
        };

        if (task.signal?.aborted || task.cancelled) {
            settle(
                task.reject,
                new AnalysisExecutionError(
                    "ANALYSIS_CANCELLED",
                    "Analysis worker task was cancelled before starting",
                    409,
                    { stage: "WORKER_QUEUE" }
                )
            );
            return;
        }

        try {
            worker = new Worker(workerPath, {
                workerData: task.payload,
                resourceLimits: {
                    maxOldGenerationSizeMb,
                    maxYoungGenerationSizeMb
                }
            });
        } catch (spawnError) {
            settle(
                task.reject,
                new AnalysisExecutionError(
                    "WORKER_SPAWN_FAILED",
                    "Failed to start static analysis worker thread",
                    500,
                    { stage: "WORKER_SPAWN", cause: spawnError }
                )
            );
            return;
        }

        activeWorkers.add(worker);
        task.worker = worker;

        task.onAbort = () => {
            if (settled) {
                return;
            }
            terminateWorkerQuietly(worker);
            settle(
                task.reject,
                new AnalysisExecutionError(
                    "ANALYSIS_CANCELLED",
                    "Analysis worker task was cancelled",
                    409,
                    { stage: "WORKER_EXECUTION" }
                )
            );
        };

        if (task.signal) {
            task.signal.addEventListener("abort", task.onAbort, { once: true });
        }

        timeoutId = setTimeout(() => {
            if (settled) {
                return;
            }
            terminateWorkerQuietly(worker);
            settle(
                task.reject,
                new AnalysisExecutionError(
                    "WORKER_TIMEOUT",
                    `Analysis worker exceeded execution timeout of ${task.timeoutMs} ms`,
                    504,
                    { stage: "WORKER_EXECUTION" }
                )
            );
        }, task.timeoutMs);

        // Allow Node to exit cleanly if only idle timeout handle remains
        if (typeof timeoutId.unref === "function") {
            timeoutId.unref();
        }

        worker.on("message", (message) => {
            if (settled) {
                return;
            }

            if (message && message.ok === true) {
                terminateWorkerQuietly(worker);
                settle(task.resolve, message.result);
                return;
            }

            const errPayload = message?.error || {};
            terminateWorkerQuietly(worker);
            settle(
                task.reject,
                new AnalysisExecutionError(
                    typeof errPayload.code === "string" ? errPayload.code : "WORKER_EXECUTION_FAILED",
                    typeof errPayload.message === "string"
                        ? errPayload.message
                        : "Static analysis worker reported an error",
                    typeof errPayload.statusCode === "number" ? errPayload.statusCode : 500,
                    { stage: errPayload.stage || "WORKER_EXECUTION" }
                )
            );
        });

        worker.on("error", (workerError) => {
            if (settled) {
                return;
            }
            terminateWorkerQuietly(worker);
            settle(
                task.reject,
                new AnalysisExecutionError(
                    "WORKER_CRASHED",
                    workerError?.message || "Static analysis worker crashed unexpectedly",
                    500,
                    { stage: "WORKER_EXECUTION", cause: workerError }
                )
            );
        });

        worker.on("exit", (exitCode) => {
            if (settled) {
                return;
            }
            settle(
                task.reject,
                new AnalysisExecutionError(
                    "WORKER_EXITED",
                    exitCode === 0
                        ? "Static analysis worker exited without returning a result"
                        : `Static analysis worker exited unexpectedly with code ${exitCode}`,
                    500,
                    { stage: "WORKER_EXECUTION" }
                )
            );
        });
    };

    const run = (payload, runOptions = {}) => {
        if (isShuttingDown) {
            return Promise.reject(
                new AnalysisExecutionError(
                    "WORKER_RUNNER_SHUTDOWN",
                    "Analysis worker runner is shutting down",
                    503,
                    { stage: "WORKER_QUEUE" }
                )
            );
        }

        const timeoutMs = validatePositiveInt(
            runOptions.timeoutMs,
            defaultTimeoutMs,
            "timeoutMs"
        );
        const signal = runOptions.signal;

        if (signal?.aborted) {
            return Promise.reject(
                new AnalysisExecutionError(
                    "ANALYSIS_CANCELLED",
                    "Analysis worker task was cancelled before enqueueing",
                    409,
                    { stage: "WORKER_QUEUE" }
                )
            );
        }

        if (activeCount >= maxConcurrent && queue.length >= maxQueued) {
            return Promise.reject(
                new AnalysisExecutionError(
                    "ANALYSIS_QUEUE_FULL",
                    `Analysis queue is at capacity (${maxQueued} pending runs)`,
                    429,
                    { stage: "WORKER_QUEUE" }
                )
            );
        }

        return new Promise((resolve, reject) => {
            const task = {
                payload,
                timeoutMs,
                signal,
                resolve,
                reject,
                cancelled: false,
                worker: null,
                onAbort: null
            };

            if (activeCount < maxConcurrent) {
                startTask(task);
                return;
            }

            if (signal) {
                task.onAbort = () => {
                    if (task.cancelled) {
                        return;
                    }
                    task.cancelled = true;
                    const idx = queue.indexOf(task);
                    if (idx !== -1) {
                        queue.splice(idx, 1);
                    }
                    reject(
                        new AnalysisExecutionError(
                            "ANALYSIS_CANCELLED",
                            "Queued analysis worker task was cancelled",
                            409,
                            { stage: "WORKER_QUEUE" }
                        )
                    );
                };
                signal.addEventListener("abort", task.onAbort, { once: true });
            }

            queue.push(task);
        });
    };

    const shutdown = async () => {
        isShuttingDown = true;

        while (queue.length > 0) {
            const task = queue.shift();
            task.cancelled = true;
            if (task.signal && task.onAbort) {
                task.signal.removeEventListener("abort", task.onAbort);
            }
            task.reject(
                new AnalysisExecutionError(
                    "WORKER_RUNNER_SHUTDOWN",
                    "Analysis worker runner shut down before task started",
                    503,
                    { stage: "WORKER_QUEUE" }
                )
            );
        }

        const terminations = Array.from(activeWorkers).map((w) =>
            w.terminate().catch(() => {})
        );
        await Promise.all(terminations);
    };

    return {
        run,
        shutdown,
        getActiveCount: () => activeCount,
        getQueueLength: () => queue.length,
        getLimits: () => ({
            maxConcurrent,
            maxQueued,
            timeoutMs: defaultTimeoutMs,
            maxOldGenerationSizeMb,
            maxYoungGenerationSizeMb
        })
    };
};

// Shared singleton runner for production analysis orchestration (Batch 4.2)
export const defaultAnalysisWorkerRunner = createAnalysisWorkerRunner();
