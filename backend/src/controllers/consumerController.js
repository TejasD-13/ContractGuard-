import mongoose from "mongoose";
import Consumer from "../models/Consumer.js";

// Register a new consumer
export const createConsumer = async (req, res) => {
    try {
        const {
            name,
            description,
            team,
            contactEmail,
            environment,
            consumedEndpoints
        } = req.body || {};

        if (!name || !name.trim()) {
            return res.status(400).json({
                success: false,
                message: "Consumer name is required"
            });
        }

        const consumer = await Consumer.create({
            project: req.project._id,
            name,
            description,
            team,
            contactEmail,
            environment,
            consumedEndpoints,
            registeredBy: req.user._id
        });

        return res.status(201).json({
            success: true,
            message: "Consumer registered successfully",
            consumer
        });

    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "A consumer with this name already exists"
            });
        }

        if (error.name === "ValidationError") {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        console.error("Create Consumer Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to register consumer"
        });
    }
};


// Get all consumers of a project
export const getConsumers = async (req, res) => {
    try {
        const consumers = await Consumer.find({
            project: req.project._id,
            isActive: true
        }).sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            total: consumers.length,
            consumers
        });

    } catch (error) {
        console.error("Get Consumers Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch consumers"
        });
    }
};


// Get one consumer
export const getConsumerById = async (req, res) => {
    try {
        const { consumerId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(consumerId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid consumer ID"
            });
        }

        const consumer = await Consumer.findOne({
            _id: consumerId,
            project: req.project._id,
            isActive: true
        });

        if (!consumer) {
            return res.status(404).json({
                success: false,
                message: "Consumer not found"
            });
        }

        return res.status(200).json({
            success: true,
            consumer
        });

    } catch (error) {
        console.error("Get Consumer Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch consumer"
        });
    }
};


// Update a consumer
export const updateConsumer = async (req, res) => {
    try {
        const { consumerId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(consumerId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid consumer ID"
            });
        }

        const allowedFields = [
            "name",
            "description",
            "team",
            "contactEmail",
            "environment",
            "consumedEndpoints"
        ];

        const updates = {};

        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                updates[field] = req.body[field];
            }
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({
                success: false,
                message: "No valid fields provided for update"
            });
        }

        const consumer = await Consumer.findOneAndUpdate(
            {
                _id: consumerId,
                project: req.project._id,
                isActive: true
            },
            updates,
            {
                returnDocument: "after",
                runValidators: true
            }
        );

        if (!consumer) {
            return res.status(404).json({
                success: false,
                message: "Consumer not found"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Consumer updated successfully",
            consumer
        });

    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "A consumer with this name already exists"
            });
        }

        if (error.name === "ValidationError") {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        console.error("Update Consumer Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to update consumer"
        });
    }
};


// Soft-delete a consumer
export const deleteConsumer = async (req, res) => {
    try {
        const { consumerId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(consumerId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid consumer ID"
            });
        }

        const consumer = await Consumer.findOneAndUpdate(
            {
                _id: consumerId,
                project: req.project._id,
                isActive: true
            },
            {
                isActive: false
            },
            {
                returnDocument: "after"
            }
        );

        if (!consumer) {
            return res.status(404).json({
                success: false,
                message: "Consumer not found"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Consumer deleted successfully"
        });

    } catch (error) {
        console.error("Delete Consumer Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to delete consumer"
        });
    }
};