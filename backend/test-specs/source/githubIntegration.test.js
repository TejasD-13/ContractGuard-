import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import dotenv from "dotenv";

import User from "../../src/models/User.js";
import Project from "../../src/models/Project.js";
import Specification from "../../src/models/Specification.js";
import SourceArtifact from "../../src/models/SourceArtifact.js";
import GitHubConnection from "../../src/models/GitHubConnection.js";
import AnalysisRun from "../../src/models/AnalysisRun.js";
import AnalysisFinding from "../../src/models/AnalysisFinding.js";
import githubRoutes from "../../src/routes/githubRoutes.js";
import sourceCodeRoutes from "../../src/routes/sourceCodeRoutes.js";
import {
    CredentialCryptoError,
    decryptSecret,
    encryptSecret,
    redactSecret,
    validateEncryptionKeyConfig
} from "../../src/utils/source/credentialCrypto.js";
import {
    GitHubIntegrationError,
    downloadRepositoryArchive,
    validateGitHubBranch,
    validateGitHubOwner,
    validateGitHubRepo
} from "../../src/services/sourceIngestion/githubService.js";
import { SOURCE_GRIDFS_BUCKET } from "../../src/services/sourceIngestion/sourceStorageService.js";
import { createAnalysisRun } from "../../src/services/analysis/analysisRunService.js";
import { executeAnalysisRun } from "../../src/services/analysis/analysisPipelineService.js";

dotenv.config();

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let j = 0; j < 8; j += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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
        const compressedData = zlib.deflateRawSync(rawData);
        const crc = crc32(rawData);
        const unixMode = entry.name.endsWith("/") ? 0o040755 : 0o100644;
        const externalAttrs = ((unixMode & 0xffff) << 16) >>> 0;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0, 6);
        localHeader.writeUInt16LE(8, 8);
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
        centralHeader.writeUInt16LE(0x0314, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0, 8);
        centralHeader.writeUInt16LE(8, 10);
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

const VALID_TOKEN = "github_pat_11ABCDEFG_mock_readonly_token_9876";
const REVOKED_TOKEN = "github_pat_11REVOKED_mock_expired_token_0000";

const OLD_SPEC = {
    openapi: "3.0.3",
    info: { title: "Products API", version: "1.0.0" },
    paths: {
        "/products": {
            get: {
                responses: {
                    200: {
                        description: "OK",
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["name", "price"],
                                    properties: {
                                        name: { type: "string" },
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
};

const NEW_SPEC = {
    openapi: "3.0.3",
    info: { title: "Products API", version: "2.0.0" },
    paths: {
        "/products": {
            get: {
                responses: {
                    200: {
                        description: "OK",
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
};

const startMockGitHubServer = async (zipProvider) => {
    const server = http.createServer((req, res) => {
        const auth = req.headers.authorization || "";
        const url = new URL(req.url, "http://127.0.0.1");

        if (url.pathname === "/user") {
            if (auth === `Bearer ${VALID_TOKEN}`) {
                res.writeHead(200, {
                    "Content-Type": "application/json",
                    "x-oauth-scopes": "repo:status"
                });
                res.end(JSON.stringify({ id: 42, login: "octo-tester" }));
                return;
            }
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: "Bad credentials" }));
            return;
        }

        if (url.pathname === "/user/repos") {
            if (auth !== `Bearer ${VALID_TOKEN}`) {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Bad credentials" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify([
                    {
                        id: 1001,
                        owner: { login: "acme" },
                        name: "private-web",
                        full_name: "acme/private-web",
                        default_branch: "main",
                        private: true,
                        description: "Private web client",
                        html_url: "https://github.com/acme/private-web",
                        updated_at: "2026-01-01T00:00:00Z"
                    }
                ])
            );
            return;
        }

        if (url.pathname === "/repos/acme/private-web/branches") {
            if (auth !== `Bearer ${VALID_TOKEN}`) {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Unauthorized" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify([
                    { name: "main", commit: { sha: "abcdef1234567890abcdef1234567890abcdef12" }, protected: true }
                ])
            );
            return;
        }

        if (url.pathname === "/repos/acme/private-web/branches/main") {
            if (auth !== `Bearer ${VALID_TOKEN}`) {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Unauthorized" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    name: "main",
                    commit: { sha: "abcdef1234567890abcdef1234567890abcdef12" }
                })
            );
            return;
        }

        if (url.pathname === "/repos/octocat/public-app/branches/main") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    name: "main",
                    commit: { sha: "1234567890abcdef1234567890abcdef12345678" }
                })
            );
            return;
        }

        if (url.pathname === "/repos/octocat/public-app/zipball/main") {
            const zip = zipProvider("public");
            res.writeHead(200, {
                "Content-Type": "application/zip",
                "Content-Length": String(zip.length)
            });
            res.end(zip);
            return;
        }

        if (url.pathname === "/repos/acme/private-web/zipball/main") {
            if (auth !== `Bearer ${VALID_TOKEN}`) {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Unauthorized" }));
                return;
            }
            const zip = zipProvider("private");
            res.writeHead(200, {
                "Content-Type": "application/zip",
                "Content-Length": String(zip.length)
            });
            res.end(zip);
            return;
        }

        if (url.pathname === "/repos/octocat/evil-zip/branches/main") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ name: "main", commit: { sha: "deadbeef".repeat(5) } }));
            return;
        }

        if (url.pathname === "/repos/octocat/evil-zip/zipball/main") {
            const zip = zipProvider("evil");
            res.writeHead(200, {
                "Content-Type": "application/zip",
                "Content-Length": String(zip.length)
            });
            res.end(zip);
            return;
        }

        if (url.pathname === "/repos/octocat/bad-redirect/zipball/main") {
            res.writeHead(302, { Location: "https://evil.example.com/archive.zip" });
            res.end();
            return;
        }

        if (url.pathname === "/repos/octocat/huge-zip/zipball/main") {
            res.writeHead(200, {
                "Content-Type": "application/zip",
                "Content-Length": String(30 * 1024 * 1024)
            });
            res.end("too-big");
            return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not Found" }));
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    return {
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`
    };
};

describe("Phase 4 Batch 4.6 — GitHub Repository Integration", () => {
    const originalEnvKey = process.env.GITHUB_TOKEN_ENCRYPTION_KEY;
    const originalApiBase = process.env.GITHUB_API_BASE_URL;
    const encryptionKeyHex = crypto.randomBytes(32).toString("hex");

    let mockServer;
    let apiServer;
    let apiBaseUrl;
    let testUser;
    let testProject;
    let authToken;
    let oldSpec;
    let newSpec;
    let tempRoot;

    const validSourceZip = buildZipBuffer([
        {
            name: "octocat-public-app-1234567/src/products.js",
            data: `export async function getProducts() {
  const response = await fetch("/api/products");
  const product = await response.json();
  return product.name;
}\n`
        }
    ]);

    const maliciousZip = buildZipBuffer([
        { name: "../escape.js", data: "console.log('pwned');" }
    ]);

    before(async () => {
        process.env.GITHUB_TOKEN_ENCRYPTION_KEY = encryptionKeyHex;
        mockServer = await startMockGitHubServer((kind) =>
            kind === "evil" ? maliciousZip : validSourceZip
        );
        process.env.GITHUB_API_BASE_URL = mockServer.baseUrl;

        await mongoose.connect(process.env.MONGO_URI);
        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cg-gh-test-"));

        const app = express();
        app.use(express.json());
        app.use("/api/projects/:projectId/source-code/github", githubRoutes);
        app.use("/api/projects/:projectId/source-code", sourceCodeRoutes);

        await new Promise((resolve) => {
            apiServer = app.listen(0, "127.0.0.1", resolve);
        });
        apiBaseUrl = `http://127.0.0.1:${apiServer.address().port}`;
    });

    beforeEach(async () => {
        const suffix = crypto.randomBytes(6).toString("hex");
        testUser = await User.create({
            name: "GH Tester",
            email: `gh-${suffix}@example.com`,
            password: "hashed-password-placeholder"
        });
        testProject = await Project.create({
            name: `GH Project ${suffix}`,
            description: "GitHub integration test project",
            owner: testUser._id
        });
        authToken = jwt.sign({ id: testUser._id }, process.env.JWT_SECRET, {
            expiresIn: "1h"
        });
        oldSpec = await Specification.create({
            project: testProject._id,
            version: "1.0.0",
            fileName: "old.json",
            fileSize: JSON.stringify(OLD_SPEC).length,
            format: "json",
            title: "Products API",
            openApiVersion: "3.0.3",
            specVersion: "1.0.0",
            specification: OLD_SPEC,
            uploadedBy: testUser._id
        });
        newSpec = await Specification.create({
            project: testProject._id,
            version: "2.0.0",
            fileName: "new.json",
            fileSize: JSON.stringify(NEW_SPEC).length,
            format: "json",
            title: "Products API",
            openApiVersion: "3.0.3",
            specVersion: "2.0.0",
            specification: NEW_SPEC,
            uploadedBy: testUser._id
        });
    });

    after(async () => {
        if (testProject) {
            await GitHubConnection.deleteMany({});
            await AnalysisFinding.deleteMany({});
            await AnalysisRun.deleteMany({});
            await SourceArtifact.deleteMany({});
            await Specification.deleteMany({});
            await Project.deleteMany({ name: /^GH Project / });
            await User.deleteMany({ email: /^gh-.*@example\.com$/ });
        }
        if (mongoose.connection.db) {
            await mongoose.connection.db.collection(`${SOURCE_GRIDFS_BUCKET}.files`).deleteMany({});
            await mongoose.connection.db.collection(`${SOURCE_GRIDFS_BUCKET}.chunks`).deleteMany({});
        }
        if (apiServer) {
            await new Promise((resolve) => apiServer.close(resolve));
        }
        if (mockServer?.server) {
            await new Promise((resolve) => mockServer.server.close(resolve));
        }
        if (tempRoot) {
            await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
        }
        await mongoose.disconnect();
        if (originalEnvKey === undefined) {
            delete process.env.GITHUB_TOKEN_ENCRYPTION_KEY;
        } else {
            process.env.GITHUB_TOKEN_ENCRYPTION_KEY = originalEnvKey;
        }
        if (originalApiBase === undefined) {
            delete process.env.GITHUB_API_BASE_URL;
        } else {
            process.env.GITHUB_API_BASE_URL = originalApiBase;
        }
    });

    test("encrypts, decrypts, validates keys, rejects tampering, and redacts secrets", () => {
        const status = validateEncryptionKeyConfig({ required: true });
        assert.equal(status.configured, true);

        const encrypted = encryptSecret(VALID_TOKEN);
        assert.notEqual(encrypted.ciphertext, VALID_TOKEN);
        assert.equal(decryptSecret(encrypted), VALID_TOKEN);
        assert.equal(redactSecret(VALID_TOKEN), "****9876");

        const tampered = { ...encrypted, authTag: Buffer.alloc(16, 0).toString("base64") };
        assert.throws(() => decryptSecret(tampered), CredentialCryptoError);

        const prev = process.env.GITHUB_TOKEN_ENCRYPTION_KEY;
        process.env.GITHUB_TOKEN_ENCRYPTION_KEY = "not-a-valid-key";
        assert.throws(() => validateEncryptionKeyConfig(), CredentialCryptoError);
        process.env.GITHUB_TOKEN_ENCRYPTION_KEY = prev;
    });

    test("validates owner, repository, and branch identifiers conservatively", () => {
        assert.equal(validateGitHubOwner("octocat"), "octocat");
        assert.equal(validateGitHubRepo("hello-world_1.0"), "hello-world_1.0");
        assert.equal(validateGitHubBranch("release/v1.2"), "release/v1.2");

        assert.throws(() => validateGitHubOwner("../bad"), GitHubIntegrationError);
        assert.throws(() => validateGitHubRepo(".."), GitHubIntegrationError);
        assert.throws(() => validateGitHubBranch("main..evil"), GitHubIntegrationError);
        assert.throws(() => validateGitHubBranch("/leading"), GitHubIntegrationError);
    });

    test("rejects disallowed redirect hosts and oversized downloads while streaming", async () => {
        const target = path.join(tempRoot, "redirect.zip");
        await assert.rejects(
            () =>
                downloadRepositoryArchive({
                    owner: "octocat",
                    repo: "bad-redirect",
                    branch: "main",
                    destinationPath: target,
                    apiBaseUrl: mockServer.baseUrl
                }),
            (err) => err instanceof GitHubIntegrationError && err.code === "GITHUB_DISALLOWED_HOST"
        );

        const hugeTarget = path.join(tempRoot, "huge.zip");
        await assert.rejects(
            () =>
                downloadRepositoryArchive({
                    owner: "octocat",
                    repo: "huge-zip",
                    branch: "main",
                    destinationPath: hugeTarget,
                    apiBaseUrl: mockServer.baseUrl
                }),
            (err) => err instanceof GitHubIntegrationError && err.code === "COMPRESSED_SIZE_LIMIT_EXCEEDED"
        );
    });

    test("imports a public repository archive and runs it through the existing Phase 4 analysis pipeline", async () => {
        const importRes = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/import`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${authToken}`
                },
                body: JSON.stringify({
                    owner: "octocat",
                    repo: "public-app",
                    branch: "main",
                    useConnection: false
                })
            }
        );

        assert.equal(importRes.status, 201);
        const body = await importRes.json();
        assert.equal(body.success, true);
        assert.equal(body.data.sourceType, "GITHUB");
        assert.equal(body.data.githubMetadata.owner, "octocat");
        assert.equal(body.data.githubMetadata.repo, "public-app");
        assert.equal(body.data.githubMetadata.branch, "main");
        assert.equal(body.data.githubMetadata.visibility, "PUBLIC");
        assert.equal(body.data.sourceFileCount, 1);

        const run = await createAnalysisRun({
            projectId: testProject._id,
            sourceArtifactId: body.data.id,
            oldSpecificationId: oldSpec._id,
            newSpecificationId: newSpec._id,
            requestedBy: testUser._id
        });

        const completed = await executeAnalysisRun({
            runId: run._id,
            projectId: testProject._id
        });
        assert.equal(completed.status, "COMPLETED");
        assert.ok(completed.summary.totalChanges >= 1);
    });

    test("connects encrypted private credential, never leaks token, lists repos/branches, imports, rejects revoked token", async () => {
        const badConnect = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/connect`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${authToken}`
                },
                body: JSON.stringify({ token: REVOKED_TOKEN })
            }
        );
        assert.equal(badConnect.status, 401);

        const connectRes = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/connect`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${authToken}`
                },
                body: JSON.stringify({ token: VALID_TOKEN })
            }
        );
        assert.equal(connectRes.status, 200);
        const connectText = await connectRes.text();
        assert.ok(!connectText.includes(VALID_TOKEN));
        const connectJson = JSON.parse(connectText);
        assert.equal(connectJson.data.githubLogin, "octo-tester");
        assert.equal(connectJson.data.tokenFingerprint, "****9876");

        // Ensure MongoDB stores encryptedToken, not plaintext
        const storedDoc = await GitHubConnection.findOne({ project: testProject._id }).select("+encryptedToken");
        assert.ok(storedDoc.encryptedToken.ciphertext);
        assert.notEqual(storedDoc.encryptedToken.ciphertext, VALID_TOKEN);

        const reposRes = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/repositories`,
            { headers: { Authorization: `Bearer ${authToken}` } }
        );
        assert.equal(reposRes.status, 200);
        const reposJson = await reposRes.json();
        assert.equal(reposJson.data[0].fullName, "acme/private-web");
        assert.equal(reposJson.data[0].private, true);

        const branchesRes = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/repositories/acme/private-web/branches`,
            { headers: { Authorization: `Bearer ${authToken}` } }
        );
        assert.equal(branchesRes.status, 200);
        const branchesJson = await branchesRes.json();
        assert.equal(branchesJson.data[0].name, "main");

        const importRes = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/import`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${authToken}`
                },
                body: JSON.stringify({
                    owner: "acme",
                    repo: "private-web",
                    branch: "main",
                    useConnection: true
                })
            }
        );
        assert.equal(importRes.status, 201);
        const importJson = await importRes.json();
        assert.equal(importJson.data.sourceType, "GITHUB");
        assert.equal(importJson.data.githubMetadata.visibility, "PRIVATE");

        const disconnectRes = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/disconnect`,
            {
                method: "DELETE",
                headers: { Authorization: `Bearer ${authToken}` }
            }
        );
        assert.equal(disconnectRes.status, 200);
    });

    test("rejects malicious ZIP archives downloaded from GitHub and stores no artifact", async () => {
        const beforeCount = await SourceArtifact.countDocuments({ project: testProject._id });

        const res = await fetch(
            `${apiBaseUrl}/api/projects/${testProject._id}/source-code/github/import`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${authToken}`
                },
                body: JSON.stringify({
                    owner: "octocat",
                    repo: "evil-zip",
                    branch: "main",
                    useConnection: false
                })
            }
        );

        assert.equal(res.status, 400);
        const json = await res.json();
        assert.equal(json.success, false);
        const afterCount = await SourceArtifact.countDocuments({ project: testProject._id });
        assert.equal(afterCount, beforeCount);
    });
});
