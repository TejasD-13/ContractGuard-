import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";

import {
    SOURCE_TEMP_STORAGE,
    SOURCE_UPLOAD_CONFIG
} from "../config/sourceIngestionConfig.js";
import {
    cleanupTempDirectory,
    createTempDirectory
} from "../utils/source/tempStorage.js";

/**
 * Error class for source ZIP upload validation failures.
 * Note: This middleware only receives and isolates uploaded ZIP files on disk.
 * Magic-byte verification, safe extraction, and archive security checks belong
 * to the dedicated source-ingestion extractor module.
 */
export class SourceUploadError extends Error {
    constructor(code, message, statusCode = 400) {
        super(message);
        this.name = "SourceUploadError";
        this.code = code;
        this.statusCode = statusCode;
    }
}

const zipFileFilter = (req, file, cb) => {
    const extension = path.extname(file.originalname || "").toLowerCase();

    if (!SOURCE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.includes(extension)) {
        return cb(
            new SourceUploadError(
                "INVALID_FILE_EXTENSION",
                "Only ZIP archives (.zip) are allowed for source code uploads"
            ),
            false
        );
    }

    if (!SOURCE_UPLOAD_CONFIG.ALLOWED_MIME_TYPES.includes(file.mimetype)) {
        return cb(
            new SourceUploadError(
                "INVALID_FILE_MIME_TYPE",
                "Unsupported ZIP archive MIME type"
            ),
            false
        );
    }

    return cb(null, true);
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

const createZipStorage = (options, requestStateMap) => {
    return multer.diskStorage({
        destination: (req, file, cb) => {
            const state = requestStateMap.get(req);

            if (!state || state.settled) {
                return cb(
                    new SourceUploadError(
                        "UPLOAD_ABORTED",
                        "Upload ended before temporary storage was prepared"
                    )
                );
            }

            if (state.dirPath) {
                return cb(null, state.dirPath);
            }

            if (!state.dirPromise) {
                state.dirPromise = createTempDirectory({
                    root: options.root,
                    prefix: "cg-zip-"
                }).then(async (dirPath) => {
                    if (state.settled) {
                        const abortedError = new SourceUploadError(
                            "UPLOAD_ABORTED",
                            "Upload ended before temporary storage was ready"
                        );

                        try {
                            await cleanupTempDirectory(dirPath, { root: options.root });
                        } catch (cleanupError) {
                            console.error(
                                "Failed to clean up late-created source upload directory:",
                                cleanupError
                            );
                            state.lateCleanupError = cleanupError;
                            attachCleanupError(abortedError, cleanupError);
                        }

                        throw abortedError;
                    }

                    state.dirPath = dirPath;
                    req.sourceUploadDir = dirPath;
                    return dirPath;
                });
            }

            state.dirPromise
                .then((dirPath) => cb(null, dirPath))
                .catch((error) => cb(error));
        },

        filename: (req, file, cb) => {
            const safeName = `${crypto.randomBytes(16).toString("hex")}.zip`;
            cb(null, safeName);
        }
    });
};

export const cleanupUploadedSource = async (req, options = {}) => {
    const uploadDir = req?.sourceUploadDir;

    if (!uploadDir) {
        return { cleaned: false, existed: false, path: null };
    }

    const result = await cleanupTempDirectory(uploadDir, { root: options.root });
    req.sourceUploadDir = null;
    return result;
};

export const createSourceZipUploadMiddleware = (options = {}) => {
    const requestStateMap = new WeakMap();

    const upload = multer({
        storage: createZipStorage(options, requestStateMap),
        fileFilter: zipFileFilter,
        limits: {
            fileSize: SOURCE_UPLOAD_CONFIG.MAX_FILE_SIZE_BYTES,
            files: SOURCE_UPLOAD_CONFIG.MAX_FILES
        }
    }).single(SOURCE_UPLOAD_CONFIG.FIELD_NAME);

    return (req, res, next) => {
        const state = {
            settled: false,
            dirPromise: null,
            dirPath: null,
            lateCleanupError: null
        };
        requestStateMap.set(req, state);

        const cleanupAfterFailure = async (primaryError) => {
            if (state.dirPromise) {
                try {
                    await state.dirPromise;
                } catch (dirError) {
                    const lateCleanupError = state.lateCleanupError || dirError?.cleanupError;
                    if (lateCleanupError) {
                        attachCleanupError(primaryError, lateCleanupError);
                    }
                }
            }

            try {
                await cleanupUploadedSource(req, options);
            } catch (cleanupError) {
                console.error(
                    "Failed to clean up rejected source ZIP upload:",
                    cleanupError
                );
                if (!primaryError?.cleanupError) {
                    attachCleanupError(primaryError, cleanupError);
                }
            } finally {
                requestStateMap.delete(req);
            }
        };

        upload(req, res, async (error) => {
            state.settled = true;

            if (error) {
                await cleanupAfterFailure(error);
                return next(error);
            }

            if (req.file?.path && process.platform !== "win32") {
                try {
                    await fs.chmod(req.file.path, SOURCE_TEMP_STORAGE.FILE_MODE);
                } catch (chmodError) {
                    await cleanupAfterFailure(chmodError);
                    return next(chmodError);
                }
            }

            requestStateMap.delete(req);
            return next();
        });
    };
};

export const uploadSourceZip = createSourceZipUploadMiddleware();
