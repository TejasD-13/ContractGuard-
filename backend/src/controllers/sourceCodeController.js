import path from "node:path";
import mongoose from "mongoose";

import SourceArtifact, { serializeSourceArtifact } from "../models/SourceArtifact.js";
import { cleanupUploadedSource } from "../middleware/sourceUploadMiddleware.js";
import { ZipExtractionError, extractZipArchive } from "../services/sourceIngestion/zipExtractor.js";
import { ZipValidationError } from "../services/sourceIngestion/zipValidator.js";
import {
    SourceStorageError,
    computeFileSha256,
    deleteStoredArchive,
    storeValidatedArchive,
    summarizeSourceFiles
} from "../services/sourceIngestion/sourceStorageService.js";
import { TempStorageError } from "../utils/source/tempStorage.js";
import { uploadSourceCodeSchema } from "../validators/sourceCodeValidator.js";

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/g;

const sanitizeOriginalFileName = (rawName) => {
    if (typeof rawName !== "string") {
        return "source.zip";
    }

    const baseName = path.basename(rawName.replace(/\\/g, "/"))
        .replace(CONTROL_CHAR_PATTERN, "")
        .trim();

    if (!baseName) {
        return "source.zip";
    }

    return baseName.slice(0, 255);
};

const deriveDefaultLabel = (originalFileName) => {
    const ext = path.extname(originalFileName);
    const stem = ext ? originalFileName.slice(0, -ext.length) : originalFileName;
    const cleaned = stem.trim();
    return (cleaned || "source-archive").slice(0, 100);
};

const sendKnownError = (res, error) => {
    if (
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

    if (error?.code === 11000) {
        return res.status(409).json({
            success: false,
            code: "DUPLICATE_SOURCE_VERSION",
            message: "A source code artifact with this label and version already exists in the project"
        });
    }

    if (error?.name === "ValidationError") {
        return res.status(400).json({
            success: false,
            code: "VALIDATION_ERROR",
            message: error.message
        });
    }

    return null;
};

const cleanupBeforeResponse = async (req) => {
    try {
        await cleanupUploadedSource(req);
    } catch (cleanupError) {
        console.error(
            "Failed to clean up temporary source upload directory:",
            cleanupError
        );
    }
};

// POST /api/projects/:projectId/source-code
export const uploadSourceCode = async (req, res) => {
    let storedRef = null;

    try {
        if (!req.file || !req.sourceUploadDir) {
            await cleanupBeforeResponse(req);
            return res.status(400).json({
                success: false,
                code: "MISSING_FILE",
                message: "Please upload a source code ZIP archive"
            });
        }

        const validation = uploadSourceCodeSchema.safeParse(req.body || {});
        if (!validation.success) {
            await cleanupBeforeResponse(req);
            return res.status(400).json({
                success: false,
                code: "VALIDATION_ERROR",
                message: "Validation failed",
                errors: validation.error.issues.map((issue) => ({
                    field: issue.path.join("."),
                    message: issue.message
                }))
            });
        }

        const originalFileName = sanitizeOriginalFileName(req.file.originalname);
        const label = validation.data.label || validation.data.name || deriveDefaultLabel(originalFileName);
        const version = validation.data.version;

        const archiveSha256 = await computeFileSha256(req.file.path);

        const extraction = await extractZipArchive({
            zipFilePath: req.file.path,
            destinationDir: req.sourceUploadDir,
            cleanupOnFailure: true
        });

        if (extraction.extractedFileCount === 0) {
            await cleanupBeforeResponse(req);
            return res.status(400).json({
                success: false,
                code: "EMPTY_ARCHIVE_NOT_ALLOWED",
                message: "ZIP archive must contain at least one file"
            });
        }

        const { sourceFileCount, languageSummary } = summarizeSourceFiles(
            extraction.extractedFiles
        );

        storedRef = await storeValidatedArchive({
            zipFilePath: req.file.path,
            projectId: req.project._id,
            uploadedBy: req.user._id,
            archiveSha256,
            originalFileName,
            compressedSizeBytes: req.file.size
        });

        const artifactPayload = {
            project: req.project._id,
            sourceType: "ZIP_UPLOAD",
            status: "READY",
            label,
            originalFileName,
            compressedSizeBytes: req.file.size,
            archiveSha256,
            extractedFileCount: extraction.extractedFileCount,
            extractedDirectoryCount: extraction.extractedDirectoryCount,
            totalExtractedBytes: extraction.totalExtractedBytes,
            sourceFileCount,
            languageSummary,
            extractedFiles: extraction.extractedFiles,
            storage: storedRef,
            uploadedBy: req.user._id
        };

        if (version !== undefined) {
            artifactPayload.version = version;
        }

        const artifact = await SourceArtifact.create(artifactPayload);

        try {
            await cleanupUploadedSource(req);
        } catch (cleanupError) {
            console.error(
                "Failed to clean up temporary source upload directory:",
                cleanupError
            );
        }

        return res.status(201).json({
            success: true,
            message: "Source code archive ingested successfully",
            data: serializeSourceArtifact(artifact, { includeFiles: true })
        });
    } catch (error) {
        if (storedRef) {
            try {
                await deleteStoredArchive(storedRef);
            } catch (rollbackError) {
                console.error(
                    "Failed to roll back stored source archive after DB error:",
                    rollbackError
                );
            }
        }

        try {
            await cleanupUploadedSource(req);
        } catch (cleanupError) {
            console.error(
                "Failed to clean up temporary source upload directory:",
                cleanupError
            );
        }

        const knownResponse = sendKnownError(res, error);
        if (knownResponse) {
            return knownResponse;
        }

        console.error("Upload source code error:", error);
        return res.status(500).json({
            success: false,
            code: "SOURCE_INGESTION_FAILED",
            message: "Failed to ingest source code archive"
        });
    } finally {
        try {
            await cleanupUploadedSource(req);
        } catch (cleanupError) {
            console.error(
                "Failed to clean up temporary source upload directory:",
                cleanupError
            );
        }
    }
};

// GET /api/projects/:projectId/source-code
export const getSourceArtifacts = async (req, res) => {
    try {
        const artifacts = await SourceArtifact.find({
            project: req.project._id,
            isActive: true
        })
            .select("-extractedFiles -storage")
            .sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            count: artifacts.length,
            data: artifacts.map((artifact) => serializeSourceArtifact(artifact))
        });
    } catch (error) {
        console.error("Get source artifacts error:", error);
        return res.status(500).json({
            success: false,
            code: "SOURCE_FETCH_FAILED",
            message: "Failed to fetch source code artifacts"
        });
    }
};

// GET /api/projects/:projectId/source-code/:artifactId
export const getSourceArtifactById = async (req, res) => {
    try {
        const { artifactId } = req.params;

        if (!mongoose.isValidObjectId(artifactId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ARTIFACT_ID",
                message: "Invalid source artifact ID"
            });
        }

        const artifact = await SourceArtifact.findOne({
            _id: artifactId,
            project: req.project._id,
            isActive: true
        }).select("+extractedFiles -storage");

        if (!artifact) {
            return res.status(404).json({
                success: false,
                code: "ARTIFACT_NOT_FOUND",
                message: "Source code artifact not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: serializeSourceArtifact(artifact, { includeFiles: true })
        });
    } catch (error) {
        console.error("Get source artifact error:", error);
        return res.status(500).json({
            success: false,
            code: "SOURCE_FETCH_FAILED",
            message: "Failed to fetch source code artifact"
        });
    }
};

// DELETE /api/projects/:projectId/source-code/:artifactId
export const deleteSourceArtifact = async (req, res) => {
    try {
        const { artifactId } = req.params;

        if (!mongoose.isValidObjectId(artifactId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ARTIFACT_ID",
                message: "Invalid source artifact ID"
            });
        }

        // Atomically claim the artifact for deletion so concurrent DELETE
        // requests cannot race on the same GridFS archive.
        const claimedArtifact = await SourceArtifact.findOneAndUpdate(
            {
                _id: artifactId,
                project: req.project._id,
                isActive: true,
                status: { $in: ["READY", "FAILED"] }
            },
            {
                $set: { status: "DELETING" }
            },
            {
                returnDocument: "before"
            }
        ).select("+storage");

        if (!claimedArtifact) {
            const existing = await SourceArtifact.findOne({
                _id: artifactId,
                project: req.project._id,
                isActive: true
            }).select("status");

            if (existing?.status === "DELETING") {
                return res.status(409).json({
                    success: false,
                    code: "DELETE_IN_PROGRESS",
                    message: "Source code artifact deletion is already in progress"
                });
            }

            return res.status(404).json({
                success: false,
                code: "ARTIFACT_NOT_FOUND",
                message: "Source code artifact not found"
            });
        }

        const previousStatus = claimedArtifact.status || "READY";

        // Delete the stored GridFS archive before marking the artifact DELETED.
        if (claimedArtifact.storage) {
            try {
                await deleteStoredArchive(claimedArtifact.storage);
            } catch (storageError) {
                console.error(
                    "Failed to delete stored GridFS archive during artifact deletion:",
                    storageError
                );

                // Revert status so the artifact remains active, visible, and
                // retryable rather than leaving an inaccessible GridFS blob.
                try {
                    await SourceArtifact.findOneAndUpdate(
                        {
                            _id: claimedArtifact._id,
                            project: req.project._id,
                            isActive: true,
                            status: "DELETING"
                        },
                        {
                            $set: { status: previousStatus }
                        }
                    );
                } catch (revertError) {
                    console.error(
                        "Failed to revert source artifact status after GridFS deletion error:",
                        revertError
                    );
                }

                return res.status(storageError.statusCode || 500).json({
                    success: false,
                    code: storageError.code || "ARCHIVE_DELETE_FAILED",
                    message: "Failed to delete stored source code archive; artifact remains active for retry"
                });
            }
        }

        // Only mark soft-deleted once GridFS cleanup has succeeded.
        let finalizedArtifact;
        try {
            finalizedArtifact = await SourceArtifact.findOneAndUpdate(
                {
                    _id: claimedArtifact._id,
                    project: req.project._id,
                    isActive: true,
                    status: "DELETING"
                },
                {
                    $set: {
                        isActive: false,
                        status: "DELETED"
                    }
                },
                {
                    returnDocument: "after"
                }
            );
        } catch (finalizeError) {
            console.error(
                "Failed to finalize source artifact deletion after GridFS cleanup:",
                finalizeError
            );
            try {
                await SourceArtifact.findOneAndUpdate(
                    {
                        _id: claimedArtifact._id,
                        project: req.project._id,
                        isActive: true,
                        status: "DELETING"
                    },
                    {
                        $set: { status: "FAILED" }
                    }
                );
            } catch (markFailedError) {
                console.error(
                    "Failed to mark source artifact FAILED for deletion retry:",
                    markFailedError
                );
            }
            return res.status(500).json({
                success: false,
                code: "SOURCE_DELETE_FAILED",
                message: "Stored archive was removed, but finalizing artifact deletion failed"
            });
        }

        if (!finalizedArtifact) {
            return res.status(500).json({
                success: false,
                code: "SOURCE_DELETE_FAILED",
                message: "Stored archive was removed, but finalizing artifact deletion failed"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Source code artifact deleted successfully"
        });
    } catch (error) {
        console.error("Delete source artifact error:", error);
        return res.status(500).json({
            success: false,
            code: "SOURCE_DELETE_FAILED",
            message: "Failed to delete source code artifact"
        });
    }
};
