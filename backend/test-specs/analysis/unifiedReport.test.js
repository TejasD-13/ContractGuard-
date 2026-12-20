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

import Consumer from "../../src/models/Consumer.js";
import Project from "../../src/models/Project.js";
import SourceArtifact from "../../src/models/SourceArtifact.js";
import Specification from "../../src/models/Specification.js";
import User from "../../src/models/User.js";
import { createAnalysisRouter } from "../../src/routes/analysisRoutes.js";
import { createAnalysisExecutionManager } from "../../src/services/analysis/analysisExecutionManager.js";
import { createAnalysisWorkerRunner } from "../../src/services/analysis/analysisWorkerRunner.js";
import { synthesizeUnifiedReport } from "../../src/services/analysis/unifiedReportService.js";
import { compareSpecifications } from "../../src/services/comparisonEngine.js";
import { storeValidatedArchive } from "../../src/services/sourceIngestion/sourceStorageService.js";

dotenv.config();
process.env.JWT_SECRET = process.env.JWT_SECRET || "contractguard-test-secret";

const DB_NAME = `cg_phase4_b44_test_${Date.now()}`;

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

describe("Phase 4 Batch 4.4 — Unified Impact Report & Migration Synthesis", () => {
    let server;
    let baseUrl;
    let workerRunner;
    let executionManager;
    let tempRoot;
    let fixtureDir;
    let owner;
    let token;
    let project;
    let oldSpec;
    let newSpec;
    let artifact;

    before(async () => {
        await mongoose.connect(getMongoUri(), { serverSelectionTimeoutMS: 5000 });

        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-b44-root-"));
        fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-p4-b44-fix-"));

        owner = await User.create({
            name: "Unified Tester",
            email: `unified-${Date.now()}@example.com`,
            password: "hashed-password"
        });
        token = jwt.sign({ id: owner._id.toString() }, process.env.JWT_SECRET, { expiresIn: "1h" });
        project = await Project.create({ name: "Unified Project", owner: owner._id });

        oldSpec = await Specification.create({
            project: project._id,
            fileName: "v1.json",
            fileSize: 500,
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
            title: "Catalog",
            specVersion: "1.0.0",
            uploadedBy: owner._id
        });

        newSpec = await Specification.create({
            project: project._id,
            fileName: "v2.json",
            fileSize: 500,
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
            title: "Catalog",
            specVersion: "2.0.0",
            uploadedBy: owner._id
        });

        await Consumer.create([
            {
                project: project._id,
                name: "Web Storefront",
                team: "Storefront",
                environment: "PRODUCTION",
                consumedEndpoints: [{ path: "/products", method: "GET" }],
                registeredBy: owner._id
            },
            {
                project: project._id,
                name: "Billing Worker",
                team: "Payments",
                environment: "PRODUCTION",
                consumedEndpoints: [{ path: "/invoices", method: "POST" }],
                registeredBy: owner._id
            }
        ]);

        const zipBuf = buildZipBuffer([
            {
                name: "src/store.ts",
                data: `
                    export async function load() {
                        const res = await fetch("/api/products");
                        const product = await res.json();
                        console.log(product.name);
                        console.log(product.category);
                    }
                `
            }
        ]);
        const zipPath = path.join(fixtureDir, "store.zip");
        await fs.writeFile(zipPath, zipBuf);
        const sha = crypto.createHash("sha256").update(zipBuf).digest("hex");
        const storage = await storeValidatedArchive({
            zipFilePath: zipPath,
            projectId: project._id,
            uploadedBy: owner._id,
            archiveSha256: sha,
            originalFileName: "store.zip",
            compressedSizeBytes: zipBuf.length
        });

        artifact = await SourceArtifact.create({
            project: project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label: "storefront",
            version: "1.0.0",
            originalFileName: "store.zip",
            compressedSizeBytes: zipBuf.length,
            archiveSha256: sha,
            extractedFileCount: 1,
            extractedDirectoryCount: 1,
            totalExtractedBytes: 200,
            sourceFileCount: 1,
            extractedFiles: ["src/store.ts"],
            storage,
            uploadedBy: owner._id
        });

        workerRunner = createAnalysisWorkerRunner({ maxConcurrent: 1, timeoutMs: 15_000 });
        executionManager = createAnalysisExecutionManager({ workerRunner, tempRoot });

        const app = express();
        app.use(express.json());
        app.use("/api/projects/:projectId/analyses", createAnalysisRouter({ executionManager }));

        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        await executionManager?.waitForAll().catch(() => {});
        await workerRunner?.shutdown().catch(() => {});
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
        await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
        await mongoose.connection.dropDatabase().catch(() => {});
        await mongoose.disconnect().catch(() => {});
    });

    test("synthesizes consumer impact, migration actions, changeIds, and preserves confidence without overstatement", () => {
        const comparison = compareSpecifications(oldSpec.specification, newSpec.specification);
        const nameChange = comparison.changes.find((c) => c.property === "name");
        const catChange = comparison.changes.find((c) => c.property === "category");

        const correlation = {
            correlations: [
                {
                    correlationId: "corr_1",
                    changeId: nameChange.changeId,
                    impactClassification: "AMBIGUOUS_CANDIDATE",
                    confidence: "LOW",
                    isAmbiguous: true,
                    filePath: "src/store.ts",
                    refLocation: { startLine: 5, startColumn: 20 }
                },
                {
                    correlationId: "corr_2",
                    changeId: catChange.changeId,
                    impactClassification: "CONFIRMED_BREAKING_READ",
                    confidence: "HIGH",
                    isAmbiguous: false,
                    filePath: "src/store.ts",
                    refLocation: { startLine: 6, startColumn: 20 }
                }
            ],
            explicitRootCandidates: [{ filePath: "src/util.ts" }],
            unresolvedReferences: [{ filePath: "src/orphan.ts" }],
            outOfScopeChanges: [],
            unmatchedChanges: [],
            summary: {
                totalCorrelations: 2,
                confirmedReadImpacts: 1,
                ambiguousCount: 1,
                writeOnlyCount: 0,
                endpointOnlyCount: 0,
                byClassification: {
                    AMBIGUOUS_CANDIDATE: 1,
                    CONFIRMED_BREAKING_READ: 1
                }
            }
        };

        const consumers = [
            {
                _id: "c1",
                name: "Web Storefront",
                team: "Storefront",
                environment: "PRODUCTION",
                consumedEndpoints: [{ path: "/products", method: "GET" }]
            },
            {
                _id: "c2",
                name: "Empty Consumer",
                team: "",
                environment: "DEVELOPMENT",
                consumedEndpoints: []
            }
        ];

        const { unifiedReport, summaryAdditions } = synthesizeUnifiedReport({
            comparison,
            correlation,
            consumers
        });

        assert.equal(summaryAdditions.totalChanges, 3);
        assert.equal(summaryAdditions.breakingChanges, 2);
        assert.equal(summaryAdditions.nonBreakingChanges, 1);
        assert.equal(summaryAdditions.totalConsumers, 2);
        assert.equal(summaryAdditions.impactedConsumers, 1);
        assert.equal(summaryAdditions.recommendedMigrationActions, 2);

        // Confidence preserved accurately (HIGH from corr_2, ambiguous flagged)
        assert.equal(unifiedReport.codeImpact.confirmedStructuralMatches, 1);
        assert.equal(unifiedReport.codeImpact.ambiguousMatches, 1);
        assert.equal(unifiedReport.codeImpact.explicitRootCandidates, 1);
        assert.equal(unifiedReport.codeImpact.unresolvedReferences, 1);

        // Migration suggestions linked to exact changeIds & include heuristic rename note
        const nameSuggestion = unifiedReport.migrationPlan.suggestions.find(
            (s) => s.changeId === nameChange.changeId
        );
        assert.ok(nameSuggestion);
        assert.equal(nameSuggestion.highestCodeConfidence, "LOW");
        assert.equal(nameSuggestion.ambiguousCodeCount, 1);
        assert.ok(nameSuggestion.actions[0].includes("heuristic rename candidate"));

        const catSuggestion = unifiedReport.migrationPlan.suggestions.find(
            (s) => s.changeId === catChange.changeId
        );
        assert.ok(catSuggestion);
        assert.equal(catSuggestion.confirmedCodeCount, 1);
        assert.equal(catSuggestion.highestCodeConfidence, "HIGH");
    });

    test("handles empty source-code impact and enforces bounded truncation limits", () => {
        const changes = [
            {
                changeId: "chg_1",
                type: "ENDPOINT_REMOVED",
                severity: "BREAKING",
                path: "/a",
                method: null,
                message: "Removed /a"
            },
            {
                changeId: "chg_2",
                type: "UNSUPPORTED_CUSTOM_CHANGE",
                severity: "POTENTIALLY_BREAKING",
                path: "/b",
                method: "GET",
                propertyPath: "x",
                message: "Unsupported change x"
            },
            {
                changeId: "chg_3",
                type: "ENDPOINT_REMOVED",
                severity: "BREAKING",
                path: "/c",
                method: null,
                message: "Removed /c"
            }
        ];

        const { unifiedReport, summaryAdditions, truncation } = synthesizeUnifiedReport({
            comparison: {
                totalChanges: 3,
                compatibility: "BREAKING",
                summary: { breaking: 2, nonBreaking: 0, potentiallyBreaking: 1 },
                changes
            },
            correlation: {
                correlations: [],
                summary: { totalCorrelations: 0, confirmedReadImpacts: 0, ambiguousCount: 0 }
            },
            consumers: [
                { _id: "c1", name: "App1", consumedEndpoints: [{ path: "/a", method: "GET" }] },
                { _id: "c2", name: "App2", consumedEndpoints: [{ path: "/c", method: "GET" }] }
            ],
            limits: {
                maxAffectedEndpoints: 2,
                maxConsumerImpacts: 1,
                maxMigrationSuggestions: 1
            }
        });

        assert.equal(summaryAdditions.affectedCodeReferences, 0);
        assert.equal(summaryAdditions.impactedConsumers, 2);
        assert.equal(unifiedReport.affectedEndpoints.length, 2);
        assert.equal(unifiedReport.consumerImpact.impacts.length, 1);
        assert.equal(unifiedReport.migrationPlan.suggestions.length, 1);
        assert.equal(unifiedReport.migrationPlan.unsupportedChanges.length, 1);
        assert.equal(truncation.affectedEndpointsTruncated, true);
        assert.equal(truncation.consumerImpactsTruncated, true);
        assert.equal(truncation.migrationSuggestionsTruncated, true);
    });

    test("persists unifiedReport in AnalysisRun, exposes it on detail API, omits it from history, and keeps findings paginated", async () => {
        const startRes = await fetch(`${baseUrl}/api/projects/${project._id}/analyses`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                sourceArtifactId: artifact._id.toString(),
                existingSpecificationId: oldSpec._id.toString(),
                proposedSpecificationId: newSpec._id.toString()
            })
        });
        assert.equal(startRes.status, 202);
        const startJson = await startRes.json();
        const runId = startJson.data.id;

        await executionManager.waitForAll();

        const detailRes = await fetch(`${baseUrl}/api/projects/${project._id}/analyses/${runId}`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        assert.equal(detailRes.status, 200);
        const detailJson = await detailRes.json();
        const run = detailJson.data;

        assert.equal(run.status, "COMPLETED");
        assert.equal(run.summary.totalChanges, 3);
        assert.equal(run.summary.breakingChanges, 2);
        assert.equal(run.summary.affectedEndpointsCount, 1);
        assert.equal(run.summary.totalAffectedFiles, 1);
        assert.equal(run.summary.affectedCodeReferences, 2);
        assert.equal(run.summary.totalConsumers, 2);
        assert.equal(run.summary.impactedConsumers, 1);
        assert.equal(run.summary.recommendedMigrationActions, 2);

        assert.ok(run.unifiedReport);
        assert.equal(run.unifiedReport.consumerImpact.impacts[0].consumerName, "Web Storefront");
        assert.equal(run.unifiedReport.migrationPlan.totalSuggestions, 2);
        assert.equal(run.unifiedReport.codeImpact.confirmedStructuralMatches, 2);

        // History endpoint omits unifiedReport so payload stays compact
        const listRes = await fetch(`${baseUrl}/api/projects/${project._id}/analyses`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        assert.equal(listRes.status, 200);
        const listJson = await listRes.json();
        assert.equal(listJson.data[0].unifiedReport, null);

        // Paginated findings endpoint continues to work
        const findingsRes = await fetch(
            `${baseUrl}/api/projects/${project._id}/analyses/${runId}/findings?page=1&limit=1`,
            { headers: { Authorization: `Bearer ${token}` } }
        );
        assert.equal(findingsRes.status, 200);
        const findingsJson = await findingsRes.json();
        assert.equal(findingsJson.total, 2);
        assert.equal(findingsJson.totalPages, 2);
        assert.equal(findingsJson.data.length, 1);
    });
});
