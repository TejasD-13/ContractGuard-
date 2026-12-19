import mongoose from "mongoose";
import Project from "../models/Project.js";
import { success } from "zod";

const projectAccess = async (req, res, next) => {
    try {
        const projectId = req.params.projectId;

        if(!mongoose.isValidObjectId(projectId)){
            return res.status(400).json({
                success: false,
                message: "Invalid project ID"
            });
        }

        const project = await Project.findOne({
            _id: projectId,
            owner: req.user._id
        });

        if (!project) {
            return res.status(404).json({
                success: false,
                message: "Project not found"
            });
        }

        req.project = project;

        next();

    } catch (error) {
         console.error("Project access error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to verify project access"
        });
    }
}

export default projectAccess;