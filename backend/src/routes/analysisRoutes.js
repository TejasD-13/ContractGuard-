import express from "express";

import protect from "../middleware/authMiddleware.js";
import projectAccess from "../middleware/projectAccess.js";
import { createAnalysisController } from "../controllers/analysisController.js";

export const createAnalysisRouter = ({ executionManager } = {}) => {
    const router = express.Router({ mergeParams: true });
    const controller = createAnalysisController({ executionManager });

    router.use(protect);
    router.use(projectAccess);

    router.post("/", controller.startAnalysis);
    router.get("/", controller.getAnalysisHistory);
    router.get("/:analysisId/findings", controller.getAnalysisFindings);
    router.get("/:analysisId", controller.getAnalysisById);
    router.delete("/:analysisId", controller.cancelAnalysis);

    return router;
};

const analysisRoutes = createAnalysisRouter();

export default analysisRoutes;
