import mongoose from "mongoose";
import path from "path";

import Specification from "../models/Specification.js";
import {
    parseAndValidateSpecification
} from "../services/specificationService.js";

// Upload specification
export const uploadSpecificationFile = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Please upload a specification file"
            });
        }

        const version = req.body.version?.trim();

        if (!version) {
            return res.status(400).json({
                success: false,
                message: "Specification version is required"
            });
        }

        // Determine format using the file extension
        const extension = path.extname(req.file.originalname).toLowerCase();

        let format;

        if (extension === ".json") {
            format = "json";
        } else if (extension === ".yaml" || extension === ".yml") {
            format = "yaml";
        } else {
            return res.status(400).json({
                success: false,
                message: "Only JSON and YAML files are supported"
            });
        }

        // Parse and validate OpenAPI specification
        const { parsed, metadata } =
            await parseAndValidateSpecification(req.file.buffer, format);

        // Save specification
        const specification = await Specification.create({
            project: req.project._id,
            version,
            fileName: req.file.originalname,
            format,
            specification: parsed,
            openApiVersion: metadata.openApiVersion,
            title: metadata.title,
            specVersion: metadata.specVersion,
            uploadedBy: req.user._id,
            fileSize: req.file.size
        });

        return res.status(201).json({
            success: true,
            message: "Specification uploaded successfully",
            data: specification
        });

    } catch (error) {
        console.error("Upload specification error:", error);

        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "This specification version already exists in the project"
            });
        }

        if (
            error.message?.includes("Invalid") ||
            error.message?.includes("OpenAPI") ||
            error.message?.includes("required")
        ) {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        return res.status(500).json({
            success: false,
            message: "Failed to upload specification"
        });
    }
};


// Get all specifications of the current project
export const getSpecifications = async (req, res) => {
    try {
        const specifications = await Specification.find({
            project: req.project._id,
            isActive: true
        })
            .select("-specification")
            .sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            count: specifications.length,
            data: specifications
        });

    } catch (error) {
        console.error("Get specifications error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch specifications"
        });
    }
};


// Get one specification by ID
export const getSpecificationById = async (req, res) => {
    try {
        const { specId } = req.params;

        if (!mongoose.isValidObjectId(specId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid specification ID"
            });
        }

        const specification = await Specification.findOne({
            _id: specId,
            project: req.project._id,
            isActive: true
        }).select("-specification");

        if (!specification) {
            return res.status(404).json({
                success: false,
                message: "Specification not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: specification
        });

    } catch (error) {
        console.error("Get specification error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch specification"
        });
    }
};


// Get the complete raw OpenAPI specification
export const getRawSpecification = async (req, res) => {
    try {
        const { specId } = req.params;

        if (!mongoose.isValidObjectId(specId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid specification ID"
            });
        }

        const specification = await Specification.findOne({
            _id: specId,
            project: req.project._id,
            isActive: true
        });

        if (!specification) {
            return res.status(404).json({
                success: false,
                message: "Specification not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: specification.specification
        });

    } catch (error) {
        console.error("Get raw specification error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch raw specification"
        });
    }
};


// Soft-delete a specification
export const deleteSpecification = async (req, res) => {
    try {
        const { specId } = req.params;

        if (!mongoose.isValidObjectId(specId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid specification ID"
            });
        }

        const specification = await Specification.findOneAndUpdate(
            {
                _id: specId,
                project: req.project._id,
                isActive: true
            },
            {
                $set: { isActive: false }
            },
            {
                returnDocument: "after"
            }
        );

        if (!specification) {
            return res.status(404).json({
                success: false,
                message: "Specification not found"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Specification deleted successfully"
        });

    } catch (error) {
        console.error("Delete specification error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to delete specification"
        });
    }
};