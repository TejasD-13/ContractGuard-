import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import connectDB from "./src/config/db.js";
import authRoutes from "./src/routes/authRoutes.js";
import projectRoutes from "./src/routes/projectRoutes.js"
import specificationRoutes from "./src/routes/specificationRoutes.js";
import multer from "multer";

import comparisonRoutes from "./src/routes/comparisonRoutes.js";
import consumerRoutes from "./src/routes/consumerRoutes.js";

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// authenication route
app.use("/api/auth", authRoutes);

app.use("/api/projects", projectRoutes);
app.use("/api/projects/:projectId/specifications", specificationRoutes);
app.use(
    "/api/projects/:projectId/comparisons",
    comparisonRoutes
);

app.use(
    "/api/projects/:projectId/consumers",
    consumerRoutes
);


app.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) {
        return res.status(400).json({
            success: false,
            message: error.message
        });
    }

    if (
        error.message === "Only JSON and YAML files are allowed" ||
        error.message === "Unsupported file MIME type"
    ) {
        return res.status(400).json({
            success: false,
            message: error.message
        });
    }

    console.error("Unhandled error:", error);

    return res.status(500).json({
        success: false,
        message: "Internal server error"
    });
});


app.get("/api/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "ContractGuard API is running",
        timeStamp: new Date().toISOString()
    });
});

app.get("/", (req, res) => {
    res.send("Welcome to ContractGuard API");
});

const PORT = process.env.PORT || 5000;

const startServer = async () => {
    await connectDB();

    app.listen(PORT, () => {
        console.log(`ContractGuard server running on port ${PORT}`);
    });
};

startServer();