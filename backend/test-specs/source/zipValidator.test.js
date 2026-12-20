import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { SOURCE_INGESTION_LIMITS } from "../../src/config/sourceIngestionConfig.js";
import {
    ZIP_SIGNATURES,
    ZipValidationError,
    validateZipBuffer,
    validateZipFile,
    validateZipSignatureBuffer,
    validateZipSize
} from "../../src/services/sourceIngestion/zipValidator.js";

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

const createEmptyZipBuffer = (comment = Buffer.alloc(0)) => {
    const eocd = Buffer.alloc(22 + comment.length);
    eocd.writeUInt32LE(ZIP_SIGNATURES.END_OF_CENTRAL_DIRECTORY, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(0, 8);
    eocd.writeUInt16LE(0, 10);
    eocd.writeUInt32LE(0, 12);
    eocd.writeUInt32LE(0, 16);
    eocd.writeUInt16LE(comment.length, 20);
    if (comment.length > 0) {
        comment.copy(eocd, 22);
    }
    return eocd;
};

const buildZipBuffer = (entries) => {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, "utf8");
        const rawData = Buffer.isBuffer(entry.data)
            ? entry.data
            : Buffer.from(entry.data || "", "utf8");
        const method = entry.method ?? 8;
        const compressedData = method === 8 ? zlib.deflateRawSync(rawData) : rawData;
        const crc = crc32(rawData);
        const flags = entry.flags ?? 0;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(flags, 6);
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
        centralHeader.writeUInt16LE(flags, 8);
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
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compressedData.length;
    }

    const centralDirSize = centralParts.reduce((sum, p) => sum + p.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(ZIP_SIGNATURES.END_OF_CENTRAL_DIRECTORY, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, ...centralParts, eocd]);
};

describe("ZIP validator", () => {
    let tempDir;

    before(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-zipval-test-"));
    });

    after(async () => {
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    test("accepts a valid non-empty ZIP buffer and file", async () => {
        const zipBuf = buildZipBuffer([
            { name: "src/index.js", data: "export const ok = true;\n" }
        ]);
        const zipPath = path.join(tempDir, "valid.zip");
        await fs.writeFile(zipPath, zipBuf);

        const bufResult = validateZipBuffer(zipBuf);
        assert.equal(bufResult.valid, true);
        assert.equal(bufResult.isEmpty, false);
        assert.equal(bufResult.entryCount, 1);

        const fileResult = await validateZipFile(zipPath);
        assert.equal(fileResult.valid, true);
        assert.equal(fileResult.compressedSizeBytes, zipBuf.length);
        assert.equal(fileResult.entryCount, 1);
    });

    test("accepts a valid empty ZIP archive (with or without comment)", async () => {
        const emptyZip = createEmptyZipBuffer();
        const emptyWithComment = createEmptyZipBuffer(Buffer.from("empty archive"));
        const zipPath = path.join(tempDir, "empty.zip");
        await fs.writeFile(zipPath, emptyZip);

        assert.deepEqual(validateZipBuffer(emptyZip), {
            valid: true,
            compressedSizeBytes: 22,
            isEmpty: true,
            entryCount: 0
        });
        assert.equal(validateZipBuffer(emptyWithComment).isEmpty, true);
        assert.equal((await validateZipFile(zipPath)).isEmpty, true);
    });

    test("rejects invalid signatures and non-ZIP data disguised with .zip extension", async () => {
        const fakePath = path.join(tempDir, "disguised.zip");
        await fs.writeFile(fakePath, Buffer.from("not a zip file, just plain text payload!"));

        assert.throws(
            () => validateZipSignatureBuffer(Buffer.from("GIF8")),
            (error) => error instanceof ZipValidationError && error.code === "INVALID_ZIP_SIGNATURE"
        );

        await assert.rejects(
            () => validateZipFile(fakePath),
            (error) => error instanceof ZipValidationError && error.code === "INVALID_ZIP_SIGNATURE"
        );
    });

    test("rejects spanned/split archive signatures", () => {
        const spanned = Buffer.alloc(4);
        spanned.writeUInt32LE(ZIP_SIGNATURES.SPANNED_ARCHIVE, 0);

        assert.throws(
            () => validateZipSignatureBuffer(spanned),
            (error) => error instanceof ZipValidationError && error.code === "UNSUPPORTED_SPANNED_ARCHIVE"
        );
    });

    test("enforces configured maximum compressed ZIP size", () => {
        assert.throws(
            () => validateZipSize(SOURCE_INGESTION_LIMITS.MAX_COMPRESSED_ZIP_BYTES + 1),
            (error) =>
                error instanceof ZipValidationError &&
                error.code === "COMPRESSED_SIZE_LIMIT_EXCEEDED" &&
                error.statusCode === 413
        );
    });

    test("rejects truncated, empty-byte, and malformed ZIP files", async () => {
        const valid = buildZipBuffer([{ name: "index.js", data: "console.log(1);" }]);
        const truncated = valid.subarray(0, valid.length - 10);
        const withTrailingGarbage = Buffer.concat([valid, Buffer.from("extra")]);
        const truncatedPath = path.join(tempDir, "truncated.zip");
        const zeroPath = path.join(tempDir, "zero.zip");
        await fs.writeFile(truncatedPath, truncated);
        await fs.writeFile(zeroPath, Buffer.alloc(0));

        assert.throws(
            () => validateZipBuffer(truncated),
            (error) => error instanceof ZipValidationError && error.code === "MALFORMED_ZIP_ARCHIVE"
        );
        assert.throws(
            () => validateZipBuffer(withTrailingGarbage),
            (error) => error instanceof ZipValidationError && error.code === "MALFORMED_ZIP_ARCHIVE"
        );
        await assert.rejects(
            () => validateZipFile(truncatedPath),
            (error) => error instanceof ZipValidationError && error.code === "MALFORMED_ZIP_ARCHIVE"
        );
        await assert.rejects(
            () => validateZipFile(zeroPath),
            (error) => error instanceof ZipValidationError && error.code === "MALFORMED_ZIP_ARCHIVE"
        );
    });

    test("rejects archives exceeding entry-count limit in EOCD", () => {
        const entries = Array.from(
            { length: SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT + 1 },
            (_, i) => ({ name: `f${i}.js`, data: "", method: 0 })
        );
        const zipBuf = buildZipBuffer(entries);

        assert.throws(
            () => validateZipBuffer(zipBuf),
            (error) => error instanceof ZipValidationError && error.code === "ENTRY_COUNT_LIMIT_EXCEEDED"
        );
    });

    test("rejects symlink passed as ZIP archive path", async (t) => {
        const target = path.join(tempDir, "real.zip");
        const link = path.join(tempDir, "link.zip");
        await fs.writeFile(target, createEmptyZipBuffer());

        try {
            await fs.symlink(target, link, "file");
        } catch (error) {
            t.skip(`Unable to create file symlink in this environment: ${error.code}`);
            return;
        }

        await assert.rejects(
            () => validateZipFile(link),
            (error) => error instanceof ZipValidationError && error.code === "SYMLINK_REJECTED"
        );
    });
});
