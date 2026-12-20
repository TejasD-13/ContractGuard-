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
import sourceCodeRoutes from "./src/routes/sourceCodeRoutes.js";
import githubRoutes from "./src/routes/githubRoutes.js";
import analysisRoutes from "./src/routes/analysisRoutes.js";
import {
    CredentialCryptoError,
    validateEncryptionKeyConfig
} from "./src/utils/source/credentialCrypto.js";
import { GitHubIntegrationError } from "./src/services/sourceIngestion/githubService.js";
import { recoverStaleProcessingRuns } from "./src/services/analysis/analysisRunService.js";
import { defaultAnalysisExecutionManager } from "./src/services/analysis/analysisExecutionManager.js";
import { defaultAnalysisWorkerRunner } from "./src/services/analysis/analysisWorkerRunner.js";
import { SourceUploadError } from "./src/middleware/sourceUploadMiddleware.js";
import { ZipValidationError } from "./src/services/sourceIngestion/zipValidator.js";
import { ZipExtractionError } from "./src/services/sourceIngestion/zipExtractor.js";
import { SourceStorageError } from "./src/services/sourceIngestion/sourceStorageService.js";
import { TempStorageError } from "./src/utils/source/tempStorage.js";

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

app.use(
    "/api/projects/:projectId/source-code/github",
    githubRoutes
);

app.use(
    "/api/projects/:projectId/source-code",
    sourceCodeRoutes
);

app.use(
    "/api/projects/:projectId/analyses",
    analysisRoutes
);


app.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) {
        return res.status(400).json({
            success: false,
            message: error.message
        });
    }

    if (
        error instanceof SourceUploadError ||
        error instanceof ZipValidationError ||
        error instanceof ZipExtractionError ||
        error instanceof SourceStorageError ||
        error instanceof GitHubIntegrationError ||
        error instanceof CredentialCryptoError
    ) {
        return res.status(error.statusCode || 400).json({
            success: false,
            code: error.code,
            message: error.message
        });
    }

    if (error instanceof TempStorageError) {
        console.error("Temporary storage error:", error.code, error.message);
        return res.status(500).json({
            success: false,
            code: "SOURCE_STORAGE_ERROR",
            message: "Temporary source storage operation failed"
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
    const cryptoStatus = validateEncryptionKeyConfig({ required: false });
    if (!cryptoStatus.configured) {
        console.warn("GITHUB_TOKEN_ENCRYPTION_KEY is not set; persistent GitHub credential storage is disabled.");
    }

    await connectDB();

    try {
        const recovery = await recoverStaleProcessingRuns();
        if (recovery.recoveredCount > 0) {
            console.warn(`Recovered ${recovery.recoveredCount} stale PROCESSING analysis run(s)`);
        }
    } catch (recoveryError) {
        console.error("Failed to recover stale analysis runs on startup:", recoveryError);
    }

    const server = app.listen(PORT, () => {
        console.log(`ContractGuard server running on port ${PORT}`);
    });

    const gracefulShutdown = async () => {
        await defaultAnalysisWorkerRunner.shutdown().catch(() => {});
        await defaultAnalysisExecutionManager.waitForAll().catch(() => {});
        server.close(() => process.exit(0));
    };

    process.once("SIGINT", gracefulShutdown);
    process.once("SIGTERM", gracefulShutdown);
};

startServer();