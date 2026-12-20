import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import dotenv from "dotenv";
import mongoose from "mongoose";

import AnalysisFinding from "../../src/models/AnalysisFinding.js";
import AnalysisRun from "../../src/models/AnalysisRun.js";
import Project from "../../src/models/Project.js";
import SourceArtifact from "../../src/models/SourceArtifact.js";
import Specification from "../../src/models/Specification.js";
import User from "../../src/models/User.js";
import {
    persistAnalysisFindings,
    queryAnalysisFindings
} from "../../src/services/analysis/analysisFindingPersistence.js";
import {
    executeAnalysisRun,
    startAndExecuteAnalysisRun
} from "../../src/services/analysis/analysisPipelineService.js";
import {
    AnalysisServiceError,
    createAnalysisRun
} from "../../src/services/analysis/analysisRunService.js";
import {
    AnalysisExecutionError,
    createAnalysisWorkerRunner
} from "../../src/services/analysis/analysisWorkerRunner.js";
import { storeValidatedArchive } from "../../src/services/sourceIngestion/sourceStorageService.js";

dotenv.config();

const DB_NAME = `cg_phase4_b42_test_${Date.now()}`;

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

describe("Phase 4 Batch 4.2 — End-to-End Analysis Pipeline", () => {
    let user;
    let project;
    let otherProject;
    let oldSpec;
    let newSpec;
    let otherSpec;
    let validArtifact;
    let missingGridFsArtifact;
    let badZipArtifact;
    let tempRoot;
    let fixtureDir;

    const createGridFsBlobFromBuffer = async (buffer, fileName) => {
        const zipPath = path.join(fixtureDir, fileName);
        await fs.writeFile(zipPath, buffer);
        const sha = crypto.createHash("sha256").update(buffer).digest("hex");
        const storage = await storeValidatedArchive({
            zipFilePath: zipPath,
            projectId: project._id,
            uploadedBy: user._id,
            archiveSha256: sha,
            originalFileName: fileName,
            compressedSizeBytes: buffer.length
        });
        return { storage, sha };
    };

    before(async () => {
        await mongoose.connect(getMongoUri(), { serverSelectionTimeoutMS: 5000 });

        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-b42-root-"));
        fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-b42-fix-"));

        user = await User.create({
            name: "Pipeline Tester",
            email: `p4b42-${Date.now()}@example.com`,
            password: "hashed-password-placeholder"
        });

        project = await Project.create({ name: "Pipeline Project", owner: user._id });
        otherProject = await Project.create({ name: "Foreign Project", owner: user._id });

        oldSpec = await Specification.create({
            project: project._id,
            fileName: "v1.json",
            fileSize: 800,
            version: "1.0.0",
            format: "json",
            specification: {
                openapi: "3.0.3",
                info: { title: "Catalog", version: "1.0.0" },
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
                                                required: ["name", "category", "price"],
                                                properties: {
                                                    name: { type: "string" },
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
            openApiVersion: "3.0.3",
            title: "Catalog",
            specVersion: "1.0.0",
            uploadedBy: user._id
        });

        newSpec = await Specification.create({
            project: project._id,
            fileName: "v2.json",
            fileSize: 800,
            version: "2.0.0",
            format: "json",
            specification: {
                openapi: "3.0.3",
                info: { title: "Catalog", version: "2.0.0" },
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
                                                required: ["productName", "price"],
                                                properties: {
                                                    productName: { type: "string" },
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
            openApiVersion: "3.0.3",
            title: "Catalog",
            specVersion: "2.0.0",
            uploadedBy: user._id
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
            uploadedBy: user._id
        });

        const validZip = buildZipBuffer([
            {
                name: "src/api/products.ts",
                data: `
                    export async function fetchProducts() {
                        const response = await fetch("/api/products");
                        const product = await response.json();
                        console.log(product.name);
                        console.log(product.category);
                        console.log(product.price);
                    }
                `
            },
            {
                name: "README.md",
                data: "# Ignored non-JS file"
            },
            {
                name: "node_modules/pkg/index.js",
                data: "export const ignored = true;"
            }
        ]);

        const { storage: validStorage, sha: validSha } = await createGridFsBlobFromBuffer(
            validZip,
            "valid-client.zip"
        );

        validArtifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "client-app",
            version: "1.0.0",
            originalFileName: "valid-client.zip",
            compressedSizeBytes: validZip.length,
            archiveSha256: validSha,
            extractedFileCount: 3,
            extractedDirectoryCount: 3,
            totalExtractedBytes: 500,
            sourceFileCount: 1,
            extractedFiles: ["src/api/products.ts", "README.md", "node_modules/pkg/index.js"],
            storage: validStorage,
            uploadedBy: user._id
        });

        missingGridFsArtifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "missing-blob",
            version: "1.0.0",
            originalFileName: "missing.zip",
            compressedSizeBytes: 100,
            archiveSha256: "c".repeat(64),
            extractedFileCount: 1,
            extractedDirectoryCount: 0,
            totalExtractedBytes: 100,
            sourceFileCount: 1,
            storage: { backend: "GRIDFS", key: new mongoose.Types.ObjectId().toString() },
            uploadedBy: user._id
        });

        const badBuf = Buffer.from("NOT_A_VALID_ZIP_ARCHIVE", "utf8");
        const { storage: badStorage, sha: badSha } = await createGridFsBlobFromBuffer(
            badBuf,
            "corrupt.zip"
        );

        badZipArtifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "corrupt-blob",
            version: "1.0.0",
            originalFileName: "corrupt.zip",
            compressedSizeBytes: badBuf.length,
            archiveSha256: badSha,
            extractedFileCount: 1,
            extractedDirectoryCount: 0,
            totalExtractedBytes: badBuf.length,
            sourceFileCount: 1,
            storage: badStorage,
            uploadedBy: user._id
        });
    });

    after(async () => {
        await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
        await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
        await mongoose.connection.dropDatabase().catch(() => {});
        await mongoose.disconnect().catch(() => {});
    });

    test("executes complete GridFS -> ZIP -> AST -> correlation -> persistence pipeline and cleans temp workspace", async () => {
        const runner = createAnalysisWorkerRunner({ maxConcurrent: 1, timeoutMs: 15_000 });
        try {
            const completed = await startAndExecuteAnalysisRun({
                projectId: project._id,
                sourceArtifactId: validArtifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id,
                workerRunner: runner,
                tempRoot
            });

            assert.equal(completed.status, "COMPLETED");
            assert.equal(completed.summary.compatibility, "BREAKING");
            assert.equal(completed.summary.totalFilesDiscovered, 1);
            assert.equal(completed.summary.totalFilesAnalyzed, 1);
            assert.equal(completed.summary.confirmedReadImpacts, 2);
            assert.equal(completed.summary.totalFindingsStored, 2);
            assert.deepEqual(completed.affectedFiles, ["src/api/products.ts"]);
            assert.equal(completed.metadata.sourceArchiveSha256, validArtifact.archiveSha256);

            // Temp workspace must be completely cleaned up
            const leftoverEntries = await fs.readdir(tempRoot);
            assert.deepEqual(leftoverEntries, []);

            // Verify persisted AnalysisFinding records & pagination readiness
            const page1 = await queryAnalysisFindings({
                projectId: project._id,
                runId: completed._id,
                recordKind: "CORRELATION",
                confidence: "HIGH",
                page: 1,
                limit: 1
            });
            assert.equal(page1.total, 2);
            assert.equal(page1.totalPages, 2);
            assert.equal(page1.findings.length, 1);

            const page2 = await queryAnalysisFindings({
                projectId: project._id,
                runId: completed._id,
                recordKind: "CORRELATION",
                confidence: "HIGH",
                page: 2,
                limit: 1
            });
            assert.equal(page2.findings.length, 1);
            assert.notEqual(page1.findings[0].propertyPath, page2.findings[0].propertyPath);
        } finally {
            await runner.shutdown();
        }
    });

    test("handles GridFS retrieval failure cleanly and leaves no temp leftovers", async () => {
        const run = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: missingGridFsArtifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id
        });

        await assert.rejects(
            () => executeAnalysisRun({ runId: run._id, projectId: project._id, tempRoot }),
            (err) => err?.code === "ARCHIVE_RETRIEVAL_FAILED"
        );

        const failedRun = await AnalysisRun.findById(run._id);
        assert.equal(failedRun.status, "FAILED");
        assert.equal(failedRun.failure.code, "ARCHIVE_RETRIEVAL_FAILED");
        assert.deepEqual(await fs.readdir(tempRoot), []);
    });

    test("handles ZIP extraction failure cleanly and marks run FAILED", async () => {
        const run = await createAnalysisRun({
            projectId: project._id,
            sourceArtifactId: badZipArtifact._id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: user._id
        });

        await assert.rejects(
            () => executeAnalysisRun({ runId: run._id, projectId: project._id, tempRoot }),
            (err) => err?.code === "INVALID_ZIP_SIGNATURE"
        );

        const failedRun = await AnalysisRun.findById(run._id);
        assert.equal(failedRun.status, "FAILED");
        assert.equal(failedRun.failure.code, "INVALID_ZIP_SIGNATURE");
        assert.deepEqual(await fs.readdir(tempRoot), []);
    });

    test("rejects specification/project ownership mismatch and deleted artifacts", async () => {
        await assert.rejects(
            () => createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: validArtifact._id,
                oldSpecificationId: otherSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            }),
            (err) => err instanceof AnalysisServiceError && err.code === "OLD_SPECIFICATION_NOT_FOUND"
        );

        const deletedArtifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "DELETED",
            isActive: false,
            label: "deleted-art",
            version: "1.0.0",
            originalFileName: "del.zip",
            compressedSizeBytes: 10,
            archiveSha256: "d".repeat(64),
            extractedFileCount: 1,
            extractedDirectoryCount: 0,
            totalExtractedBytes: 10,
            sourceFileCount: 1,
            storage: { backend: "GRIDFS", key: new mongoose.Types.ObjectId().toString() },
            uploadedBy: user._id
        });

        await assert.rejects(
            () => createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: deletedArtifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            }),
            (err) => err instanceof AnalysisServiceError && err.code === "ARTIFACT_NOT_FOUND"
        );
    });

    test("cleans up temp workspace when worker crashes or times out", async () => {
        const crashDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-crash-"));
        const crashWorkerPath = path.join(crashDir, "crash.mjs");
        await fs.writeFile(crashWorkerPath, `throw new Error("Boom worker");`, "utf8");

        const slowWorkerPath = path.join(crashDir, "slow.mjs");
        await fs.writeFile(slowWorkerPath, `setTimeout(() => {}, 5000);`, "utf8");

        const crashRunner = createAnalysisWorkerRunner({ workerPath: crashWorkerPath, timeoutMs: 5000 });
        const slowRunner = createAnalysisWorkerRunner({ workerPath: slowWorkerPath, timeoutMs: 5000 });

        try {
            const crashRun = await createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: validArtifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            });

            await assert.rejects(
                () => executeAnalysisRun({
                    runId: crashRun._id,
                    projectId: project._id,
                    workerRunner: crashRunner,
                    tempRoot
                }),
                (err) => err instanceof AnalysisExecutionError && err.code === "WORKER_CRASHED"
            );

            const crashedDoc = await AnalysisRun.findById(crashRun._id);
            assert.equal(crashedDoc.status, "FAILED");
            assert.equal(crashedDoc.failure.code, "WORKER_CRASHED");
            assert.deepEqual(await fs.readdir(tempRoot), []);

            const timeoutRun = await createAnalysisRun({
                projectId: project._id,
                sourceArtifactId: validArtifact._id,
                oldSpecificationId: oldSpec._id,
                newSpecificationId: newSpec._id,
                requestedBy: user._id
            });

            await assert.rejects(
                () => executeAnalysisRun({
                    runId: timeoutRun._id,
                    projectId: project._id,
                    workerRunner: slowRunner,
                    timeoutMs: 60,
                    tempRoot
                }),
                (err) => err instanceof AnalysisExecutionError && err.code === "WORKER_TIMEOUT"
            );

            const timedOutDoc = await AnalysisRun.findById(timeoutRun._id);
            assert.equal(timedOutDoc.status, "FAILED");
            assert.equal(timedOutDoc.failure.code, "WORKER_TIMEOUT");
            assert.equal(timedOutDoc.failure.recoverable, true);
            assert.deepEqual(await fs.readdir(tempRoot), []);
        } finally {
            await crashRunner.shutdown();
            await slowRunner.shutdown();
            await fs.rm(crashDir, { recursive: true, force: true }).catch(() => {});
        }
    });

    test("prevents duplicate findings on retried persistence and rolls back partial batch failures", async () => {
        const fakeRunId = new mongoose.Types.ObjectId();
        const correlation = {
            correlations: [
                { correlationId: "corr_1", severity: "BREAKING", confidence: "HIGH", filePath: "a.ts" },
                { correlationId: "corr_2", severity: "BREAKING", confidence: "MEDIUM", filePath: "b.ts" }
            ],
            explicitRootCandidates: [],
            unresolvedReferences: [],
            outOfScopeChanges: [],
            unmatchedChanges: []
        };

        const first = await persistAnalysisFindings({
            runId: fakeRunId,
            projectId: project._id,
            correlation,
            batchSize: 1
        });
        assert.equal(first.totalStored, 2);
        assert.equal(first.batchCount, 2);

        // Retrying persistence for the same run replaces rather than duplicating
        const retry = await persistAnalysisFindings({
            runId: fakeRunId,
            projectId: project._id,
            correlation,
            batchSize: 1
        });
        assert.equal(retry.totalStored, 2);
        assert.equal(await AnalysisFinding.countDocuments({ analysisRun: fakeRunId }), 2);

        // Simulate a failure on the 2nd batch and verify partial 1st batch is rolled back
        const originalInsertMany = AnalysisFinding.insertMany.bind(AnalysisFinding);
        let callCount = 0;
        AnalysisFinding.insertMany = async (batch, opts) => {
            callCount += 1;
            if (callCount === 2) {
                throw new Error("Simulated MongoDB write failure on batch 2");
            }
            return originalInsertMany(batch, opts);
        };

        try {
            await assert.rejects(
                () => persistAnalysisFindings({
                    runId: fakeRunId,
                    projectId: project._id,
                    correlation,
                    batchSize: 1
                }),
                /Simulated MongoDB write failure/
            );
            assert.equal(await AnalysisFinding.countDocuments({ analysisRun: fakeRunId }), 0);
        } finally {
            AnalysisFinding.insertMany = originalInsertMany;
        }
    });
});
