import express from "express";
import protect from "../middleware/authMiddleware.js";
import validate from "../middleware/validate.js";
import { createProjectSchema, updateProjectSchema } from "../validators/projectValidator.js ";

import { createProject, getProjects, getProjectById, deleteProject, updateProject } from "../controllers/projectController.js";

const router = express.Router();

router.use(protect);

router.post("/", validate(createProjectSchema), createProject);

router.get("/", getProjects);
router.get("/:id", getProjectById);

router.put("/:id", validate(updateProjectSchema), updateProject);

router.delete("/:id", deleteProject);

export default router;
