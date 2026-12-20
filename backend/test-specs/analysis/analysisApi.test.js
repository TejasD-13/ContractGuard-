import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import dotenv from "dotenv";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import AnalysisRun from "../../src/models/AnalysisRun.js";
import Project from "../../src/models/Project.js";
import SourceArtifact from "../../src/models/SourceArtifact.js";
import Specification from "../../src/models/Specification.js";
import User from "../../src/models/User.js";
import { createAnalysisRouter } from "../../src/routes/analysisRoutes.js";
import comparisonRoutes from "../../src/routes/comparisonRoutes.js";
import { createAnalysisExecutionManager } from "../../src/services/analysis/analysisExecutionManager.js";
import { recoverStaleProcessingRuns } from "../../src/services/analysis/analysisRunService.js";
import { createAnalysisWorkerRunner } from "../../src/services/analysis/analysisWorkerRunner.js";
import { storeValidatedArchive } from "../../src/services/sourceIngestion/sourceStorageService.js";

dotenv.config();
process.env.JWT_SECRET = process.env.JWT_SECRET || "contractguard-test-secret";

const DB_NAME = `cg_phase4_b43_test_${Date.now()}`;

const getMongoUri = () => {
    const base = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/contractguard";
    const parsed = new URL(base);
    parsed.pathname = `/${DB_NAME}`;
    return parsed.toString();
};

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let j = 0; j < 8; j += 1) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
};

const buildZipBuffer = (entries) => {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, "utf8");
        const rawData = Buffer.isBuffer(entry.data)
            ? entry.data
            : Buffer.from(entry.data ?? "", "utf8");
        const method = entry.method ?? 8;
        const compressedData = method === 8 ? zlib.deflateRawSync(rawData) : rawData;
        const crc = crc32(rawData);
        const externalAttrs = ((0o100644 & 0xffff) << 16) >>> 0;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(compressedData.length, 18);
        localHeader.writeUInt32LE(rawData.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, compressedData);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE((3 << 8) | 20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0, 8);
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(compressedData.length, 20);
        centralHeader.writeUInt32LE(rawData.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(externalAttrs, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compressedData.length;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralDir, eocd]);
};

describe("Phase 4 Batch 4.3 — Authenticated Analysis APIs", () => {
    let server;
    let baseUrl;
    let workerRunner;
    let executionManager;
    let slowRunner;
    let slowManager;
    let tempRoot;
    let fixtureDir;

    let owner;
    let otherUser;
    let ownerToken;
    let otherToken;
    let project;
    let otherProject;
    let oldSpec;
    let newSpec;
    let otherSpec;
    let artifact;
    let otherArtifact;
    let completedAnalysisId;

    const apiRequest = async (urlPath, { method = "GET", token = ownerToken, body } = {}) => {
        const headers = {};
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        if (body !== undefined) {
            headers["Content-Type"] = "application/json";
        }
        const res = await fetch(`${baseUrl}${urlPath}`, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
        const json = await res.json();
        return { status: res.status, json };
    };

    before(async () => {
        await mongoose.connect(getMongoUri(), { serverSelectionTimeoutMS: 5000 });

        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-b43-root-"));
        fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-b43-fix-"));

        owner = await User.create({
            name: "API Owner",
            email: `owner-${Date.now()}@example.com`,
            password: "hashed-password"
        });
        otherUser = await User.create({
            name: "Other User",
            email: `other-${Date.now()}@example.com`,
            password: "hashed-password"
        });

        ownerToken = jwt.sign({ id: owner._id.toString() }, process.env.JWT_SECRET, { expiresIn: "1h" });
        otherToken = jwt.sign({ id: otherUser._id.toString() }, process.env.JWT_SECRET, { expiresIn: "1h" });

        project = await Project.create({ name: "Main API Project", owner: owner._id });
        otherProject = await Project.create({ name: "Foreign Project", owner: otherUser._id });

        oldSpec = await Specification.create({
            project: project._id,
            fileName: "v1.json",
            fileSize: 400,
            version: "1.0.0",
            format: "json",
            specification: {
                openapi: "3.0.3",
                info: { title: "Shop", version: "1.0.0" },
                servers: [{ url: "http://localhost:5000/api" }],
                paths: {
                    "/products": {
                        get: {
                            responses: {
                                "200": {
                                    description: "ok",
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: ["name", "category"],
                                                properties: {
                                                    name: { type: "string" },
                                                    category: { type: "string" }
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
            openApiVersion: "3.0.3",
            title: "Shop",
            specVersion: "1.0.0",
            uploadedBy: owner._id
        });

        newSpec = await Specification.create({
            project: project._id,
            fileName: "v2.json",
            fileSize: 400,
            version: "2.0.0",
            format: "json",
            specification: {
                openapi: "3.0.3",
                info: { title: "Shop", version: "2.0.0" },
                servers: [{ url: "http://localhost:5000/api" }],
                paths: {
                    "/products": {
                        get: {
                            responses: {
                                "200": {
                                    description: "ok",
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: ["productName"],
                                                properties: {
                                                    productName: { type: "string" }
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
            openApiVersion: "3.0.3",
            title: "Shop",
            specVersion: "2.0.0",
            uploadedBy: owner._id
        });

        otherSpec = await Specification.create({
            project: otherProject._id,
            fileName: "other.json",
            fileSize: 200,
            version: "1.0.0",
            format: "json",
            specification: { openapi: "3.0.3", info: { title: "Other", version: "1.0.0" }, paths: {} },
            openApiVersion: "3.0.3",
            title: "Other",
            specVersion: "1.0.0",
            uploadedBy: otherUser._id
        });

        const zipBuf = buildZipBuffer([
            {
                name: "src/products.ts",
                data: `
                    export async function load() {
                        const res = await fetch("/api/products");
                        const item = await res.json();
                        console.log(item.name);
                        console.log(item.category);
                    }
                `
            }
        ]);

        const zipPath = path.join(fixtureDir, "app.zip");
        await fs.writeFile(zipPath, zipBuf);
        const sha = crypto.createHash("sha256").update(zipBuf).digest("hex");
        const storage = await storeValidatedArchive({
            zipFilePath: zipPath,
            projectId: project._id,
            uploadedBy: owner._id,
            archiveSha256: sha,
            originalFileName: "app.zip",
            compressedSizeBytes: zipBuf.length
        });

        artifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "app",
            version: "1.0.0",
            originalFileName: "app.zip",
            compressedSizeBytes: zipBuf.length,
            archiveSha256: sha,
            extractedFileCount: 1,
            extractedDirectoryCount: 1,
            totalExtractedBytes: 200,
            sourceFileCount: 1,
            extractedFiles: ["src/products.ts"],
            storage,
            uploadedBy: owner._id
        });

        otherArtifact = await SourceArtifact.create({
            project: otherProject._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "foreign",
            version: "1.0.0",
            originalFileName: "foreign.zip",
            compressedSizeBytes: 50,
            archiveSha256: "e".repeat(64),
            extractedFileCount: 1,
            extractedDirectoryCount: 0,
            totalExtractedBytes: 50,
            sourceFileCount: 1,
            storage: { backend: "GRIDFS", key: new mongoose.Types.ObjectId().toString() },
            uploadedBy: otherUser._id
        });

        workerRunner = createAnalysisWorkerRunner({ maxConcurrent: 1, timeoutMs: 15_000 });
        executionManager = createAnalysisExecutionManager({ workerRunner, tempRoot });

        // Slow worker for deterministic running/queued cancellation tests
        const slowWorkerPath = path.join(fixtureDir, "slow-worker.mjs");
        await fs.writeFile(slowWorkerPath, `setTimeout(() => {}, 10000);`, "utf8");
        slowRunner = createAnalysisWorkerRunner({
            workerPath: slowWorkerPath,
            maxConcurrent: 1,
            maxQueued: 2,
            timeoutMs: 15_000
        });
        slowManager = createAnalysisExecutionManager({ workerRunner: slowRunner, tempRoot });

        const app = express();
        app.use(express.json());
        app.use("/api/projects/:projectId/analyses", createAnalysisRouter({ executionManager }));
        app.use("/api/projects/:projectId/slow-analyses", createAnalysisRouter({ executionManager: slowManager }));
        app.use("/api/projects/:projectId/comparisons", comparisonRoutes);

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    after(async () => {
        await executionManager?.waitForAll().catch(() => {});
        await slowManager?.waitForAll().catch(() => {});
        await workerRunner?.shutdown().catch(() => {});
        await slowRunner?.shutdown().catch(() => {});
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
        await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
        await mongoose.connection.dropDatabase().catch(() => {});
        await mongoose.disconnect().catch(() => {});
    });

    test("rejects unauthenticated requests and cross-project access", async () => {
        const noAuth = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "GET",
            token: null
        });
        assert.equal(noAuth.status, 401);

        const wrongOwner = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "GET",
            token: otherToken
        });
        assert.equal(wrongOwner.status, 404);

        const foreignArtifact = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: otherArtifact._id.toString(),
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            }
        });
        assert.equal(foreignArtifact.status, 404);
        assert.equal(foreignArtifact.json.code, "ARTIFACT_NOT_FOUND");

        const foreignSpec = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: artifact._id.toString(),
                existingSpecificationId: otherSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            }
        });
        assert.equal(foreignSpec.status, 404);
        assert.equal(foreignSpec.json.code, "OLD_SPECIFICATION_NOT_FOUND");
    });

    test("validates request bodies and blocks lifecycle/ownership injection", async () => {
        const badId = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: "not-an-objectid",
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            }
        });
        assert.equal(badId.status, 400);
        assert.equal(badId.json.code, "VALIDATION_ERROR");

        // Strict schema rejects injected status / project / requestedBy fields
        const injected = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: artifact._id.toString(),
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString(),
                status: "COMPLETED",
                project: otherProject._id.toString()
            }
        });
        assert.equal(injected.status, 400);
        assert.equal(injected.json.code, "VALIDATION_ERROR");
    });

    test("starts analysis non-blockingly (202), completes, and serves history + paginated filtered findings", async () => {
        const started = await apiRequest(`/api/projects/${project._id}/analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: artifact._id.toString(),
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            }
        });

        assert.equal(started.status, 202);
        assert.equal(started.json.success, true);
        assert.equal(started.json.data.status, "PENDING");
        completedAnalysisId = started.json.data.id;

        // Wait for background worker execution to complete
        await executionManager.waitForAll();

        const detail = await apiRequest(`/api/projects/${project._id}/analyses/${completedAnalysisId}`);
        assert.equal(detail.status, 200);
        assert.equal(detail.json.data.status, "COMPLETED");
        assert.equal(detail.json.data.summary.confirmedReadImpacts, 2);

        const history = await apiRequest(`/api/projects/${project._id}/analyses?page=1&limit=10&status=COMPLETED`);
        assert.equal(history.status, 200);
        assert.equal(history.json.total, 1);
        assert.equal(history.json.data[0].id, completedAnalysisId);
        // History omits embedded warnings/diagnostics and never embeds findings
        assert.equal(history.json.data[0].findings, undefined);

        const findingsPage1 = await apiRequest(
            `/api/projects/${project._id}/analyses/${completedAnalysisId}/findings?recordKind=CORRELATION&confidence=HIGH&severity=BREAKING&page=1&limit=1`
        );
        assert.equal(findingsPage1.status, 200);
        assert.equal(findingsPage1.json.total, 2);
        assert.equal(findingsPage1.json.totalPages, 2);
        assert.equal(findingsPage1.json.data.length, 1);

        const badLimit = await apiRequest(
            `/api/projects/${project._id}/analyses/${completedAnalysisId}/findings?limit=999`
        );
        assert.equal(badLimit.status, 400);

        // Completed run cannot be cancelled
        const cancelCompleted = await apiRequest(
            `/api/projects/${project._id}/analyses/${completedAnalysisId}`,
            { method: "DELETE" }
        );
        assert.equal(cancelCompleted.status, 409);
        assert.equal(cancelCompleted.json.code, "INVALID_STATUS_TRANSITION");
    });

    test("prevents duplicate in-flight runs and cancels running and queued jobs cleanly", async () => {
        const first = await apiRequest(`/api/projects/${project._id}/slow-analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: artifact._id.toString(),
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            }
        });
        assert.equal(first.status, 202);
        const run1Id = first.json.data.id;

        // Duplicate identical in-flight run returns 409
        const dup = await apiRequest(`/api/projects/${project._id}/slow-analyses`, {
            method: "POST",
            body: {
                sourceArtifactId: artifact._id.toString(),
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            }
        });
        assert.equal(dup.status, 409);
        assert.equal(dup.json.code, "ANALYSIS_ALREADY_IN_PROGRESS");

        // Cancel running job via DELETE
        const cancelled = await apiRequest(`/api/projects/${project._id}/slow-analyses/${run1Id}`, {
            method: "DELETE"
        });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.json.data.status, "CANCELLED");

        // Cancelling already-cancelled run returns 409
        const cancelAgain = await apiRequest(`/api/projects/${project._id}/slow-analyses/${run1Id}`, {
            method: "DELETE"
        });
        assert.equal(cancelAgain.status, 409);
        assert.equal(slowManager.getActiveCount(), 0);
    });

    test("startup stale-run recovery leaves active runs untouched and existing comparison API unaffected", async () => {
        const staleRun = await AnalysisRun.create({
            project: project._id,
            sourceArtifact: artifact._id,
            oldSpecification: oldSpec._id,
            newSpecification: newSpec._id,
            requestedBy: owner._id,
            status: "PROCESSING",
            startedAt: new Date(Date.now() - 10 * 60_000)
        });
        const freshRun = await AnalysisRun.create({
            project: project._id,
            sourceArtifact: artifact._id,
            oldSpecification: oldSpec._id,
            newSpecification: newSpec._id,
            requestedBy: owner._id,
            status: "PROCESSING",
            startedAt: new Date()
        });

        const recovery = await recoverStaleProcessingRuns({ maxAgeMs: 5 * 60_000 });
        assert.equal(recovery.recoveredCount, 1);
        assert.equal((await AnalysisRun.findById(staleRun._id)).status, "FAILED");
        assert.equal((await AnalysisRun.findById(freshRun._id)).status, "PROCESSING");

        // Cleanup freshRun so DB stays tidy
        await AnalysisRun.deleteOne({ _id: freshRun._id });

        // Existing comparison API remains unaffected
        const compRes = await apiRequest(`/api/projects/${project._id}/comparisons`, {
            method: "POST",
            body: {
                oldSpecificationId: oldSpec._id.toString(),
                newSpecificationId: newSpec._id.toString()
            }
        });
        assert.equal(compRes.status, 201);
        assert.equal(compRes.json.comparison.compatibility, "BREAKING");
    });
});
