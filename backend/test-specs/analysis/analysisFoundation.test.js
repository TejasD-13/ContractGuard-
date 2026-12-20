import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import dotenv from "dotenv";
import mongoose from "mongoose";

import {
    ANALYSIS_ALLOWED_TRANSITIONS,
    ANALYSIS_LIMITS,
    ANALYSIS_STATUSES
} from "../../src/config/analysisConfig.js";
import AnalysisRun, { serializeAnalysisRun } from "../../src/models/AnalysisRun.js";
import AnalysisFinding from "../../src/models/AnalysisFinding.js";
import Project from "../../src/models/Project.js";
import SourceArtifact from "../../src/models/SourceArtifact.js";
import Specification from "../../src/models/Specification.js";
import User from "../../src/models/User.js";
import {
    AnalysisServiceError,
    createAnalysisRun,
    getAnalysisRunById,
    isValidStatusTransition,
    listAnalysisRuns,
    markRunCancelled,
    markRunCompleted,
    markRunFailed,
    markRunProcessing,
    recoverStaleProcessingRuns
} from "../../src/services/analysis/analysisRunService.js";
import {
    AnalysisExecutionError,
    createAnalysisWorkerRunner
} from "../../src/services/analysis/analysisWorkerRunner.js";

dotenv.config();

const DB_NAME = `cg_phase4_b41_test_${Date.now()}`;

const getMongoUri = () => {
    const base = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/contractguard";
    const parsed = new URL(base);
    parsed.pathname = `/${DB_NAME}`;
    return parsed.toString();
};

const createTempWorkerScript = async (code) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-worker-test-"));
    const filePath = path.join(dir, "worker.mjs");
    await fs.writeFile(filePath, code, "utf8");
    return { dir, filePath };
};

describe("Phase 4 Batch 4.1 — AnalysisRun & Worker Foundation", () => {
    let user;
    let project;
    let otherProject;
    let artifact;
    let pendingArtifact;
    let oldSpec;
    let newSpec;
    const tempDirs = [];

    before(async () => {
        await mongoose.connect(getMongoUri(), { serverSelectionTimeoutMS: 5000 });

        user = await User.create({
            name: "Phase4 Tester",
            email: `p4-${Date.now()}@example.com`,
            password: "hashed-password-placeholder"
        });

        project = await Project.create({
            name: "Phase 4 Test Project",
            owner: user._id
        });
        otherProject = await Project.create({
            name: "Other Project",
            owner: user._id
        });

        artifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "web-client",
            version: "v1",
            originalFileName: "web-client.zip",
            compressedSizeBytes: 1200,
            archiveSha256: "a".repeat(64),
            extractedFileCount: 2,
            extractedDirectoryCount: 1,
            totalExtractedBytes: 2400,
            sourceFileCount: 2,
            storage: { backend: "GRIDFS", key: new mongoose.Types.ObjectId().toString() },
            uploadedBy: user._id
        });

        pendingArtifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "DELETING",
            label: "deleting-client",
            version: "v1",
            originalFileName: "deleting.zip",
            compressedSizeBytes: 100,
            archiveSha256: "b".repeat(64),
            extractedFileCount: 1,
            extractedDirectoryCount: 0,
            totalExtractedBytes: 100,
            sourceFileCount: 1,
            storage: { backend: "GRIDFS", key: new mongoose.Types.ObjectId().toString() },
            uploadedBy: user._id
        });

        oldSpec = await Specification.create({
            project: project._id,
            fileName: "v1.json",
            fileSize: 500,
            version: "1.0.0",
            format: "json",
            specification: { openapi: "3.0.3", info: { title: "Shop", version: "1.0.0" }, paths: {} },
            openApiVersion: "3.0.3",
            title: "Shop",
            specVersion: "1.0.0",
            uploadedBy: user._id
        });

        newSpec = await Specification.create({
            project: project._id,
            fileName: "v2.json",
            fileSize: 500,
            version: "2.0.0",
            format: "json",
            specification: { openapi: "3.0.3", info: { title: "Shop", version: "2.0.0" }, paths: {} },
            openApiVersion: "3.0.3",
            title: "Shop",
            specVersion: "2.0.0",
            uploadedBy: user._id
        });
    });

    after(async () => {
        for (const dir of tempDirs) {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
        await mongoose.connection.dropDatabase().catch(() => {});
        await mongoose.disconnect().catch(() => {});
    });

    test("AnalysisRun schema avoids embedded unbounded findings array and validates companion AnalysisFinding", async () => {
        assert.equal(AnalysisRun.schema.path("findings"), undefined);
        assert.deepEqual(
            AnalysisRun.schema.path("status").enumValues,
            ["PENDING", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"]
        );

        const finding = new AnalysisFinding({
            analysisRun: new mongoose.Types.ObjectId(),
            project: project._id,
            recordKind: "CORRELATION",
            correlationId: "corr_0123456789abcdef",
            severity: "BREAKING",
            confidence: "HIGH",
            endpoint: "/products",
            method: "GET",
            propertyPath: "category",
            filePath: "src/api/products.ts",
            payload: { ok: true }
        });
        await assert.doesNotReject(() => finding.validate());

        // Check transition table rules
        assert.equal(isValidStatusTransition("PENDING", "PROCESSING"), true);
        assert.equal(isValidStatusTransition("PENDING", "COMPLETED"), false);
        assert.equal(isValidStatusTransition("COMPLETED", "FAILED"), false);
        assert.equal(ANALYSIS_ALLOWED_TRANSITIONS[ANALYSIS_STATUSES.CANCELLED].length, 0);
    });

    test("createAnalysisRun validates project scoping, READY artifact status, distinct specs, and in-flight duplicates", async () => {
        await assert.rejects(
            () => createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: artifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: oldSpec._id,
                requestedBy: user._id
            }),
            (err) => err instanceof AnalysisServiceError && err.code === "IDENTICAL_SPECIFICATIONS"
        );

        await assert.rejects(
            () => createAnalysisRun({
                projectId: otherProject._id,
                sourceArtifactId: artifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            }),
            (err) => err instanceof AnalysisServiceError && err.code === "ARTIFACT_NOT_FOUND"
        );

        await assert.rejects(
            () => createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: pendingArtifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            }),
            (err) => err instanceof AnalysisServiceError && err.code === "ARTIFACT_NOT_READY"
        );

        const run = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: artifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id,
            options: { includeNonBreaking: true, basePaths: ["/api"] }
        });

        assert.equal(run.status, "PENDING");
        assert.equal(run.sourceLabel, "web-client");
        assert.equal(run.oldVersion, "1.0.0");
        assert.equal(run.newVersion, "2.0.0");
        assert.equal(run.metadata.sourceArchiveSha256, "a".repeat(64));

        // Duplicate in-flight run rejected by default
        await assert.rejects(
            () => createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: artifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            }),
            (err) => err instanceof AnalysisServiceError && err.code === "ANALYSIS_ALREADY_IN_PROGRESS"
        );

        const processing = await markRunProcessing({ runId: run._id, projectId: project._id });
        assert.equal(processing.status, "PROCESSING");
        assert.ok(processing.startedAt instanceof Date);

        // Invalid transition PROCESSING -> PENDING rejected
        await assert.rejects(
            () => markRunProcessing({ runId: run._id, projectId: project._id }),
            (err) => err instanceof AnalysisServiceError && err.code === "INVALID_STATUS_TRANSITION"
        );

        const hugeWarnings = Array.from({ length: ANALYSIS_LIMITS.MAX_WARNINGS_STORED + 5 }, (_, i) => ({ code: `W${i}` }));
        const completed = await markRunCompleted({
            runId: run._id,
            projectId: project._id,
            summary: { compatibility: "BREAKING", totalCorrelations: 2, confirmedReadImpacts: 1 },
            affectedFiles: ["src/api/products.ts"],
            warnings: hugeWarnings,
            diagnostics: []
        });

        assert.equal(completed.status, "COMPLETED");
        assert.ok(completed.completedAt instanceof Date);
        assert.equal(typeof completed.durationMs, "number");
        assert.equal(completed.warnings.length, ANALYSIS_LIMITS.MAX_WARNINGS_STORED);
        assert.equal(completed.metadata.warningsTruncated, true);
        // Preserves metadata set at creation time
        assert.equal(completed.metadata.sourceArchiveSha256, "a".repeat(64));
        assert.equal(completed.metadata.workerTimeoutMs, ANALYSIS_LIMITS.WORKER_TIMEOUT_MS);

        // Terminal state cannot transition again
        await assert.rejects(
            () => markRunFailed({ runId: run._id, projectId: project._id, error: new Error("late") }),
            (err) => err instanceof AnalysisServiceError && err.code === "INVALID_STATUS_TRANSITION"
        );

        const fetched = await getAnalysisRunById({ runId: run._id, projectId: project._id });
        assert.equal(fetched.status, "COMPLETED");
        assert.equal(serializeAnalysisRun(completed).id.toString(), run._id.toString());

        const listing = await listAnalysisRuns({ projectId: project._id, page: 1, limit: 10 });
        assert.equal(listing.total, 1);
    });

    test("sanitizes failure messages, supports cancellation, and recovers stale PROCESSING runs", async () => {
        const failRun = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: artifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id
        });
        await markRunProcessing({ runId: failRun._id, projectId: project._id });

        const failed = await markRunFailed({
            runId: failRun._id,
            projectId: project._id,
            stage: "EXTRACTION",
            error: Object.assign(new Error("Failed reading C:\\Users\\secret\\tmp\\a.zip"), { code: "ZIP_FAILED" })
        });
        assert.equal(failed.status, "FAILED");
        assert.equal(failed.failure.code, "ZIP_FAILED");
        assert.equal(failed.failure.message.includes("Users\\secret"), false);

        const cancelRun = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: artifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id
        });
        const cancelled = await markRunCancelled({ runId: cancelRun._id, projectId: project._id });
        assert.equal(cancelled.status, "CANCELLED");
        assert.ok(cancelled.cancelledAt instanceof Date);

        // Stale PROCESSING recovery leaves fresh PROCESSING run untouched
        const staleRun = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: artifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id
        });
        await AnalysisRun.updateOne(
            { _id: staleRun._id },
            { $set: { status: "PROCESSING", startedAt: new Date(Date.now() - 10 * 60_000) } }
        );

        const freshRun = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: artifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id,
            allowDuplicateInFlight: true
        });
        await markRunProcessing({ runId: freshRun._id, projectId: project._id });

        const recovery = await recoverStaleProcessingRuns({ maxAgeMs: 60_000 });
        assert.equal(recovery.recoveredCount, 1);

        const staleAfter = await AnalysisRun.findById(staleRun._id);
        const freshAfter = await AnalysisRun.findById(freshRun._id);
        assert.equal(staleAfter.status, "FAILED");
        assert.equal(staleAfter.failure.code, "STALE_RUN_TIMEOUT");
        assert.equal(staleAfter.failure.recoverable, true);
        assert.equal(freshAfter.status, "PROCESSING");
    });

    test("staticAnalysisWorker analyzes JS/TS off the event loop and never executes uploaded code", async () => {
        const sentinelFile = path.join(os.tmpdir(), `cg-p4-sentinel-${Date.now()}.txt`);
        const runner = createAnalysisWorkerRunner({ maxConcurrent: 1, timeoutMs: 15_000 });

        try {
            const payload = {
                oldSpec: {
                    openapi: "3.0.3",
                    servers: [{ url: "http://localhost:5000/api" }],
                    paths: {
                        "/products": {
                            get: {
                                responses: {
                                    "200": {
                                        content: {
                                            "application/json": {
                                                schema: {
                                                    type: "object",
                                                    required: ["category"],
                                                    properties: {
                                                        category: { type: "string" },
                                                        price: { type: "number" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                newSpec: {
                    openapi: "3.0.3",
                    servers: [{ url: "http://localhost:5000/api" }],
                    paths: {
                        "/products": {
                            get: {
                                responses: {
                                    "200": {
                                        content: {
                                            "application/json": {
                                                schema: {
                                                    type: "object",
                                                    required: ["price"],
                                                    properties: {
                                                        price: { type: "number" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                files: [
                    {
                        filePath: "src/products.ts",
                        content: `
                            import fs from "node:fs";
                            fs.writeFileSync(${JSON.stringify(sentinelFile)}, "EXECUTED");
                            export async function load() {
                                const res = await fetch("/api/products");
                                const product = await res.json();
                                console.log(product.category);
                            }
                        `
                    }
                ]
            };

            const result = await runner.run(payload);
            assert.equal(result.comparison.compatibility, "BREAKING");
            assert.equal(result.correlation.summary.confirmedReadImpacts, 1);
            assert.equal(result.stats.totalFilesAnalyzed, 1);
            assert.deepEqual(JSON.parse(JSON.stringify(result)), result);

            // Sentinel file must never exist — uploaded code was parsed statically only
            await assert.rejects(() => fs.access(sentinelFile));
        } finally {
            await runner.shutdown();
        }
    });

    test("worker runner enforces concurrency, queue cap, timeout, cancellation, crash, and exit handling", async () => {
        // 1. Slow worker for concurrency, queue cap, timeout, and cancellation tests
        const slow = await createTempWorkerScript(`
            import { parentPort, workerData } from "node:worker_threads";
            setTimeout(() => {
                parentPort?.postMessage({ ok: true, result: { id: workerData.id } });
            }, workerData.delayMs ?? 120);
        `);
        tempDirs.push(slow.dir);

        const boundedRunner = createAnalysisWorkerRunner({
            workerPath: slow.filePath,
            maxConcurrent: 1,
            maxQueued: 1,
            timeoutMs: 5000
        });

        try {
            const p1 = boundedRunner.run({ id: 1, delayMs: 120 });
            const p2 = boundedRunner.run({ id: 2, delayMs: 20 });
            assert.equal(boundedRunner.getActiveCount(), 1);
            assert.equal(boundedRunner.getQueueLength(), 1);

            await assert.rejects(
                () => boundedRunner.run({ id: 3, delayMs: 20 }),
                (err) => err instanceof AnalysisExecutionError && err.code === "ANALYSIS_QUEUE_FULL"
            );

            // Cancel a queued task cleanly
            const cancelCtrl = new AbortController();
            const r1 = await p1;
            const r2 = await p2;
            assert.equal(r1.id, 1);
            assert.equal(r2.id, 2);

            const pRun = boundedRunner.run({ id: 4, delayMs: 1500 }, { signal: cancelCtrl.signal });
            setTimeout(() => cancelCtrl.abort(), 30);
            await assert.rejects(
                () => pRun,
                (err) => err instanceof AnalysisExecutionError && err.code === "ANALYSIS_CANCELLED"
            );

            await assert.rejects(
                () => boundedRunner.run({ id: 5, delayMs: 2000 }, { timeoutMs: 50 }),
                (err) => err instanceof AnalysisExecutionError && err.code === "WORKER_TIMEOUT"
            );
        } finally {
            await boundedRunner.shutdown();
        }

        // 2. Crashing worker
        const crash = await createTempWorkerScript(`throw new Error("Simulated worker crash");`);
        tempDirs.push(crash.dir);
        const crashRunner = createAnalysisWorkerRunner({ workerPath: crash.filePath, timeoutMs: 5000 });
        try {
            await assert.rejects(
                () => crashRunner.run({}),
                (err) => err instanceof AnalysisExecutionError && err.code === "WORKER_CRASHED"
            );
        } finally {
            await crashRunner.shutdown();
        }

        // 3. Unexpected non-zero exit worker
        const exitWorker = await createTempWorkerScript(`process.exit(2);`);
        tempDirs.push(exitWorker.dir);
        const exitRunner = createAnalysisWorkerRunner({ workerPath: exitWorker.filePath, timeoutMs: 5000 });
        try {
            await assert.rejects(
                () => exitRunner.run({}),
                (err) => err instanceof AnalysisExecutionError && err.code === "WORKER_EXITED"
            );
        } finally {
            await exitRunner.shutdown();
        }
    });
});
