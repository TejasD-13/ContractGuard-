import fs from "node:fs/promises";

import { SOURCE_INGESTION_LIMITS } from "../../config/sourceIngestionConfig.js";

export const ZIP_SIGNATURES = Object.freeze({
    LOCAL_FILE_HEADER: 0x04034b50,        // PK\x03\x04
    END_OF_CENTRAL_DIRECTORY: 0x06054b50, // PK\x05\x06 (valid empty archive)
    SPANNED_ARCHIVE: 0x08074b50           // PK\x07\x08 (unsupported split/spanned archive)
});

const EOCD_MIN_LENGTH = 22;
const EOCD_MAX_COMMENT_LENGTH = 65535;
const EOCD_MAX_SEARCH_BYTES = EOCD_MIN_LENGTH + EOCD_MAX_COMMENT_LENGTH;

export class ZipValidationError extends Error {
    constructor(code, message, statusCode = 400) {
        super(message);
        this.name = "ZipValidationError";
        this.code = code;
        this.statusCode = statusCode;
    }
}

export const validateZipSize = (compressedSizeBytes) => {
    if (
        typeof compressedSizeBytes !== "number" ||
        !Number.isFinite(compressedSizeBytes) ||
        compressedSizeBytes < 0
    ) {
        throw new ZipValidationError(
            "INVALID_ARCHIVE_SIZE",
            "Archive size must be a valid non-negative number"
        );
    }

    if (compressedSizeBytes > SOURCE_INGESTION_LIMITS.MAX_COMPRESSED_ZIP_BYTES) {
        throw new ZipValidationError(
            "COMPRESSED_SIZE_LIMIT_EXCEEDED",
            `ZIP archive exceeds maximum allowed compressed size of ${SOURCE_INGESTION_LIMITS.MAX_COMPRESSED_ZIP_BYTES} bytes`,
            413
        );
    }

    if (compressedSizeBytes < EOCD_MIN_LENGTH) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "Archive is too small or truncated to be a valid ZIP file"
        );
    }
};

export const validateZipSignatureBuffer = (headerBuffer) => {
    if (!Buffer.isBuffer(headerBuffer) || headerBuffer.length < 4) {
        throw new ZipValidationError(
            "INVALID_ZIP_SIGNATURE",
            "Unable to read ZIP file signature"
        );
    }

    const signature = headerBuffer.readUInt32LE(0);

    if (signature === ZIP_SIGNATURES.SPANNED_ARCHIVE) {
        throw new ZipValidationError(
            "UNSUPPORTED_SPANNED_ARCHIVE",
            "Spanned or split ZIP archives are not supported"
        );
    }

    if (
        signature !== ZIP_SIGNATURES.LOCAL_FILE_HEADER &&
        signature !== ZIP_SIGNATURES.END_OF_CENTRAL_DIRECTORY
    ) {
        throw new ZipValidationError(
            "INVALID_ZIP_SIGNATURE",
            "File does not have a valid ZIP archive signature"
        );
    }

    return signature;
};

const findEocdOffset = (tailBuffer) => {
    for (let offset = tailBuffer.length - EOCD_MIN_LENGTH; offset >= 0; offset -= 1) {
        if (tailBuffer.readUInt32LE(offset) === ZIP_SIGNATURES.END_OF_CENTRAL_DIRECTORY) {
            return offset;
        }
    }
    return -1;
};

export const validateEocdTail = (tailBuffer, fileSize, tailStartOffset) => {
    const eocdRelativeOffset = findEocdOffset(tailBuffer);

    if (eocdRelativeOffset === -1) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "Missing End of Central Directory record in ZIP archive"
        );
    }

    const diskNumber = tailBuffer.readUInt16LE(eocdRelativeOffset + 4);
    const centralDirStartDisk = tailBuffer.readUInt16LE(eocdRelativeOffset + 6);
    const entriesOnThisDisk = tailBuffer.readUInt16LE(eocdRelativeOffset + 8);
    const totalEntries = tailBuffer.readUInt16LE(eocdRelativeOffset + 10);
    const centralDirSize = tailBuffer.readUInt32LE(eocdRelativeOffset + 12);
    const centralDirOffset = tailBuffer.readUInt32LE(eocdRelativeOffset + 16);
    const commentLength = tailBuffer.readUInt16LE(eocdRelativeOffset + 20);

    const eocdAbsoluteOffset = tailStartOffset + eocdRelativeOffset;

    if (eocdAbsoluteOffset + EOCD_MIN_LENGTH + commentLength !== fileSize) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "ZIP End of Central Directory length does not match archive size"
        );
    }

    if (
        diskNumber === 0xffff ||
        centralDirStartDisk === 0xffff ||
        entriesOnThisDisk === 0xffff ||
        totalEntries === 0xffff ||
        centralDirSize === 0xffffffff ||
        centralDirOffset === 0xffffffff
    ) {
        throw new ZipValidationError(
            "UNSUPPORTED_ZIP64_ARCHIVE",
            "ZIP64 archives are not supported for source ingestion"
        );
    }

    if (diskNumber !== 0 || centralDirStartDisk !== 0) {
        throw new ZipValidationError(
            "UNSUPPORTED_SPANNED_ARCHIVE",
            "Multi-disk ZIP archives are not supported"
        );
    }

    if (entriesOnThisDisk !== totalEntries) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "ZIP archive central directory entry count is inconsistent"
        );
    }

    if (totalEntries > SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT) {
        throw new ZipValidationError(
            "ENTRY_COUNT_LIMIT_EXCEEDED",
            `ZIP archive exceeds maximum allowed entry count of ${SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT}`,
            413
        );
    }

    if (totalEntries === 0) {
        if (centralDirSize !== 0 || centralDirOffset !== 0) {
            throw new ZipValidationError(
                "MALFORMED_ZIP_ARCHIVE",
                "Empty ZIP archive contains inconsistent central directory metadata"
            );
        }

        return {
            isEmpty: true,
            entryCount: 0,
            centralDirOffset,
            centralDirSize
        };
    }

    if (centralDirOffset + centralDirSize > eocdAbsoluteOffset) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "ZIP central directory bounds extend beyond archive record"
        );
    }

    if (centralDirSize === 0) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "Non-empty ZIP archive has an empty central directory"
        );
    }

    return {
        isEmpty: false,
        entryCount: totalEntries,
        centralDirOffset,
        centralDirSize
    };
};

export const validateZipBuffer = (buffer) => {
    if (!Buffer.isBuffer(buffer)) {
        throw new ZipValidationError(
            "INVALID_ARCHIVE_INPUT",
            "ZIP archive input must be a Buffer"
        );
    }

    validateZipSize(buffer.length);
    const headerSignature = validateZipSignatureBuffer(buffer.subarray(0, 4));

    const tailStartOffset = Math.max(0, buffer.length - EOCD_MAX_SEARCH_BYTES);
    const tailBuffer = buffer.subarray(tailStartOffset);
    const eocd = validateEocdTail(tailBuffer, buffer.length, tailStartOffset);

    if (
        headerSignature === ZIP_SIGNATURES.END_OF_CENTRAL_DIRECTORY &&
        !eocd.isEmpty
    ) {
        throw new ZipValidationError(
            "MALFORMED_ZIP_ARCHIVE",
            "Archive header indicates an empty ZIP but central directory contains entries"
        );
    }

    return {
        valid: true,
        compressedSizeBytes: buffer.length,
        isEmpty: eocd.isEmpty,
        entryCount: eocd.entryCount
    };
};

export const validateZipFile = async (zipFilePath) => {
    if (typeof zipFilePath !== "string" || zipFilePath.trim().length === 0 || zipFilePath.includes("\0")) {
        throw new ZipValidationError(
            "INVALID_ARCHIVE_PATH",
            "ZIP archive path must be a non-empty string without null bytes"
        );
    }

    let stats;
    try {
        stats = await fs.lstat(zipFilePath);
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new ZipValidationError(
                "ARCHIVE_NOT_FOUND",
                "ZIP archive file does not exist",
                404
            );
        }
        throw error;
    }

    if (stats.isSymbolicLink()) {
        throw new ZipValidationError(
            "SYMLINK_REJECTED",
            "Refusing to process a symbolic link as a ZIP archive"
        );
    }

    if (!stats.isFile()) {
        throw new ZipValidationError(
            "INVALID_ARCHIVE_FILE",
            "ZIP archive path must reference a regular file"
        );
    }

    validateZipSize(stats.size);

    const fileHandle = await fs.open(zipFilePath, "r");
    try {
        const headerBuffer = Buffer.alloc(4);
        const headerRead = await fileHandle.read(headerBuffer, 0, 4, 0);
        if (headerRead.bytesRead < 4) {
            throw new ZipValidationError(
                "MALFORMED_ZIP_ARCHIVE",
                "Unable to read complete ZIP archive header"
            );
        }

        const headerSignature = validateZipSignatureBuffer(headerBuffer);

        const tailLength = Math.min(stats.size, EOCD_MAX_SEARCH_BYTES);
        const tailStartOffset = stats.size - tailLength;
        const tailBuffer = Buffer.alloc(tailLength);
        const tailRead = await fileHandle.read(tailBuffer, 0, tailLength, tailStartOffset);
        if (tailRead.bytesRead < tailLength) {
            throw new ZipValidationError(
                "MALFORMED_ZIP_ARCHIVE",
                "Unable to read complete ZIP archive trailer"
            );
        }

        const eocd = validateEocdTail(tailBuffer, stats.size, tailStartOffset);

        if (
            headerSignature === ZIP_SIGNATURES.END_OF_CENTRAL_DIRECTORY &&
            !eocd.isEmpty
        ) {
            throw new ZipValidationError(
                "MALFORMED_ZIP_ARCHIVE",
                "Archive header indicates an empty ZIP but central directory contains entries"
            );
        }

        return {
            valid: true,
            compressedSizeBytes: stats.size,
            isEmpty: eocd.isEmpty,
            entryCount: eocd.entryCount
        };
    } finally {
        await fileHandle.close();
    }
};
