import express from "express";
import multer from "multer";

import protect from "../middleware/authMiddleware.js";
import projectAccess from "../middleware/projectAccess.js";
import { uploadSourceZip } from "../middleware/sourceUploadMiddleware.js";
import {
    deleteSourceArtifact,
    getSourceArtifactById,
    getSourceArtifacts,
    uploadSourceCode
} from "../controllers/sourceCodeController.js";

const router = express.Router({ mergeParams: true });

// Return HTTP 413 for LIMIT_FILE_SIZE on /source-code only, keeping
// the existing global 400 response for specification uploads intact.
const handleSourceZipUpload = (req, res, next) => {
    uploadSourceZip(req, res, (error) => {
        if (!error) {
            return next();
        }

        if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({
                success: false,
                code: "COMPRESSED_SIZE_LIMIT_EXCEEDED",
                message: "ZIP archive exceeds maximum allowed compressed size"
            });
        }

        return next(error);
    });
};

// Authentication and project ownership
router.use(protect);
router.use(projectAccess);

// Upload and ingest source code ZIP archive
router.post("/", handleSourceZipUpload, uploadSourceCode);

// List source code artifacts for the project
router.get("/", getSourceArtifacts);

// Get a single source code artifact (includes normalized relative file list)
router.get("/:artifactId", getSourceArtifactById);

// Soft-delete source code artifact and remove stored archive
router.delete("/:artifactId", deleteSourceArtifact);

export default router;
