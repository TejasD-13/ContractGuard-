import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { SOURCE_INGESTION_LIMITS } from "../../src/config/sourceIngestionConfig.js";
import {
    ZipExtractionError,
    extractZipArchive,
    validateAndNormalizeEntryPath
} from "../../src/services/sourceIngestion/zipExtractor.js";
import { ZipValidationError } from "../../src/services/sourceIngestion/zipValidator.js";
import {
    cleanupTempDirectory,
    createTempDirectory
} from "../../src/utils/source/tempStorage.js";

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
        const compressedData = entry.rawCompressedData
            ? entry.rawCompressedData
            : method === 8
                ? zlib.deflateRawSync(rawData)
                : rawData;
        const crc = entry.crc ?? crc32(rawData);
        const flags = entry.flags ?? 0;
        const versionMadeBy = entry.versionMadeBy ?? 0x0314; // Unix
        const externalAttrs = entry.unixMode !== undefined
            ? ((entry.unixMode & 0xffff) << 16) >>> 0
            : entry.externalFileAttributes ?? 0;
        const declaredCompressedSize = entry.declaredCompressedSize ?? compressedData.length;
        const declaredUncompressedSize = entry.declaredUncompressedSize ?? rawData.length;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(flags, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(declaredCompressedSize, 18);
        localHeader.writeUInt32LE(declaredUncompressedSize, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, compressedData);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(versionMadeBy, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(flags, 8);
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(declaredCompressedSize, 20);
        centralHeader.writeUInt32LE(declaredUncompressedSize, 24);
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

describe("ZIP entry path validation", () => {
    test("rejects traversal, backslash, absolute, drive, UNC, and NUL paths", () => {
        const unsafePaths = [
            "../evil.js",
            "src/../../evil.js",
            "src\\..\\evil.js",
            "src\\app.js",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "C:\\Windows\\win.ini",
            "\\\\server\\share\\file.js",
            "//server/share/file.js",
            "src/bad\0name.js",
            "./index.js",
            "a//b.js",
            "dir/CON.js",
            "dir/trailing./file.js"
        ];

        for (const unsafe of unsafePaths) {
            assert.throws(
                () => validateAndNormalizeEntryPath(unsafe),
                (error) => error instanceof ZipExtractionError
            );
        }
    });

    test("accepts valid nested JS/TS relative paths including dotfiles", () => {
        const result = validateAndNormalizeEntryPath("src/api/.env.example");
        assert.equal(result.normalizedPath, "src/api/.env.example");
        assert.equal(result.isDirectory, false);
        assert.equal(result.directoryDepth, 2);
    });
});

describe("Safe ZIP extraction", () => {
    let testRoot;
    let fixtureDir;

    before(async () => {
        const base = await fs.mkdtemp(path.join(os.tmpdir(), "cg-zipext-test-"));
        testRoot = path.join(base, "temp-root");
        fixtureDir = path.join(base, "fixtures");
        await fs.mkdir(fixtureDir, { recursive: true });
    });

    after(async () => {
        if (testRoot) {
            await fs.rm(path.dirname(testRoot), { recursive: true, force: true });
        }
    });

    const writeFixture = async (name, buffer) => {
        const filePath = path.join(fixtureDir, name);
        await fs.writeFile(filePath, buffer);
        return filePath;
    };

    const expectExtractionRejectedAndCleaned = async (zipFilePath, codeCheck) => {
        const destDir = await createTempDirectory({ root: testRoot });

        await assert.rejects(
            () =>
                extractZipArchive({
                    zipFilePath,
                    destinationDir: destDir,
                    tempRoot: testRoot
                }),
            codeCheck
        );

        await assert.rejects(() => fs.access(destDir), { code: "ENOENT" });
    };

    test("extracts nested directories, multiple files, empty files, and binary files", async () => {
        const binaryData = Buffer.from([0x00, 0x01, 0x02, 0xff, 0x80, 0x7f]);
        const zipBuf = buildZipBuffer([
            { name: "src/", data: "", method: 0, unixMode: 0o040755 },
            { name: "src/index.js", data: "export const hello = 'world';\n", unixMode: 0o100644 },
            { name: "src/api/client.ts", data: "export async function get() {}\n", unixMode: 0o100644 },
            { name: "src/empty.js", data: "", method: 0, unixMode: 0o100644 },
            { name: "assets/data.bin", data: binaryData, unixMode: 0o100644 }
        ]);
        const zipPath = await writeFixture("valid-nested.zip", zipBuf);
        const destDir = await createTempDirectory({ root: testRoot });

        try {
            const result = await extractZipArchive({
                zipFilePath: zipPath,
                destinationDir: destDir,
                tempRoot: testRoot
            });

            assert.equal(result.extractedFileCount, 4);
            assert.equal(result.extractedDirectoryCount, 3); // src, src/api, assets
            assert.deepEqual(result.extractedFiles, [
                "src/index.js",
                "src/api/client.ts",
                "src/empty.js",
                "assets/data.bin"
            ]);
            assert.equal(
                await fs.readFile(path.join(destDir, "src/index.js"), "utf8"),
                "export const hello = 'world';\n"
            );
            assert.deepEqual(
                await fs.readFile(path.join(destDir, "assets/data.bin")),
                binaryData
            );
            // Ensure no absolute temp paths are returned in metadata
            for (const filePath of result.extractedFiles) {
                assert.equal(path.isAbsolute(filePath), false);
            }
        } finally {
            await cleanupTempDirectory(destDir, { root: testRoot });
        }
    });

    test("extracts a valid empty ZIP archive with zero counts", async () => {
        const zipBuf = buildZipBuffer([]);
        const zipPath = await writeFixture("empty.zip", zipBuf);
        const destDir = await createTempDirectory({ root: testRoot });

        try {
            const result = await extractZipArchive({
                zipFilePath: zipPath,
                destinationDir: destDir,
                tempRoot: testRoot
            });
            assert.deepEqual(result, {
                extractedFileCount: 0,
                extractedDirectoryCount: 0,
                totalExtractedBytes: 0,
                extractedFiles: []
            });
        } finally {
            await cleanupTempDirectory(destDir, { root: testRoot });
        }
    });

    test("rejects traversal, backslash, absolute, drive, UNC, and NUL entries and cleans up", async () => {
        const badNames = [
            "../escape.js",
            "src\\..\\escape.js",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "\\\\server\\share\\file.js",
            "src/bad\0.js"
        ];

        for (let i = 0; i < badNames.length; i += 1) {
            const zipBuf = buildZipBuffer([
                { name: "src/ok.js", data: "const a = 1;" },
                { name: badNames[i], data: "evil" }
            ]);
            const zipPath = await writeFixture(`bad-path-${i}.zip`, zipBuf);
            await expectExtractionRejectedAndCleaned(
                zipPath,
                (error) => error instanceof ZipExtractionError
            );
        }
    });

    test("rejects duplicate and case-colliding entry paths", async () => {
        const duplicatePath = await writeFixture(
            "duplicate.zip",
            buildZipBuffer([
                { name: "src/app.js", data: "one" },
                { name: "src/app.js", data: "two" }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            duplicatePath,
            (error) => error instanceof ZipExtractionError && error.code === "DUPLICATE_ENTRY_PATH"
        );

        const collisionPath = await writeFixture(
            "case-collision.zip",
            buildZipBuffer([
                { name: "src/App.js", data: "one" },
                { name: "src/app.js", data: "two" }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            collisionPath,
            (error) => error instanceof ZipExtractionError && error.code === "CASE_COLLISION_PATH"
        );
    });

    test("rejects symbolic links and unsupported special entries", async () => {
        const symlinkPath = await writeFixture(
            "symlink.zip",
            buildZipBuffer([
                { name: "link.js", data: "/etc/passwd", unixMode: 0o120777 }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            symlinkPath,
            (error) => error instanceof ZipExtractionError && error.code === "SYMLINK_REJECTED"
        );

        const fifoPath = await writeFixture(
            "fifo.zip",
            buildZipBuffer([
                { name: "pipe", data: "", method: 0, unixMode: 0o010644 }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            fifoPath,
            (error) => error instanceof ZipExtractionError && error.code === "UNSUPPORTED_ENTRY_TYPE"
        );

        const socketPath = await writeFixture(
            "socket.zip",
            buildZipBuffer([
                { name: "sock", data: "", method: 0, unixMode: 0o140755 }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            socketPath,
            (error) => error instanceof ZipExtractionError && error.code === "UNSUPPORTED_ENTRY_TYPE"
        );
    });

    test("rejects encrypted entries and unsupported compression methods", async () => {
        const encryptedPath = await writeFixture(
            "encrypted.zip",
            buildZipBuffer([
                { name: "secret.js", data: "const s = 1;", flags: 0x0001 }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            encryptedPath,
            (error) => error instanceof ZipExtractionError && error.code === "ENCRYPTED_ENTRY_REJECTED"
        );

        const bzipPath = await writeFixture(
            "bzip.zip",
            buildZipBuffer([
                { name: "file.js", data: "const b = 1;", method: 12 }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            bzipPath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "UNSUPPORTED_COMPRESSION_METHOD"
        );
    });

    test("rejects excessive entry count and directory depth", async () => {
        const tooManyEntries = Array.from(
            { length: SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT + 1 },
            (_, i) => ({ name: `f${i}.js`, data: "", method: 0 })
        );
        const entryCountPath = await writeFixture(
            "too-many-entries.zip",
            buildZipBuffer(tooManyEntries)
        );
        await expectExtractionRejectedAndCleaned(
            entryCountPath,
            (error) =>
                (error instanceof ZipValidationError || error instanceof ZipExtractionError) &&
                error.code === "ENTRY_COUNT_LIMIT_EXCEEDED"
        );

        const deepSegments = Array.from(
            { length: SOURCE_INGESTION_LIMITS.MAX_DIRECTORY_DEPTH + 1 },
            (_, i) => `d${i}`
        );
        const deepPath = await writeFixture(
            "too-deep.zip",
            buildZipBuffer([{ name: `${deepSegments.join("/")}/leaf.js`, data: "x" }])
        );
        await expectExtractionRejectedAndCleaned(
            deepPath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "DIRECTORY_DEPTH_LIMIT_EXCEEDED"
        );
    });

    test("rejects excessive compression ratio (zip bomb guard)", async () => {
        const bombData = Buffer.alloc(100 * 1024, 0x41);
        const bombPath = await writeFixture(
            "bomb.zip",
            buildZipBuffer([{ name: "bomb.txt", data: bombData, method: 8 }])
        );
        await expectExtractionRejectedAndCleaned(
            bombPath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "COMPRESSION_RATIO_LIMIT_EXCEEDED"
        );
    });

    test("rejects individual extracted file exceeding configured limit", async () => {
        const oversizeLen = SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES + 1;
        // Mix random prefix so compression ratio remains safely below MAX_COMPRESSION_RATIO.
        const oversizeData = Buffer.concat([
            crypto.randomBytes(120 * 1024),
            Buffer.alloc(oversizeLen - 120 * 1024, 0x61)
        ]);
        const oversizePath = await writeFixture(
            "oversize-file.zip",
            buildZipBuffer([{ name: "big.js", data: oversizeData, method: 8 }])
        );
        await expectExtractionRejectedAndCleaned(
            oversizePath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "FILE_SIZE_LIMIT_EXCEEDED"
        );
    });

    test("rejects cumulative extracted size exceeding configured total limit", async () => {
        const chunkSize = SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES;
        const fileCount =
            Math.floor(SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_TOTAL_BYTES / chunkSize) + 1;
        // Each file is 2 MiB with ~100 KiB random prefix so ratio ~20x (< 50x)
        // and compressed archive stays ~5 MiB (< 25 MiB).
        const sharedPayload = Buffer.concat([
            crypto.randomBytes(100 * 1024),
            Buffer.alloc(chunkSize - 100 * 1024, 0x62)
        ]);
        const sharedCompressed = zlib.deflateRawSync(sharedPayload);
        const sharedCrc = crc32(sharedPayload);

        const entries = Array.from({ length: fileCount }, (_, i) => ({
            name: `part-${i}.bin`,
            data: sharedPayload,
            rawCompressedData: sharedCompressed,
            crc: sharedCrc,
            method: 8
        }));
        const totalLimitPath = await writeFixture(
            "total-limit.zip",
            buildZipBuffer(entries)
        );
        await expectExtractionRejectedAndCleaned(
            totalLimitPath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "TOTAL_SIZE_LIMIT_EXCEEDED"
        );
    });

    test("rejects misleading or inconsistent ZIP entry metadata", async () => {
        // Declared uncompressed size is smaller than actual inflated payload
        const realPayload = Buffer.from("this is actually much longer than declared!");
        const lyingSizePath = await writeFixture(
            "lying-size.zip",
            buildZipBuffer([
                {
                    name: "lie.js",
                    data: realPayload,
                    method: 8,
                    declaredUncompressedSize: 5
                }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            lyingSizePath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "SUSPICIOUS_ENTRY_METADATA"
        );

        // Stored entry with mismatched compressed and uncompressed sizes
        const storedMismatchPath = await writeFixture(
            "stored-mismatch.zip",
            buildZipBuffer([
                {
                    name: "mismatch.js",
                    data: Buffer.from("abcdef"),
                    method: 0,
                    declaredUncompressedSize: 10
                }
            ])
        );
        await expectExtractionRejectedAndCleaned(
            storedMismatchPath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "SUSPICIOUS_ENTRY_METADATA"
        );
    });

    test("does not overwrite an existing destination file", async () => {
        const zipBuf = buildZipBuffer([
            { name: "existing.js", data: "OVERWRITTEN" }
        ]);
        const zipPath = await writeFixture("overwrite.zip", zipBuf);
        const destDir = await createTempDirectory({ root: testRoot });
        const existingPath = path.join(destDir, "existing.js");
        await fs.writeFile(existingPath, "ORIGINAL", "utf8");

        try {
            await assert.rejects(
                () =>
                    extractZipArchive({
                        zipFilePath: zipPath,
                        destinationDir: destDir,
                        tempRoot: testRoot,
                        cleanupOnFailure: false
                    }),
                (error) =>
                    error instanceof ZipExtractionError &&
                    error.code === "DESTINATION_FILE_EXISTS"
            );

            assert.equal(await fs.readFile(existingPath, "utf8"), "ORIGINAL");
        } finally {
            await cleanupTempDirectory(destDir, { root: testRoot });
        }
    });

    test("rejects corrupted deflated stream and cleans up partially extracted files", async () => {
        const goodBuf = buildZipBuffer([
            { name: "src/good.js", data: "export const ok = 1;\n" },
            {
                name: "src/corrupt.js",
                data: Buffer.from("not matching compressed bytes"),
                rawCompressedData: Buffer.from([0xff, 0xfe, 0xfd, 0xfc, 0x01, 0x02]),
                method: 8
            }
        ]);
        const zipPath = await writeFixture("corrupt-stream.zip", goodBuf);

        await expectExtractionRejectedAndCleaned(
            zipPath,
            (error) =>
                error instanceof ZipExtractionError &&
                error.code === "MALFORMED_ZIP_ARCHIVE"
        );
    });
});
