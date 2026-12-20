import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const BACKEND_ROOT = path.resolve(__dirname, "..", "..");
export const REPOSITORY_ROOT = path.resolve(BACKEND_ROOT, "..");

export const SOURCE_INGESTION_LIMITS = Object.freeze({
    // Maximum allowed size of an uploaded compressed ZIP archive (25 MB)
    MAX_COMPRESSED_ZIP_BYTES: 25 * 1024 * 1024,

    // Maximum allowed cumulative uncompressed size across all archive entries (100 MB)
    MAX_EXTRACTED_TOTAL_BYTES: 100 * 1024 * 1024,

    // Maximum allowed uncompressed size for any single extracted file (2 MB)
    MAX_EXTRACTED_FILE_BYTES: 2 * 1024 * 1024,

    // Maximum allowed number of entries (files + directories) in an archive
    MAX_ARCHIVE_ENTRY_COUNT: 5000,

    // Maximum allowed directory nesting depth inside an archive
    MAX_DIRECTORY_DEPTH: 16,

    // Maximum allowed uncompressed-to-compressed ratio per entry (zip-bomb guard)
    MAX_COMPRESSION_RATIO: 50
});

export const SOURCE_TEMP_STORAGE = Object.freeze({
    ROOT_DIR_NAME: "contractguard-source-ingestion",
    DIR_PREFIX: "cg-src-",
    DIR_MODE: 0o700,
    FILE_MODE: 0o600,
    RANDOM_BYTES_LENGTH: 24,
    DEFAULT_ROOT_DIR: path.join(os.tmpdir(), "contractguard-source-ingestion")
});

export const SOURCE_UPLOAD_CONFIG = Object.freeze({
    FIELD_NAME: "file",
    ALLOWED_EXTENSIONS: Object.freeze([".zip"]),
    ALLOWED_MIME_TYPES: Object.freeze([
        "application/zip",
        "application/x-zip-compressed",
        "application/octet-stream"
    ]),
    MAX_FILES: 1,
    MAX_FILE_SIZE_BYTES: SOURCE_INGESTION_LIMITS.MAX_COMPRESSED_ZIP_BYTES
});
