import mongoose from "mongoose";
import Project from "../models/Project.js";
import { defaultAnalysisExecutionManager } from "../services/analysis/analysisExecutionManager.js";

// CREATE PROJECT
export const createProject = async (req, res) => {
    try {
        const { name, description } = req.body;

        const project = await Project.create({
            name,
            description,
            owner: req.user._id
        });

        return res.status(201).json({
            success: true,
            message: "Project created successfully",
            project
        });

    } catch (error) {
        console.error("Create project error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to create project"
        });
    }
};


// GET ALL PROJECTS
export const getProjects = async (req, res) => {
    try {
        const projects = await Project.find({
            owner: req.user._id
        }).sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            count: projects.length,
            projects
        });

    } catch (error) {
        console.error("Get projects error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch projects"
        });
    }
};


// GET SINGLE PROJECT
export const getProjectById = async (req, res) => {
    try {
        const { id } = req.params;

        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid project ID"
            });
        }

        const project = await Project.findOne({
            _id: id,
            owner: req.user._id
        });

        if (!project) {
            return res.status(404).json({
                success: false,
                message: "Project not found"
            });
        }

        try {
            await defaultAnalysisExecutionManager.cancelProjectRuns(project._id);
        } catch (cancelError) {
            console.error("Failed to cancel active project analyses during project deletion:", cancelError);
        }

        return res.status(200).json({
            success: true,
            project
        });

    } catch (error) {
        console.error("Get project error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch project"
        });
    }
};


// UPDATE PROJECT
export const updateProject = async (req, res) => {
    try {
        const { id } = req.params;

        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid project ID"
            });
        }

        const project = await Project.findOneAndUpdate(
            {
                _id: id,
                owner: req.user._id
            },
            {
                $set: req.body
            },
            {
                returnDocument: "after",
                runValidators: true
            }
        );

        if (!project) {
            return res.status(404).json({
                success: false,
                message: "Project not found"
            });
        }

        try {
            await defaultAnalysisExecutionManager.cancelProjectRuns(project._id);
        } catch (cancelError) {
            console.error("Failed to cancel active project analyses during project deletion:", cancelError);
        }

        return res.status(200).json({
            success: true,
            message: "Project updated successfully",
            project
        });

    } catch (error) {
        console.error("Update project error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to update project"
        });
    }
};


// DELETE PROJECT
export const deleteProject = async (req, res) => {
    try {
        const { id } = req.params;

        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid project ID"
            });
        }

        const project = await Project.findOneAndDelete({
            _id: id,
            owner: req.user._id
        });

        if (!project) {
            return res.status(404).json({
                success: false,
                message: "Project not found"
            });
        }

        try {
            await defaultAnalysisExecutionManager.cancelProjectRuns(project._id);
        } catch (cancelError) {
            console.error("Failed to cancel active project analyses during project deletion:", cancelError);
        }

        return res.status(200).json({
            success: true,
            message: "Project deleted successfully"
        });

    } catch (error) {
        console.error("Delete project error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to delete project"
        });
    }
};