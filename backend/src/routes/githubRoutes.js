import express from "express";

import protect from "../middleware/authMiddleware.js";
import projectAccess from "../middleware/projectAccess.js";
import {
    connectGitHub,
    disconnectGitHub,
    getGitHubStatus,
    importFromGitHub,
    listAccessibleRepositories,
    listRepositoryBranches
} from "../controllers/githubController.js";

const router = express.Router({ mergeParams: true });

router.use(protect);
router.use(projectAccess);

router.get("/status", getGitHubStatus);
router.post("/connect", connectGitHub);
router.delete("/disconnect", disconnectGitHub);
router.get("/repositories", listAccessibleRepositories);
router.get("/repositories/:owner/:repo/branches", listRepositoryBranches);
router.post("/import", importFromGitHub);

export default router;
