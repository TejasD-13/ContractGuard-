import crypto from "node:crypto";
import path from "node:path";

import GitHubConnection, { serializeGitHubConnection } from "../models/GitHubConnection.js";
import SourceArtifact, { serializeSourceArtifact } from "../models/SourceArtifact.js";
import {
    CredentialCryptoError,
    decryptSecret,
    encryptSecret,
    isEncryptionKeyConfigured,
    redactSecret
} from "../utils/source/credentialCrypto.js";
import {
    TempStorageError,
    cleanupTempDirectory,
    createTempDirectory
} from "../utils/source/tempStorage.js";
import {
    GitHubIntegrationError,
    downloadRepositoryArchive,
    getBranchMetadata,
    listGitHubBranches,
    listGitHubRepositories,
    validateGitHubBranch,
    validateGitHubOwner,
    validateGitHubRepo,
    verifyGitHubToken
} from "../services/sourceIngestion/githubService.js";
import { ZipExtractionError, extractZipArchive } from "../services/sourceIngestion/zipExtractor.js";
import { ZipValidationError } from "../services/sourceIngestion/zipValidator.js";
import {
    SourceStorageError,
    computeFileSha256,
    deleteStoredArchive,
    storeValidatedArchive,
    summarizeSourceFiles
} from "../services/sourceIngestion/sourceStorageService.js";
import {
    connectGitHubSchema,
    importGitHubRepoSchema
} from "../validators/githubValidator.js";

const handleKnownGitHubError = (res, error) => {
    if (
        error instanceof GitHubIntegrationError ||
        error instanceof CredentialCryptoError ||
        error instanceof ZipValidationError ||
        error instanceof ZipExtractionError ||
        error instanceof SourceStorageError
    ) {
        return res.status(error.statusCode || 400).json({
            success: false,
            code: error.code,
            message: error.message
        });
    }

    if (error instanceof TempStorageError) {
        return res.status(500).json({
            success: false,
            code: "SOURCE_STORAGE_ERROR",
            message: "Temporary source storage operation failed"
        });
    }

    if (error?.code === 11000) {
        return res.status(409).json({
            success: false,
            code: "DUPLICATE_SOURCE_VERSION",
            message: "A source code artifact with this label and version already exists in the project"
        });
    }

    if (error?.name === "ValidationError") {
        return res.status(400).json({
            success: false,
            code: "VALIDATION_ERROR",
            message: error.message
        });
    }

    return null;
};

const loadDecryptedProjectToken = async (projectId, { required = false } = {}) => {
    const connection = await GitHubConnection.findOne({
        project: projectId,
        status: "CONNECTED"
    }).select("+encryptedToken");

    if (!connection) {
        if (required) {
            throw new GitHubIntegrationError(
                "GITHUB_NOT_CONNECTED",
                "No active GitHub connection is configured for this project",
                400
            );
        }
        return { connection: null, token: undefined };
    }

    const token = decryptSecret(connection.encryptedToken);
    return { connection, token };
};

// GET /api/projects/:projectId/source-code/github/status
export const getGitHubStatus = async (req, res) => {
    try {
        const connection = await GitHubConnection.findOne({
            project: req.project._id
        });

        return res.status(200).json({
            success: true,
            data: {
                encryptionConfigured: isEncryptionKeyConfigured(),
                connected: Boolean(connection && connection.status === "CONNECTED"),
                connection: connection ? serializeGitHubConnection(connection) : null
            }
        });
    } catch (error) {
        console.error("Failed to fetch GitHub connection status:", error.message);
        return res.status(500).json({
            success: false,
            code: "GITHUB_STATUS_ERROR",
            message: "Failed to retrieve GitHub connection status"
        });
    }
};

// POST /api/projects/:projectId/source-code/github/connect
export const connectGitHub = async (req, res) => {
    try {
        const validation = connectGitHubSchema.safeParse(req.body || {});
        if (!validation.success) {
            return res.status(400).json({
                success: false,
                code: "VALIDATION_ERROR",
                message: "Validation failed",
                errors: validation.error.issues.map((issue) => ({
                    field: issue.path.join("."),
                    message: issue.message
                }))
            });
        }

        const { token, authType } = validation.data;

        // Fail fast before calling GitHub if encryption key is missing or invalid
        const encryptedToken = encryptSecret(token);
        const tokenFingerprint = redactSecret(token);

        const accountInfo = await verifyGitHubToken(token);

        const connection = await GitHubConnection.findOneAndUpdate(
            { project: req.project._id },
            {
                project: req.project._id,
                provider: "GITHUB",
                authType,
                status: "CONNECTED",
                githubLogin: accountInfo.githubLogin,
                accountId: accountInfo.accountId,
                tokenFingerprint,
                scopes: accountInfo.scopes,
                encryptedToken,
                connectedBy: req.user._id,
                lastVerifiedAt: new Date()
            },
            { upsert: true, returnDocument: "after", runValidators: true }
        );

        return res.status(200).json({
            success: true,
            message: "GitHub credentials verified and connected securely",
            data: serializeGitHubConnection(connection)
        });
    } catch (error) {
        const handled = handleKnownGitHubError(res, error);
        if (handled) {
            return handled;
        }
        console.error("Failed to connect GitHub account:", error.message);
        return res.status(500).json({
            success: false,
            code: "GITHUB_CONNECT_ERROR",
            message: "Failed to connect GitHub credentials"
        });
    }
};

// DELETE /api/projects/:projectId/source-code/github/disconnect
export const disconnectGitHub = async (req, res) => {
    try {
        const removed = await GitHubConnection.findOneAndDelete({
            project: req.project._id
        });

        return res.status(200).json({
            success: true,
            message: removed
                ? "GitHub connection removed"
                : "No GitHub connection was configured for this project"
        });
    } catch (error) {
        console.error("Failed to disconnect GitHub account:", error.message);
        return res.status(500).json({
            success: false,
            code: "GITHUB_DISCONNECT_ERROR",
            message: "Failed to remove GitHub connection"
        });
    }
};

// GET /api/projects/:projectId/source-code/github/repositories
export const listAccessibleRepositories = async (req, res) => {
    try {
        const { connection, token } = await loadDecryptedProjectToken(req.project._id, {
            required: true
        });

        try {
            const repos = await listGitHubRepositories({
                token,
                page: req.query.page,
                perPage: req.query.perPage
            });

            return res.status(200).json({
                success: true,
                data: repos
            });
        } catch (err) {
            if (err instanceof GitHubIntegrationError && err.code === "GITHUB_AUTH_FAILED") {
                await GitHubConnection.updateOne(
                    { _id: connection._id },
                    { $set: { status: "INVALID" } }
                ).catch(() => {});
            }
            throw err;
        }
    } catch (error) {
        const handled = handleKnownGitHubError(res, error);
        if (handled) {
            return handled;
        }
        console.error("Failed to list GitHub repositories:", error.message);
        return res.status(500).json({
            success: false,
            code: "GITHUB_REPOS_ERROR",
            message: "Failed to list GitHub repositories"
        });
    }
};

// GET /api/projects/:projectId/source-code/github/repositories/:owner/:repo/branches
export const listRepositoryBranches = async (req, res) => {
    try {
        const owner = validateGitHubOwner(req.params.owner);
        const repo = validateGitHubRepo(req.params.repo);
        const { token } = await loadDecryptedProjectToken(req.project._id, {
            required: false
        });

        const branches = await listGitHubBranches({
            owner,
            repo,
            token,
            page: req.query.page,
            perPage: req.query.perPage
        });

        return res.status(200).json({
            success: true,
            data: branches
        });
    } catch (error) {
        const handled = handleKnownGitHubError(res, error);
        if (handled) {
            return handled;
        }
        console.error("Failed to list GitHub branches:", error.message);
        return res.status(500).json({
            success: false,
            code: "GITHUB_BRANCHES_ERROR",
            message: "Failed to list repository branches"
        });
    }
};

// POST /api/projects/:projectId/source-code/github/import
export const importFromGitHub = async (req, res) => {
    let tempDir = null;
    let storedRef = null;

    try {
        const validation = importGitHubRepoSchema.safeParse(req.body || {});
        if (!validation.success) {
            return res.status(400).json({
                success: false,
                code: "VALIDATION_ERROR",
                message: "Validation failed",
                errors: validation.error.issues.map((issue) => ({
                    field: issue.path.join("."),
                    message: issue.message
                }))
            });
        }

        const owner = validateGitHubOwner(validation.data.owner);
        const repo = validateGitHubRepo(validation.data.repo);
        const branch = validateGitHubBranch(validation.data.branch);
        const useConnection = validation.data.useConnection !== false;

        const { token } = useConnection
            ? await loadDecryptedProjectToken(req.project._id, { required: false })
            : { token: undefined };

        const branchInfo = await getBranchMetadata({ owner, repo, branch, token });

        tempDir = await createTempDirectory();
        const archiveFilePath = path.join(
            tempDir,
            `${crypto.randomBytes(12).toString("hex")}.zip`
        );

        const download = await downloadRepositoryArchive({
            owner,
            repo,
            branch,
            token,
            destinationPath: archiveFilePath
        });

        const archiveSha256 = await computeFileSha256(archiveFilePath);

        const extraction = await extractZipArchive({
            zipFilePath: archiveFilePath,
            destinationDir: tempDir,
            cleanupOnFailure: true
        });

        if (extraction.extractedFileCount === 0) {
            return res.status(400).json({
                success: false,
                code: "EMPTY_ARCHIVE_NOT_ALLOWED",
                message: "Repository archive must contain at least one file"
            });
        }

        const { sourceFileCount, languageSummary } = summarizeSourceFiles(
            extraction.extractedFiles
        );

        const safeBranchLabel = branch.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 60);
        const originalFileName = `${owner}-${repo}-${safeBranchLabel}.zip`.slice(0, 255);
        const label = (validation.data.label || `${owner}/${repo}`).slice(0, 100);
        const version =
            validation.data.version ||
            (branchInfo.commitSha ? `${branch}@${branchInfo.commitSha.slice(0, 7)}` : branch).slice(0, 50);

        storedRef = await storeValidatedArchive({
            zipFilePath: archiveFilePath,
            projectId: req.project._id,
            uploadedBy: req.user._id,
            archiveSha256,
            originalFileName,
            compressedSizeBytes: download.bytesDownloaded
        });

        const artifact = await SourceArtifact.create({
            project: req.project._id,
            sourceType: "GITHUB",
            status: "READY",
            label,
            version,
            originalFileName,
            compressedSizeBytes: download.bytesDownloaded,
            archiveSha256,
            extractedFileCount: extraction.extractedFileCount,
            extractedDirectoryCount: extraction.extractedDirectoryCount,
            totalExtractedBytes: extraction.totalExtractedBytes,
            sourceFileCount,
            languageSummary,
            extractedFiles: extraction.extractedFiles,
            storage: storedRef,
            uploadedBy: req.user._id,
            githubMetadata: {
                owner,
                repo,
                fullName: `${owner}/${repo}`,
                branch,
                commitSha: branchInfo.commitSha || "",
                archiveUrl: download.archiveUrl,
                visibility: token ? "PRIVATE" : "PUBLIC",
                importedAt: new Date()
            }
        });

        return res.status(201).json({
            success: true,
            message: "GitHub repository branch imported successfully",
            data: serializeSourceArtifact(artifact, { includeFiles: true })
        });
    } catch (error) {
        if (storedRef?.key) {
            await deleteStoredArchive(storedRef.key).catch((rollbackErr) => {
                console.error("Failed to roll back GridFS archive after GitHub import error:", rollbackErr.message);
            });
        }

        const handled = handleKnownGitHubError(res, error);
        if (handled) {
            return handled;
        }

        console.error("GitHub repository import error:", error.message);
        return res.status(500).json({
            success: false,
            code: "GITHUB_IMPORT_ERROR",
            message: "Failed to import GitHub repository archive"
        });
    } finally {
        if (tempDir) {
            await cleanupTempDirectory(tempDir).catch((cleanupErr) => {
                console.error("Failed to clean up GitHub import temp directory:", cleanupErr.message);
            });
        }
    }
};
