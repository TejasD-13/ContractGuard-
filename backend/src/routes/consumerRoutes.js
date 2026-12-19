import express from "express";

import protect from "../middleware/authMiddleware.js";
import projectAccess from "../middleware/projectAccess.js";

import {
    createConsumer,
    getConsumers,
    getConsumerById,
    updateConsumer,
    deleteConsumer
} from "../controllers/consumerController.js";

const router = express.Router({ mergeParams: true });

// Authentication and project ownership
router.use(protect);
router.use(projectAccess);

// Register consumer
router.post("/", createConsumer);

// Get all consumers
router.get("/", getConsumers);

// Get one consumer
router.get("/:consumerId", getConsumerById);

// Update consumer
router.put("/:consumerId", updateConsumer);

// Delete consumer
router.delete("/:consumerId", deleteConsumer);

export default router;