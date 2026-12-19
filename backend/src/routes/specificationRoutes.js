import express from "express";

import protect from "../middleware/authMiddleware.js";
import projectAccess from "../middleware/projectAccess.js";
import { uploadSpecification } from "../middleware/uploadMiddleware.js";
import validate from "../middleware/validate.js";

import {
    uploadSpecificationSchema
} from "../validators/specificationValidator.js";

import {
    uploadSpecificationFile,
    getSpecifications,
    getSpecificationById,
    getRawSpecification,
    deleteSpecification
} from "../controllers/specificationController.js";

const router = express.Router({ mergeParams: true });

// Authentication and project ownership
router.use(protect);
router.use(projectAccess);

// Upload specification
router.post(
    "/",
    uploadSpecification,
    validate(uploadSpecificationSchema),
    uploadSpecificationFile
);

// Get all specifications
router.get("/", getSpecifications);

// Get one specification
router.get("/:specId", getSpecificationById);

// Get full OpenAPI document
router.get("/:specId/raw", getRawSpecification);

// Delete specification
router.delete("/:specId", deleteSpecification);

export default router;