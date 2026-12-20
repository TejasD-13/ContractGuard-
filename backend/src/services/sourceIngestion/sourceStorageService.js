import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import mongoose from "mongoose";

import {
    EXTENSION_LANGUAGE_MAP,
    IGNORED_DIRECTORY_SET
} from "../../config/sourceFileRules.js";

export const SOURCE_GRIDFS_BUCKET = "sourceArchives";

export class SourceStorageError extends Error {
    constructor(code, message, statusCode = 500, options = {}) {
        super(message);
        this.name = "SourceStorageError";
        this.code = code;
        this.statusCode = statusCode;
        if (options.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}

const getGridFsBucket = () => {
    const db = mongoose.connection?.db;
    if (!db) {
        throw new SourceStorageError(
            "STORAGE_UNAVAILABLE",
            "Source archive storage is currently unavailable",
            503
        );
    }

    return new mongoose.mongo.GridFSBucket(db, {
        bucketName: SOURCE_GRIDFS_BUCKET
    });
};

export const summarizeSourceFiles = (relativeFilePaths) => {
    const languageSummary = {
        js: 0,
        jsx: 0,
        ts: 0,
        tsx: 0,
        mjs: 0,
        cjs: 0
    };

    let sourceFileCount = 0;

    if (!Array.isArray(relativeFilePaths)) {
        return { sourceFileCount, languageSummary };
    }

    for (const relPath of relativeFilePaths) {
        if (typeof relPath !== "string") {
            continue;
        }

        const segments = relPath.split("/");
        const parentSegments = segments.slice(0, -1);

        if (parentSegments.some((segment) => IGNORED_DIRECTORY_SET.has(segment.toLowerCase()))) {
            continue;
        }

        const extension = path.posix.extname(relPath).toLowerCase();
        const languageKey = EXTENSION_LANGUAGE_MAP[extension];

        if (languageKey) {
            languageSummary[languageKey] += 1;
            sourceFileCount += 1;
        }
    }

    return { sourceFileCount, languageSummary };
};

export const computeFileSha256 = async (filePath) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);

    await pipeline(stream, async function* (source) {
        for await (const chunk of source) {
            hash.update(chunk);
        }
    });

    return hash.digest("hex");
};

export const storeValidatedArchive = async ({
    zipFilePath,
    projectId,
    uploadedBy,
    archiveSha256,
    originalFileName,
    compressedSizeBytes
}) => {
    const bucket = getGridFsBucket();
    const opaqueFileName = `${crypto.randomBytes(16).toString("hex")}.zip`;

    const uploadStream = bucket.openUploadStream(opaqueFileName, {
        contentType: "application/zip",
        metadata: {
            projectId: String(projectId),
            uploadedBy: String(uploadedBy),
            archiveSha256,
            originalFileName,
            compressedSizeBytes
        }
    });

    const readStream = fs.createReadStream(zipFilePath);

    try {
        await pipeline(readStream, uploadStream);

        return {
            backend: "GRIDFS",
            key: String(uploadStream.id)
        };
    } catch (error) {
        let rollbackError = null;
        const db = mongoose.connection?.db;
        const fileId = uploadStream.id;

        if (!uploadStream.destroyed) {
            uploadStream.destroy();
        }

        if (fileId) {
            // Try standard GridFS delete first in case the files document was finalized.
            try {
                await bucket.delete(fileId);
            } catch (deleteError) {
                const isNotFound =
                    deleteError?.code === "ENOENT" ||
                    deleteError?.message?.includes("File not found");

                if (!isNotFound) {
                    rollbackError = deleteError;
                    console.error(
                        "Failed to roll back GridFS files entry after streaming error:",
                        deleteError
                    );
                }
            }

            // Always remove any partial chunks written for this specific upload ID
            // even when the files document was never finalized.
            if (db) {
                try {
                    await db
                        .collection(`${SOURCE_GRIDFS_BUCKET}.chunks`)
                        .deleteMany({ files_id: fileId });
                } catch (chunkCleanupError) {
                    rollbackError = rollbackError || chunkCleanupError;
                    console.error(
                        "Failed to clean up partial GridFS chunks after streaming error:",
                        chunkCleanupError
                    );
                }
            }
        }

        const storageError = new SourceStorageError(
            "ARCHIVE_STORAGE_FAILED",
            "Failed to persist validated source code archive",
            500,
            { cause: error }
        );

        if (rollbackError) {
            storageError.cleanupError = rollbackError;
        }

        throw storageError;
    }
};

export const deleteStoredArchive = async (storageRef) => {
    if (!storageRef || storageRef.backend !== "GRIDFS" || !storageRef.key) {
        return { deleted: false };
    }

    if (!mongoose.isValidObjectId(storageRef.key)) {
        throw new SourceStorageError(
            "INVALID_STORAGE_KEY",
            "Invalid stored archive identifier",
            500
        );
    }

    const bucket = getGridFsBucket();
    const fileId = new mongoose.Types.ObjectId(storageRef.key);

    try {
        await bucket.delete(fileId);
        return { deleted: true };
    } catch (error) {
        if (error?.message?.includes("File not found")) {
            return { deleted: false };
        }
        throw new SourceStorageError(
            "ARCHIVE_DELETE_FAILED",
            "Failed to delete stored source code archive",
            500,
            { cause: error }
        );
    }
};

export const openStoredArchiveStream = (storageRef) => {
    if (!storageRef || storageRef.backend !== "GRIDFS" || !mongoose.isValidObjectId(storageRef.key)) {
        throw new SourceStorageError(
            "INVALID_STORAGE_KEY",
            "Invalid stored archive identifier",
            500
        );
    }

    const bucket = getGridFsBucket();
    const fileId = new mongoose.Types.ObjectId(storageRef.key);
    return bucket.openDownloadStream(fileId);
};
