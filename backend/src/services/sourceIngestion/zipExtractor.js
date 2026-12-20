import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";

import {
    SOURCE_INGESTION_LIMITS,
    SOURCE_TEMP_STORAGE
} from "../../config/sourceIngestionConfig.js";
import {
    cleanupTempDirectory,
    isPathInsideRoot
} from "../../utils/source/tempStorage.js";
import {
    ZipValidationError,
    validateZipFile
} from "./zipValidator.js";

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;
const POSIX_FILE_TYPE_MASK = 0o170000;
const POSIX_TYPE_SYMLINK = 0o120000;
const POSIX_TYPE_REGULAR = 0o100000;
const POSIX_TYPE_DIRECTORY = 0o040000;
const STRONG_ENCRYPTION_FLAG = 0x40;
const SUPPORTED_COMPRESSION_METHODS = new Set([0, 8]); // STORED, DEFLATED
const WINDOWS_RESERVED_NAME_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class ZipExtractionError extends Error {
    constructor(code, message, options = {}) {
        super(message);
        this.name = "ZipExtractionError";
        this.code = code;
        this.statusCode = options.statusCode ?? 400;
        if (options.entryName !== undefined) {
            this.entryName = sanitizeEntryLabel(options.entryName);
        }
        if (options.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}

const sanitizeEntryLabel = (value) => {
    if (typeof value !== "string") {
        return "[invalid-entry]";
    }
    return value.replace(CONTROL_CHAR_PATTERN, "").slice(0, 120);
};

const attachCleanupError = (primaryError, cleanupError) => {
    if (
        primaryError &&
        typeof primaryError === "object" &&
        Object.isExtensible(primaryError)
    ) {
        primaryError.cleanupError = cleanupError;
    }
};

const wrapYauzlError = (error) => {
    if (error instanceof ZipExtractionError || error instanceof ZipValidationError) {
        return error;
    }

    const message = error?.message || "Malformed ZIP archive";
    const lowerMessage = message.toLowerCase();

    if (
        lowerMessage.includes("invalid relative path") ||
        lowerMessage.includes("absolute path") ||
        lowerMessage.includes("invalid characters in filename") ||
        lowerMessage.includes("path traversal")
    ) {
        return new ZipExtractionError("INVALID_ENTRY_PATH", message, { cause: error });
    }

    if (
        lowerMessage.includes("compressed/uncompressed size mismatch") ||
        lowerMessage.includes("not enough bytes in the stream") ||
        lowerMessage.includes("too many bytes in the stream")
    ) {
        return new ZipExtractionError("SUSPICIOUS_ENTRY_METADATA", message, { cause: error });
    }

    if (lowerMessage.includes("encrypted")) {
        return new ZipExtractionError("ENCRYPTED_ENTRY_REJECTED", message, { cause: error });
    }

    if (lowerMessage.includes("unsupported compression method")) {
        return new ZipExtractionError("UNSUPPORTED_COMPRESSION_METHOD", message, { cause: error });
    }

    return new ZipExtractionError("MALFORMED_ZIP_ARCHIVE", message, { cause: error });
};

export const validateAndNormalizeEntryPath = (rawFileName) => {
    if (typeof rawFileName !== "string" || rawFileName.length === 0) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must be a non-empty string"
        );
    }

    if (rawFileName.includes("\0")) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must not contain null bytes",
            { entryName: rawFileName }
        );
    }

    if (CONTROL_CHAR_PATTERN.test(rawFileName)) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must not contain control characters",
            { entryName: rawFileName }
        );
    }

    if (rawFileName.includes("\\")) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must not contain backslashes",
            { entryName: rawFileName }
        );
    }

    if (rawFileName.startsWith("/")) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must not be absolute",
            { entryName: rawFileName }
        );
    }

    if (WINDOWS_DRIVE_PATTERN.test(rawFileName)) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must not contain a Windows drive letter",
            { entryName: rawFileName }
        );
    }

    const isDirectory = rawFileName.endsWith("/");
    const trimmed = isDirectory ? rawFileName.slice(0, -1) : rawFileName;

    if (trimmed.length === 0) {
        throw new ZipExtractionError(
            "INVALID_ENTRY_PATH",
            "Archive entry path must not resolve to the extraction root",
            { entryName: rawFileName }
        );
    }

    const segments = trimmed.split("/");

    for (const segment of segments) {
        if (segment.length === 0) {
            throw new ZipExtractionError(
                "INVALID_ENTRY_PATH",
                "Archive entry path must not contain empty path segments",
                { entryName: rawFileName }
            );
        }

        if (segment === "." || segment === "..") {
            throw new ZipExtractionError(
                "PATH_TRAVERSAL_REJECTED",
                "Archive entry path must not contain '.' or '..' segments",
                { entryName: rawFileName }
            );
        }

        if (segment.includes(":")) {
            throw new ZipExtractionError(
                "INVALID_ENTRY_PATH",
                "Archive entry path must not contain colon characters",
                { entryName: rawFileName }
            );
        }

        if (segment.endsWith(" ") || segment.endsWith(".")) {
            throw new ZipExtractionError(
                "INVALID_ENTRY_PATH",
                "Archive entry path segment must not end with a space or dot",
                { entryName: rawFileName }
            );
        }

        if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
            throw new ZipExtractionError(
                "INVALID_ENTRY_PATH",
                "Archive entry path must not use reserved Windows device names",
                { entryName: rawFileName }
            );
        }
    }

    const directoryDepth = isDirectory ? segments.length : segments.length - 1;

    if (directoryDepth > SOURCE_INGESTION_LIMITS.MAX_DIRECTORY_DEPTH) {
        throw new ZipExtractionError(
            "DIRECTORY_DEPTH_LIMIT_EXCEEDED",
            `Archive entry exceeds maximum directory depth of ${SOURCE_INGESTION_LIMITS.MAX_DIRECTORY_DEPTH}`,
            { entryName: rawFileName }
        );
    }

    const normalizedPath = segments.join("/");

    return {
        normalizedPath,
        segments,
        isDirectory,
        directoryDepth,
        canonicalKey: normalizedPath.toLowerCase()
    };
};

const inspectEntryMetadata = (entry, normalizedEntry) => {
    const entryName = normalizedEntry.normalizedPath;

    if (entry.isEncrypted() || (entry.generalPurposeBitFlag & STRONG_ENCRYPTION_FLAG) !== 0) {
        throw new ZipExtractionError(
            "ENCRYPTED_ENTRY_REJECTED",
            "Encrypted archive entries are not supported",
            { entryName }
        );
    }

    if (!SUPPORTED_COMPRESSION_METHODS.has(entry.compressionMethod)) {
        throw new ZipExtractionError(
            "UNSUPPORTED_COMPRESSION_METHOD",
            `Unsupported ZIP compression method: ${entry.compressionMethod}`,
            { entryName }
        );
    }

    const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
    const fileTypeBits = unixMode & POSIX_FILE_TYPE_MASK;

    if (fileTypeBits === POSIX_TYPE_SYMLINK) {
        throw new ZipExtractionError(
            "SYMLINK_REJECTED",
            "Symbolic link entries are not allowed in source archives",
            { entryName }
        );
    }

    if (
        fileTypeBits !== 0 &&
        fileTypeBits !== POSIX_TYPE_REGULAR &&
        fileTypeBits !== POSIX_TYPE_DIRECTORY
    ) {
        throw new ZipExtractionError(
            "UNSUPPORTED_ENTRY_TYPE",
            "Unsupported special file type in archive entry",
            { entryName }
        );
    }

    if (normalizedEntry.isDirectory && fileTypeBits === POSIX_TYPE_REGULAR) {
        throw new ZipExtractionError(
            "SUSPICIOUS_ENTRY_METADATA",
            "Directory entry declares regular-file metadata",
            { entryName }
        );
    }

    if (!normalizedEntry.isDirectory && fileTypeBits === POSIX_TYPE_DIRECTORY) {
        throw new ZipExtractionError(
            "SUSPICIOUS_ENTRY_METADATA",
            "File entry declares directory metadata",
            { entryName }
        );
    }

    if (
        !Number.isSafeInteger(entry.compressedSize) ||
        entry.compressedSize < 0 ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0
    ) {
        throw new ZipExtractionError(
            "SUSPICIOUS_ENTRY_METADATA",
            "Archive entry reports invalid size metadata",
            { entryName }
        );
    }

    if (normalizedEntry.isDirectory) {
        if (entry.uncompressedSize !== 0) {
            throw new ZipExtractionError(
                "SUSPICIOUS_ENTRY_METADATA",
                "Directory entry must not declare non-zero uncompressed data",
                { entryName }
            );
        }
        return;
    }

    if (entry.uncompressedSize > SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES) {
        throw new ZipExtractionError(
            "FILE_SIZE_LIMIT_EXCEEDED",
            `Archive entry exceeds maximum extracted file size of ${SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES} bytes`,
            { statusCode: 413, entryName }
        );
    }

    if (entry.uncompressedSize > 0 && entry.compressedSize === 0) {
        throw new ZipExtractionError(
            "SUSPICIOUS_ENTRY_METADATA",
            "Archive entry declares non-zero uncompressed size with zero compressed size",
            { entryName }
        );
    }

    if (entry.compressionMethod === 0 && entry.compressedSize !== entry.uncompressedSize) {
        throw new ZipExtractionError(
            "SUSPICIOUS_ENTRY_METADATA",
            "Stored archive entry has mismatched compressed and uncompressed sizes",
            { entryName }
        );
    }

    if (
        entry.compressedSize > 0 &&
        entry.uncompressedSize / entry.compressedSize > SOURCE_INGESTION_LIMITS.MAX_COMPRESSION_RATIO
    ) {
        throw new ZipExtractionError(
            "COMPRESSION_RATIO_LIMIT_EXCEEDED",
            `Archive entry exceeds maximum compression ratio of ${SOURCE_INGESTION_LIMITS.MAX_COMPRESSION_RATIO}`,
            { statusCode: 413, entryName }
        );
    }
};

const ensureDirectoryChain = async (canonicalDest, dirSegments, createdDirs, canonicalDirKeys) => {
    let currentPath = canonicalDest;
    const relativeParts = [];

    for (const segment of dirSegments) {
        relativeParts.push(segment);
        currentPath = path.join(currentPath, segment);

        if (!isPathInsideRoot(canonicalDest, currentPath, { allowEqual: false })) {
            throw new ZipExtractionError(
                "PATH_TRAVERSAL_REJECTED",
                "Resolved directory destination escaped the extraction root",
                { entryName: relativeParts.join("/") }
            );
        }

        const relDir = relativeParts.join("/");
        const canonicalRelDir = relDir.toLowerCase();

        try {
            await fs.mkdir(currentPath, {
                recursive: false,
                mode: SOURCE_TEMP_STORAGE.DIR_MODE
            });

            if (process.platform !== "win32") {
                await fs.chmod(currentPath, SOURCE_TEMP_STORAGE.DIR_MODE);
            }

            createdDirs.add(relDir);
            canonicalDirKeys.add(canonicalRelDir);
        } catch (error) {
            if (error.code !== "EEXIST") {
                throw error;
            }

            const stats = await fs.lstat(currentPath);

            if (stats.isSymbolicLink()) {
                throw new ZipExtractionError(
                    "SYMLINK_REJECTED",
                    "Refusing to traverse a symbolic link inside the extraction directory",
                    { entryName: relDir }
                );
            }

            if (!stats.isDirectory()) {
                throw new ZipExtractionError(
                    "PATH_COLLISION",
                    "A non-directory entry already exists at the required directory path",
                    { entryName: relDir }
                );
            }

            canonicalDirKeys.add(canonicalRelDir);
        }
    }
};

const createStreamingLimitTransform = ({
    entry,
    entryName,
    getTotalBytesSoFar,
    onChunkBytes
}) => {
    let entryBytes = 0;

    return new Transform({
        transform(chunk, encoding, callback) {
            entryBytes += chunk.length;

            if (entryBytes > SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES) {
                callback(
                    new ZipExtractionError(
                        "FILE_SIZE_LIMIT_EXCEEDED",
                        `Extracted stream exceeded maximum file size of ${SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES} bytes`,
                        { statusCode: 413, entryName }
                    )
                );
                return;
            }

            if (getTotalBytesSoFar() + entryBytes > SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_TOTAL_BYTES) {
                callback(
                    new ZipExtractionError(
                        "TOTAL_SIZE_LIMIT_EXCEEDED",
                        `Archive exceeded maximum cumulative extracted size of ${SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_TOTAL_BYTES} bytes`,
                        { statusCode: 413, entryName }
                    )
                );
                return;
            }

            if (entry.compressedSize === 0 && entryBytes > 0) {
                callback(
                    new ZipExtractionError(
                        "SUSPICIOUS_ENTRY_METADATA",
                        "Stream produced data for an entry declaring zero compressed size",
                        { entryName }
                    )
                );
                return;
            }

            if (
                entry.compressedSize > 0 &&
                entryBytes / entry.compressedSize > SOURCE_INGESTION_LIMITS.MAX_COMPRESSION_RATIO
            ) {
                callback(
                    new ZipExtractionError(
                        "COMPRESSION_RATIO_LIMIT_EXCEEDED",
                        `Extracted stream exceeded maximum compression ratio of ${SOURCE_INGESTION_LIMITS.MAX_COMPRESSION_RATIO}`,
                        { statusCode: 413, entryName }
                    )
                );
                return;
            }

            onChunkBytes(chunk.length);
            callback(null, chunk);
        }
    });
};

const assertValidDestinationDir = async (destinationDir) => {
    if (typeof destinationDir !== "string" || destinationDir.trim().length === 0 || destinationDir.includes("\0")) {
        throw new ZipExtractionError(
            "INVALID_DESTINATION",
            "Extraction destination directory must be a non-empty string without null bytes"
        );
    }

    const stats = await fs.lstat(destinationDir);

    if (stats.isSymbolicLink()) {
        throw new ZipExtractionError(
            "SYMLINK_REJECTED",
            "Extraction destination directory must not be a symbolic link"
        );
    }

    if (!stats.isDirectory()) {
        throw new ZipExtractionError(
            "INVALID_DESTINATION",
            "Extraction destination must be an existing directory"
        );
    }

    return fs.realpath(destinationDir);
};

export const extractZipArchive = async ({
    zipFilePath,
    destinationDir,
    tempRoot,
    cleanupOnFailure = true
}) => {
    let canonicalDest = null;
    let zipfile = null;

    try {
        canonicalDest = await assertValidDestinationDir(destinationDir);
        await validateZipFile(zipFilePath);

        zipfile = await yauzl.openPromise(zipFilePath, {
            lazyEntries: true,
            autoClose: false,
            decodeStrings: true,
            validateEntrySizes: true,
            strictFileNames: true
        });

        let entryCount = 0;
        let totalExtractedBytes = 0;
        const extractedFiles = [];
        const createdDirs = new Set();
        const seenExactPaths = new Set();
        const seenCanonicalPaths = new Set();
        const canonicalFileKeys = new Set();
        const canonicalDirKeys = new Set();

        try {
            for await (const entry of zipfile.eachEntry()) {
                entryCount += 1;

                if (entryCount > SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT) {
                    throw new ZipExtractionError(
                        "ENTRY_COUNT_LIMIT_EXCEEDED",
                        `Archive exceeds maximum allowed entry count of ${SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT}`,
                        { statusCode: 413 }
                    );
                }

                const normalized = validateAndNormalizeEntryPath(entry.fileName);
                inspectEntryMetadata(entry, normalized);

                if (seenExactPaths.has(normalized.normalizedPath)) {
                    throw new ZipExtractionError(
                        "DUPLICATE_ENTRY_PATH",
                        "Archive contains duplicate entry paths",
                        { entryName: normalized.normalizedPath }
                    );
                }

                if (seenCanonicalPaths.has(normalized.canonicalKey)) {
                    throw new ZipExtractionError(
                        "CASE_COLLISION_PATH",
                        "Archive contains case-colliding entry paths",
                        { entryName: normalized.normalizedPath }
                    );
                }

                // Prevent collisions between file entries and ancestor directory prefixes.
                const ancestorParts = [];
                for (let i = 0; i < normalized.segments.length - 1; i += 1) {
                    ancestorParts.push(normalized.segments[i]);
                    const ancestorKey = ancestorParts.join("/").toLowerCase();
                    if (canonicalFileKeys.has(ancestorKey)) {
                        throw new ZipExtractionError(
                            "PATH_COLLISION",
                            "Archive entry collides with an existing file path",
                            { entryName: normalized.normalizedPath }
                        );
                    }
                }

                if (!normalized.isDirectory && canonicalDirKeys.has(normalized.canonicalKey)) {
                    throw new ZipExtractionError(
                        "PATH_COLLISION",
                        "File entry collides with an existing directory path",
                        { entryName: normalized.normalizedPath }
                    );
                }

                seenExactPaths.add(normalized.normalizedPath);
                seenCanonicalPaths.add(normalized.canonicalKey);

                if (normalized.isDirectory) {
                    await ensureDirectoryChain(
                        canonicalDest,
                        normalized.segments,
                        createdDirs,
                        canonicalDirKeys
                    );
                    continue;
                }

                const parentSegments = normalized.segments.slice(0, -1);
                if (parentSegments.length > 0) {
                    await ensureDirectoryChain(
                        canonicalDest,
                        parentSegments,
                        createdDirs,
                        canonicalDirKeys
                    );
                }

                const targetFilePath = path.resolve(canonicalDest, ...normalized.segments);

                if (!isPathInsideRoot(canonicalDest, targetFilePath, { allowEqual: false })) {
                    throw new ZipExtractionError(
                        "PATH_TRAVERSAL_REJECTED",
                        "Resolved file destination escaped the extraction root",
                        { entryName: normalized.normalizedPath }
                    );
                }

                const readStream = await zipfile.openReadStreamPromise(entry);
                let actualEntryBytes = 0;

                const limitTransform = createStreamingLimitTransform({
                    entry,
                    entryName: normalized.normalizedPath,
                    getTotalBytesSoFar: () => totalExtractedBytes,
                    onChunkBytes: (chunkLength) => {
                        actualEntryBytes += chunkLength;
                    }
                });

                const writeStream = fsSync.createWriteStream(targetFilePath, {
                    flags: "wx",
                    mode: SOURCE_TEMP_STORAGE.FILE_MODE
                });

                try {
                    await pipeline(readStream, limitTransform, writeStream);
                } catch (streamError) {
                    if (streamError.code === "EEXIST") {
                        throw new ZipExtractionError(
                            "DESTINATION_FILE_EXISTS",
                            "Refusing to overwrite an existing file during extraction",
                            { entryName: normalized.normalizedPath, cause: streamError }
                        );
                    }
                    throw wrapYauzlError(streamError);
                }

                if (actualEntryBytes !== entry.uncompressedSize) {
                    throw new ZipExtractionError(
                        "SUSPICIOUS_ENTRY_METADATA",
                        "Actual extracted byte count does not match declared ZIP entry size",
                        { entryName: normalized.normalizedPath }
                    );
                }

                if (process.platform !== "win32") {
                    await fs.chmod(targetFilePath, SOURCE_TEMP_STORAGE.FILE_MODE);
                }

                totalExtractedBytes += actualEntryBytes;
                canonicalFileKeys.add(normalized.canonicalKey);
                extractedFiles.push(normalized.normalizedPath);
            }
        } catch (iterationError) {
            throw wrapYauzlError(iterationError);
        }

        return {
            extractedFileCount: extractedFiles.length,
            extractedDirectoryCount: createdDirs.size,
            totalExtractedBytes,
            extractedFiles
        };
    } catch (error) {
        const primaryError = wrapYauzlError(error);

        if (zipfile) {
            zipfile.close();
            zipfile = null;
        }

        if (cleanupOnFailure && canonicalDest) {
            try {
                await cleanupTempDirectory(canonicalDest, { root: tempRoot });
            } catch (cleanupError) {
                console.error(
                    "Failed to clean up extraction directory after ZIP extraction error:",
                    cleanupError
                );
                attachCleanupError(primaryError, cleanupError);
            }
        }

        throw primaryError;
    } finally {
        if (zipfile) {
            zipfile.close();
        }
    }
};
