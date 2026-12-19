import express from "express";

import protect from "../middleware/authMiddleware.js";
import projectAccess from "../middleware/projectAccess.js";

import {
    createComparison,
    getComparisonHistory,
    getComparisonById,
    analyzeComparisonImpact
} from "../controllers/comparisonController.js";

const router = express.Router({ mergeParams: true });

router.use(protect);
router.use(projectAccess);

// Create comparison
router.post("/", createComparison);

// Get comparison history
router.get("/", getComparisonHistory);

router.get("/:comparisonId/impact", analyzeComparisonImpact);
// Get individual comparison report
router.get("/:comparisonId", getComparisonById);


export default router;