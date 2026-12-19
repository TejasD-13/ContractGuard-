import mongoose from "mongoose";

import Specification from "../models/Specification.js";
import Comparison from "../models/Comparison.js";

import {
    compareSpecifications as runComparison
} from "../services/comparisonEngine.js";

import Consumer from "../models/Consumer.js";

import {
    analyzeConsumerImpact
} from "../services/impactAnalysisService.js";

import {
    generateMigrationSuggestions
} from "../services/migrationSuggestionService.js";


// Compare two specifications
export const createComparison = async (req, res) => {

    try {

        const { oldSpecificationId, newSpecificationId } = req.body;

        const projectId = req.project._id;

        // 1. Validate input
        if (!oldSpecificationId || !newSpecificationId) {

            return res.status(400).json({
                success: false,
                message: "Both old and new specification IDs are required"
            });

        }

        // 2. Validate MongoDB ObjectIds
        if (
            !mongoose.Types.ObjectId.isValid(oldSpecificationId) ||
            !mongoose.Types.ObjectId.isValid(newSpecificationId)
        ) {

            return res.status(400).json({
                success: false,
                message: "Invalid specification ID"
            });

        }

        // 3. Prevent comparing a specification with itself
        if (oldSpecificationId === newSpecificationId) {

            return res.status(400).json({
                success: false,
                message: "Please select two different specifications"
            });

        }

        // 4. Find old specification
        const oldSpecification = await Specification.findOne({
            _id: oldSpecificationId,
            project: projectId,
            isActive: true
        });

        if (!oldSpecification) {

            return res.status(404).json({
                success: false,
                message: "Old specification not found in this project"
            });

        }

        // 5. Find new specification
        const newSpecification = await Specification.findOne({
            _id: newSpecificationId,
            project: projectId,
            isActive: true
        });

        if (!newSpecification) {

            return res.status(404).json({
                success: false,
                message: "New specification not found in this project"
            });

        }

        // 6. Run comparison engine
        const result = runComparison(
            oldSpecification.specification,
            newSpecification.specification
        );

        // 7. Save comparison result
        const comparison = await Comparison.create({

            project: projectId,

            oldSpecification: oldSpecification._id,

            newSpecification: newSpecification._id,

            oldVersion: oldSpecification.version,

            newVersion: newSpecification.version,

            compatibility: result.compatibility,

            totalChanges: result.totalChanges,

            summary: result.summary,

            changes: result.changes,

            comparedBy: req.user._id

        });

        // 8. Return response
        return res.status(201).json({

            success: true,

            message: "Specifications compared successfully",

            comparison

        });

    } catch (error) {

        console.error("Comparison Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to compare specifications"
        });

    }

};

export const getComparisonHistory = async (req, res) => {
    try {
        const projectId = req.project._id;

        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(
            50,
            Math.max(1, parseInt(req.query.limit) || 10)
        );

        const skip = (page - 1) * limit;

        const [comparisons, total] = await Promise.all([
            Comparison.find({ project: projectId })
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .select("-changes"),

            Comparison.countDocuments({ project: projectId })
        ]);

        return res.status(200).json({
            success: true,
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit),
            comparisons
        });

    } catch (error) {
        console.error("Comparison History Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch comparison history"
        });
    }
};


export const getComparisonById = async (req, res) => {
    try {
        const { comparisonId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(comparisonId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid comparison ID"
            });
        }

        const comparison = await Comparison.findOne({
            _id: comparisonId,
            project: req.project._id
        });

        if (!comparison) {
            return res.status(404).json({
                success: false,
                message: "Comparison report not found"
            });
        }

        return res.status(200).json({
            success: true,
            comparison
        });

    } catch (error) {
        console.error("Get Comparison Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch comparison report"
        });
    }
};


// Analyze consumer impact for a comparison
export const analyzeComparisonImpact = async (req, res) => {
    try {
        const { comparisonId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(comparisonId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid comparison ID"
            });
        }

        // Find comparison belonging to the current project
        const comparison = await Comparison.findOne({
            _id: comparisonId,
            project: req.project._id
        });

        if (!comparison) {
            return res.status(404).json({
                success: false,
                message: "Comparison report not found"
            });
        }

        // Get all active consumers registered in this project
        const consumers = await Consumer.find({
            project: req.project._id,
            isActive: true
        });

        // Analyze impact
        const impactReport = analyzeConsumerImpact(
            comparison,
            consumers
        );

        return res.status(200).json({
            success: true,
            message: "Consumer impact analysis completed",
            comparison: {
                id: comparison._id,
                oldVersion: comparison.oldVersion,
                newVersion: comparison.newVersion,
                compatibility: comparison.compatibility
            },
            impactReport
        });

    } catch (error) {
        console.error("Consumer Impact Analysis Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to analyze consumer impact"
        });
    }
};

// Generate migration suggestions for a comparison
export const getMigrationSuggestions = async (req, res) => {

    try {

        const { projectId, comparisonId } = req.params;

        // Validate comparison ID
        if (!mongoose.Types.ObjectId.isValid(comparisonId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid comparison ID"
            });
        }

        // Find comparison belonging to the requested project
        const comparison = await Comparison.findOne({
            _id: comparisonId,
            project: projectId
        });

        if (!comparison) {
            return res.status(404).json({
                success: false,
                message: "Comparison not found"
            });
        }

        // Generate migration suggestions
        const result = generateMigrationSuggestions(
            comparison.changes
        );

        return res.status(200).json({

            success: true,

            message: "Migration suggestions generated successfully",

            comparison: {
                id: comparison._id,
                oldVersion: comparison.oldVersion,
                newVersion: comparison.newVersion,
                compatibility: comparison.compatibility
            },

            migrationReport: result

        });

    } catch (error) {

        console.error("Migration suggestions error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to generate migration suggestions"
        });

    }

};
