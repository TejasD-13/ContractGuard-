import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import multer from "multer";
import dotenv from "dotenv";

import User from "../../src/models/User.js";
import Project from "../../src/models/Project.js";
import SourceArtifact from "../../src/models/SourceArtifact.js";
import sourceCodeRoutes from "../../src/routes/sourceCodeRoutes.js";
import { SourceUploadError } from "../../src/middleware/sourceUploadMiddleware.js";
import { ZipValidationError } from "../../src/services/sourceIngestion/zipValidator.js";
import { ZipExtractionError } from "../../src/services/sourceIngestion/zipExtractor.js";
import {
    SOURCE_GRIDFS_BUCKET,
    SourceStorageError,
    openStoredArchiveStream,
    storeValidatedArchive,
    summarizeSourceFiles
} from "../../src/services/sourceIngestion/sourceStorageService.js";
import { SOURCE_INGESTION_LIMITS } from "../../src/config/sourceIngestionConfig.js";
import { TempStorageError } from "../../src/utils/source/tempStorage.js";

dotenv.config();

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
        const unixMode = entry.unixMode ?? (entry.name.endsWith("/") ? 0o040755 : 0o100644);
        const externalAttrs = ((unixMode & 0xffff) << 16) >>> 0;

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
        centralHeader.writeUInt16LE(0x0314, 4);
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

    const centralDirSize = centralParts.reduce((sum, p) => sum + p.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, ...centralParts, eocd]);
};

const createTestApp = () => {
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use("/api/projects/:projectId/source-code", sourceCodeRoutes);

    app.use((error, req, res, next) => {
        if (error instanceof multer.MulterError) {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        if (
            error instanceof SourceUploadError ||
            error instanceof ZipValidationError ||
            error instanceof ZipExtractionError ||
            error instanceof SourceStorageError
        ) {
            return res.status(error.statusCode || 400).json({
                success: false,
                code: error.code,
                message: error.message
            });
        }

        if (error instanceof TempStorageError) {
            return res.status(500).json({
                success: false,
                code: "SOURCE_STORAGE_ERROR",
                message: "Temporary source storage operation failed"
            });
        }

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    });

    return app;
};

const readStreamToBuffer = async (stream) => {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
};

describe("Source code ingestion API (Phase 2 — Batch 2.4)", () => {
    let originalTempRootEnv;
    let originalJwtSecret;
    let testTempRoot;
    let testDbName;
    let server;
    let baseUrl;
    let ownerUser;
    let otherUser;
    let ownerToken;
    let otherToken;
    let ownerProject;

    before(async () => {
        originalTempRootEnv = process.env.SOURCE_TEMP_ROOT;
        originalJwtSecret = process.env.JWT_SECRET;

        if (!process.env.JWT_SECRET) {
            process.env.JWT_SECRET = "test-jwt-secret-for-source-ingestion";
        }

        testTempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cg-ingest-api-"));
        process.env.SOURCE_TEMP_ROOT = testTempRoot;

        testDbName = `contractguard_source_test_${crypto.randomBytes(6).toString("hex")}`;
        const baseUri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/contractguard";
        await mongoose.connect(baseUri, { dbName: testDbName });
        await SourceArtifact.init();

        ownerUser = await User.create({
            name: "Owner User",
            email: "owner@example.com",
            password: "password123"
        });
        otherUser = await User.create({
            name: "Other User",
            email: "other@example.com",
            password: "password123"
        });

        ownerToken = jwt.sign({ id: ownerUser._id }, process.env.JWT_SECRET, { expiresIn: "1h" });
        otherToken = jwt.sign({ id: otherUser._id }, process.env.JWT_SECRET, { expiresIn: "1h" });

        ownerProject = await Project.create({
            name: "Ingestion Test Project",
            description: "Project for Batch 2.4 integration tests",
            owner: ownerUser._id
        });

        const app = createTestApp();
        server = await new Promise((resolve) => {
            const s = app.listen(0, "127.0.0.1", () => resolve(s));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(async () => {
        await SourceArtifact.deleteMany({});
        const filesCol = mongoose.connection.db.collection(`${SOURCE_GRIDFS_BUCKET}.files`);
        const chunksCol = mongoose.connection.db.collection(`${SOURCE_GRIDFS_BUCKET}.chunks`);
        await filesCol.deleteMany({});
        await chunksCol.deleteMany({});
    });

    after(async () => {
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }

        if (mongoose.connection.readyState === 1) {
            await mongoose.connection.db.dropDatabase();
            await mongoose.disconnect();
        }

        if (testTempRoot) {
            await fs.rm(testTempRoot, { recursive: true, force: true });
        }

        if (originalTempRootEnv === undefined) {
            delete process.env.SOURCE_TEMP_ROOT;
        } else {
            process.env.SOURCE_TEMP_ROOT = originalTempRootEnv;
        }

        if (originalJwtSecret === undefined) {
            delete process.env.JWT_SECRET;
        } else {
            process.env.JWT_SECRET = originalJwtSecret;
        }
    });

    const assertNoTempLeftovers = async () => {
        const entries = await fs.readdir(testTempRoot);
        assert.deepEqual(entries, []);
    };

    const countGridFsFiles = async () => {
        return mongoose.connection.db
            .collection(`${SOURCE_GRIDFS_BUCKET}.files`)
            .countDocuments();
    };

    const postSourceZip = async (projectId, { token, buffer, fileName = "app.zip", mimeType = "application/zip", fields = {} } = {}) => {
        const formData = new FormData();
        for (const [key, value] of Object.entries(fields)) {
            formData.append(key, value);
        }
        if (buffer !== undefined) {
            formData.append(
                "file",
                new Blob([buffer], { type: mimeType }),
                fileName
            );
        }

        const headers = {};
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }

        const response = await fetch(`${baseUrl}/api/projects/${projectId}/source-code`, {
            method: "POST",
            headers,
            body: formData
        });

        const body = await response.json();
        return { status: response.status, body };
    };

    test("summarizeSourceFiles counts analyzable JS/TS extensions and ignores build/vendor dirs", () => {
        const summary = summarizeSourceFiles([
            "src/index.js",
            "src/App.jsx",
            "src/api/client.ts",
            "src/components/Table.tsx",
            "scripts/check.mjs",
            "config/legacy.cjs",
            "node_modules/pkg/index.js",
            "dist/bundle.js",
            "build/output.js",
            ".git/hooks/pre.js",
            "coverage/lcov.js",
            "README.md"
        ]);

        assert.equal(summary.sourceFileCount, 6);
        assert.deepEqual(summary.languageSummary, {
            js: 1,
            jsx: 1,
            ts: 1,
            tsx: 1,
            mjs: 1,
            cjs: 1
        });
    });

    test("rejects unauthenticated requests with 401 before touching disk", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/index.js", data: "export {};" }]);
        const res = await postSourceZip(ownerProject._id, { buffer: zipBuf });

        assert.equal(res.status, 401);
        assert.equal(res.body.success, false);
        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("enforces project ID validation and ownership checks", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/index.js", data: "export {};" }]);

        const badIdRes = await postSourceZip("not-an-object-id", {
            token: ownerToken,
            buffer: zipBuf
        });
        assert.equal(badIdRes.status, 400);

        const foreignRes = await postSourceZip(ownerProject._id, {
            token: otherToken,
            buffer: zipBuf
        });
        assert.equal(foreignRes.status, 404);

        const missingRes = await postSourceZip(new mongoose.Types.ObjectId(), {
            token: ownerToken,
            buffer: zipBuf
        });
        assert.equal(missingRes.status, 404);

        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("rejects missing file and invalid metadata while cleaning up temp directory", async () => {
        const missingFileRes = await postSourceZip(ownerProject._id, {
            token: ownerToken
        });
        assert.equal(missingFileRes.status, 400);
        assert.equal(missingFileRes.body.code, "MISSING_FILE");

        const zipBuf = buildZipBuffer([{ name: "src/index.js", data: "export {};" }]);
        const invalidMetaRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "x".repeat(101) }
        });
        assert.equal(invalidMetaRes.status, 400);
        assert.equal(invalidMetaRes.body.code, "VALIDATION_ERROR");

        assert.equal(await SourceArtifact.countDocuments(), 0);
        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("rejects disallowed extension/MIME and returns 413 for oversized ZIP", async () => {
        const badExtRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: Buffer.from("text"),
            fileName: "source.txt",
            mimeType: "application/zip"
        });
        assert.equal(badExtRes.status, 400);
        assert.equal(badExtRes.body.code, "INVALID_FILE_EXTENSION");

        const badMimeRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: Buffer.from("text"),
            fileName: "source.zip",
            mimeType: "text/plain"
        });
        assert.equal(badMimeRes.status, 400);
        assert.equal(badMimeRes.body.code, "INVALID_FILE_MIME_TYPE");

        const oversized = Buffer.alloc(SOURCE_INGESTION_LIMITS.MAX_COMPRESSED_ZIP_BYTES + 1024, 0x41);
        const oversizedRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: oversized,
            fileName: "too-big.zip"
        });
        assert.equal(oversizedRes.status, 413);
        assert.equal(oversizedRes.body.code, "COMPRESSED_SIZE_LIMIT_EXCEEDED");

        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("rejects disguised non-ZIP, empty ZIP, traversal ZIP, symlink ZIP, and zip-bomb ZIP", async () => {
        const disguisedRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: Buffer.from("definitely not a zip archive at all!"),
            fileName: "fake.zip"
        });
        assert.equal(disguisedRes.status, 400);
        assert.equal(disguisedRes.body.code, "INVALID_ZIP_SIGNATURE");

        const emptyZipRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: buildZipBuffer([]),
            fileName: "empty.zip"
        });
        assert.equal(emptyZipRes.status, 400);
        assert.equal(emptyZipRes.body.code, "EMPTY_ARCHIVE_NOT_ALLOWED");

        const traversalRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: buildZipBuffer([
                { name: "src/ok.js", data: "export const a = 1;" },
                { name: "../evil.js", data: "evil" }
            ]),
            fileName: "traversal.zip"
        });
        assert.equal(traversalRes.status, 400);

        const symlinkRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: buildZipBuffer([
                { name: "src/link.js", data: "/etc/passwd", unixMode: 0o120777 }
            ]),
            fileName: "symlink.zip"
        });
        assert.equal(symlinkRes.status, 400);
        assert.equal(symlinkRes.body.code, "SYMLINK_REJECTED");

        const bombRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: buildZipBuffer([
                { name: "bomb.txt", data: Buffer.alloc(100 * 1024, 0x41) }
            ]),
            fileName: "bomb.zip"
        });
        assert.equal(bombRes.status, 413);
        assert.equal(bombRes.body.code, "COMPRESSION_RATIO_LIMIT_EXCEEDED");

        assert.equal(await SourceArtifact.countDocuments(), 0);
        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("ingests a valid ZIP into GridFS, persists metadata, hides internal paths, and cleans temp dir", async () => {
        const zipBuf = buildZipBuffer([
            { name: "src/", data: "", method: 0 },
            { name: "src/api/client.ts", data: "export const fetchUsers = () => fetch('/users');\n" },
            { name: "src/components/Users.tsx", data: "export function Users() { return null; }\n" },
            { name: "src/util.js", data: "export const helper = () => 1;\n" },
            { name: "node_modules/lib/index.js", data: "module.exports = {};\n" },
            { name: "README.md", data: "# Demo\n" }
        ]);
        const expectedSha = crypto.createHash("sha256").update(zipBuf).digest("hex");

        const res = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fileName: "frontend-client.zip",
            fields: {
                label: "frontend-client",
                version: "v1"
            }
        });

        assert.equal(res.status, 201);
        assert.equal(res.body.success, true);

        const data = res.body.data;
        assert.equal(data.sourceType, "ZIP_UPLOAD");
        assert.equal(data.status, "READY");
        assert.equal(data.label, "frontend-client");
        assert.equal(data.version, "v1");
        assert.equal(data.originalFileName, "frontend-client.zip");
        assert.equal(data.compressedSizeBytes, zipBuf.length);
        assert.equal(data.archiveSha256, expectedSha);
        assert.equal(data.extractedFileCount, 5);
        assert.equal(data.extractedDirectoryCount, 5);
        assert.equal(data.sourceFileCount, 3);
        assert.deepEqual(data.languageSummary, {
            js: 1,
            jsx: 0,
            ts: 1,
            tsx: 1,
            mjs: 0,
            cjs: 0
        });
        assert.deepEqual(data.extractedFiles, [
            "src/api/client.ts",
            "src/components/Users.tsx",
            "src/util.js",
            "node_modules/lib/index.js",
            "README.md"
        ]);

        // Ensure no internal storage references or absolute temp paths are exposed
        assert.equal("storage" in data, false);
        assert.equal(JSON.stringify(res.body).includes(testTempRoot), false);
        for (const relPath of data.extractedFiles) {
            assert.equal(path.isAbsolute(relPath), false);
        }

        // Verify GridFS actually persisted the exact archive bytes
        assert.equal(await countGridFsFiles(), 1);
        const storedDoc = await SourceArtifact.findById(data.id).select("+storage");
        assert.equal(storedDoc.storage.backend, "GRIDFS");
        const roundTripped = await readStreamToBuffer(openStoredArchiveStream(storedDoc.storage));
        assert.deepEqual(roundTripped, zipBuf);

        await assertNoTempLeftovers();
    });

    test("enforces unique { project, label, version } when version is provided and rolls back GridFS", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/index.js", data: "export const a = 1;" }]);

        const first = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "web-app", version: "v1" }
        });
        assert.equal(first.status, 201);

        const dup = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "web-app", version: "v1" }
        });
        assert.equal(dup.status, 409);
        assert.equal(dup.body.code, "DUPLICATE_SOURCE_VERSION");
        assert.equal(await countGridFsFiles(), 1);

        // Multiple unversioned active uploads with the same label are allowed
        const unversioned1 = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "web-app" }
        });
        const unversioned2 = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "web-app" }
        });
        assert.equal(unversioned1.status, 201);
        assert.equal(unversioned2.status, 201);
        assert.equal(await countGridFsFiles(), 3);

        await assertNoTempLeftovers();
    });

    test("rolls back GridFS blob if SourceArtifact creation fails unexpectedly", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/index.js", data: "export const a = 1;" }]);
        const consoleMock = mock.method(console, "error", () => {});
        const createMock = mock.method(SourceArtifact, "create", async () => {
            throw new Error("simulated DB outage");
        });

        try {
            const res = await postSourceZip(ownerProject._id, {
                token: ownerToken,
                buffer: zipBuf,
                fields: { label: "rollback-test", version: "v1" }
            });
            assert.equal(res.status, 500);
            assert.equal(res.body.code, "SOURCE_INGESTION_FAILED");
        } finally {
            createMock.mock.restore();
            consoleMock.mock.restore();
        }

        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("supports GET list, GET detail, and DELETE soft-delete with GridFS cleanup and version reuse", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/main.ts", data: "export const main = true;" }]);
        const created = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "api-client", version: "v2" }
        });
        const artifactId = created.body.data.id;

        const listRes = await fetch(`${baseUrl}/api/projects/${ownerProject._id}/source-code`, {
            headers: { Authorization: `Bearer ${ownerToken}` }
        });
        const listBody = await listRes.json();
        assert.equal(listRes.status, 200);
        assert.equal(listBody.count, 1);
        assert.equal("extractedFiles" in listBody.data[0], false);
        assert.equal("storage" in listBody.data[0], false);

        const detailRes = await fetch(
            `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
            { headers: { Authorization: `Bearer ${ownerToken}` } }
        );
        const detailBody = await detailRes.json();
        assert.equal(detailRes.status, 200);
        assert.deepEqual(detailBody.data.extractedFiles, ["src/main.ts"]);
        assert.equal("storage" in detailBody.data, false);

        const badIdRes = await fetch(
            `${baseUrl}/api/projects/${ownerProject._id}/source-code/invalid-id`,
            { headers: { Authorization: `Bearer ${ownerToken}` } }
        );
        assert.equal(badIdRes.status, 400);

        const delRes = await fetch(
            `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
            {
                method: "DELETE",
                headers: { Authorization: `Bearer ${ownerToken}` }
            }
        );
        assert.equal(delRes.status, 200);
        assert.equal(await countGridFsFiles(), 0);

        const afterDelDetail = await fetch(
            `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
            { headers: { Authorization: `Bearer ${ownerToken}` } }
        );
        assert.equal(afterDelDetail.status, 404);

        // Version label can be reused after soft-delete
        const recreated = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "api-client", version: "v2" }
        });
        assert.equal(recreated.status, 201);
        assert.equal(await countGridFsFiles(), 1);

        await assertNoTempLeftovers();
    });

    test("preserves recoverable artifact state when GridFS deletion fails and allows retry", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/recover.js", data: "export const ok = true;" }]);
        const created = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "recoverable", version: "v1" }
        });
        assert.equal(created.status, 201);
        const artifactId = created.body.data.id;

        const gridFsDeleteError = new Error("simulated GridFS delete failure");
        const consoleMock = mock.method(console, "error", () => {});
        const deleteMock = mock.method(mongoose.mongo.GridFSBucket.prototype, "delete", async () => {
            throw gridFsDeleteError;
        });

        try {
            const failedDel = await fetch(
                `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
                {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${ownerToken}` }
                }
            );
            const failedBody = await failedDel.json();
            assert.equal(failedDel.status, 500);
            assert.equal(failedBody.success, false);
            assert.equal(failedBody.code, "ARCHIVE_DELETE_FAILED");
        } finally {
            deleteMock.mock.restore();
            consoleMock.mock.restore();
        }

        // Artifact remains active, READY, visible, and GridFS blob is untouched
        const dbDoc = await SourceArtifact.findById(artifactId);
        assert.equal(dbDoc.isActive, true);
        assert.equal(dbDoc.status, "READY");
        assert.equal(await countGridFsFiles(), 1);

        const stillVisible = await fetch(
            `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
            { headers: { Authorization: `Bearer ${ownerToken}` } }
        );
        assert.equal(stillVisible.status, 200);

        // Retry succeeds cleanly and removes both GridFS blob and active status
        const retryDel = await fetch(
            `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
            {
                method: "DELETE",
                headers: { Authorization: `Bearer ${ownerToken}` }
            }
        );
        assert.equal(retryDel.status, 200);
        assert.equal(await countGridFsFiles(), 0);

        const deletedDoc = await SourceArtifact.findById(artifactId);
        assert.equal(deletedDoc.isActive, false);
        assert.equal(deletedDoc.status, "DELETED");

        await assertNoTempLeftovers();
    });

    test("handles concurrent DELETE requests safely without racing on GridFS", async () => {
        const zipBuf = buildZipBuffer([{ name: "src/concurrent.js", data: "export const c = 1;" }]);
        const created = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: zipBuf,
            fields: { label: "concurrent-del", version: "v1" }
        });
        assert.equal(created.status, 201);
        const artifactId = created.body.data.id;

        const originalDelete = mongoose.mongo.GridFSBucket.prototype.delete;
        let deleteCallCount = 0;
        let signalDeleteStarted;
        const deleteStarted = new Promise((resolve) => {
            signalDeleteStarted = resolve;
        });
        let releaseDelete;
        const deleteGate = new Promise((resolve) => {
            releaseDelete = resolve;
        });

        const deleteMock = mock.method(
            mongoose.mongo.GridFSBucket.prototype,
            "delete",
            async function (...args) {
                deleteCallCount += 1;
                signalDeleteStarted();
                await deleteGate;
                return originalDelete.apply(this, args);
            }
        );

        try {
            const req1Promise = fetch(
                `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
                {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${ownerToken}` }
                }
            );

            await deleteStarted;

            const req2 = await fetch(
                `${baseUrl}/api/projects/${ownerProject._id}/source-code/${artifactId}`,
                {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${ownerToken}` }
                }
            );
            const req2Body = await req2.json();
            assert.equal(req2.status, 409);
            assert.equal(req2Body.code, "DELETE_IN_PROGRESS");

            releaseDelete();

            const req1 = await req1Promise;
            assert.equal(req1.status, 200);
            assert.equal(deleteCallCount, 1);
        } finally {
            releaseDelete();
            deleteMock.mock.restore();
        }

        assert.equal(await countGridFsFiles(), 0);
        await assertNoTempLeftovers();
    });

    test("cleans up partial GridFS chunks on mid-stream upload failure without touching unrelated records", async () => {
        const chunksCol = mongoose.connection.db.collection(`${SOURCE_GRIDFS_BUCKET}.chunks`);

        // Persist an unrelated valid archive first
        const unrelatedZip = buildZipBuffer([{ name: "src/keep.js", data: "export const keep = true;" }]);
        const unrelatedRes = await postSourceZip(ownerProject._id, {
            token: ownerToken,
            buffer: unrelatedZip,
            fields: { label: "unrelated", version: "v1" }
        });
        assert.equal(unrelatedRes.status, 201);

        const unrelatedFileCount = await countGridFsFiles();
        const unrelatedChunkCount = await chunksCol.countDocuments();
        assert.equal(unrelatedFileCount, 1);
        assert.equal(unrelatedChunkCount, 1);

        const streamError = new Error("simulated mid-stream read failure");
        const failingZipPath = path.join(testTempRoot, "partial-stream-fail.zip");
        await fs.writeFile(failingZipPath, Buffer.from("placeholder"));

        const originalCreateReadStream = fsSync.createReadStream.bind(fsSync);
        let chunksEmitted = 0;

        // Emit > 255 KiB (two 260 KiB chunks) so GridFS flushes real chunk docs
        // before the stream errors prior to finalizing the files document.
        const readStreamMock = mock.method(fsSync, "createReadStream", (targetPath, ...args) => {
            if (targetPath === failingZipPath) {
                return new Readable({
                    read() {
                        if (chunksEmitted < 2) {
                            chunksEmitted += 1;
                            this.push(Buffer.alloc(260 * 1024, 0x58));
                            return;
                        }
                        // Allow GridFS write stream a tick to persist flushed chunks, then fail.
                        setImmediate(() => {
                            this.destroy(streamError);
                        });
                    }
                });
            }
            return originalCreateReadStream(targetPath, ...args);
        });

        try {
            await assert.rejects(
                () =>
                    storeValidatedArchive({
                        zipFilePath: failingZipPath,
                        projectId: ownerProject._id,
                        uploadedBy: ownerUser._id,
                        archiveSha256: "0".repeat(64),
                        originalFileName: "partial.zip",
                        compressedSizeBytes: 600 * 1024
                    }),
                (error) =>
                    error instanceof SourceStorageError &&
                    error.code === "ARCHIVE_STORAGE_FAILED" &&
                    error.cause === streamError
            );
        } finally {
            readStreamMock.mock.restore();
            await fs.unlink(failingZipPath).catch(() => {});
        }

        // Neither orphaned files nor orphaned chunks remain; unrelated record is untouched
        assert.equal(await countGridFsFiles(), unrelatedFileCount);
        assert.equal(await chunksCol.countDocuments(), unrelatedChunkCount);
        await assertNoTempLeftovers();
    });
});
