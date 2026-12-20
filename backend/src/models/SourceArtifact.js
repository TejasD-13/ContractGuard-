import mongoose from "mongoose";

const languageSummarySchema = new mongoose.Schema(
    {
        js: { type: Number, default: 0, min: 0 },
        jsx: { type: Number, default: 0, min: 0 },
        ts: { type: Number, default: 0, min: 0 },
        tsx: { type: Number, default: 0, min: 0 },
        mjs: { type: Number, default: 0, min: 0 },
        cjs: { type: Number, default: 0, min: 0 }
    },
    { _id: false }
);

const storageReferenceSchema = new mongoose.Schema(
    {
        backend: {
            type: String,
            enum: ["GRIDFS"],
            required: true
        },
        key: {
            type: String,
            required: true
        }
    },
    { _id: false }
);

const githubMetadataSchema = new mongoose.Schema(
    {
        owner: { type: String, trim: true, maxlength: 100 },
        repo: { type: String, trim: true, maxlength: 100 },
        fullName: { type: String, trim: true, maxlength: 210 },
        branch: { type: String, trim: true, maxlength: 255 },
        commitSha: { type: String, trim: true, maxlength: 64 },
        archiveUrl: { type: String, trim: true, maxlength: 500 },
        visibility: { type: String, enum: ["PUBLIC", "PRIVATE", "UNKNOWN"], default: "UNKNOWN" },
        importedAt: { type: Date }
    },
    { _id: false }
);

const sourceArtifactSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            index: true
        },

        sourceType: {
            type: String,
            enum: ["ZIP_UPLOAD", "GITHUB"],
            required: true,
            default: "ZIP_UPLOAD"
        },

        status: {
            type: String,
            enum: ["READY", "DELETING", "FAILED", "DELETED"],
            required: true,
            default: "READY"
        },

        label: {
            type: String,
            required: true,
            trim: true,
            minlength: 1,
            maxlength: 100
        },

        version: {
            type: String,
            trim: true,
            maxlength: 50
        },

        originalFileName: {
            type: String,
            required: true,
            trim: true,
            maxlength: 255
        },

        compressedSizeBytes: {
            type: Number,
            required: true,
            min: 0
        },

        archiveSha256: {
            type: String,
            required: true,
            match: /^[0-9a-f]{64}$/
        },

        extractedFileCount: {
            type: Number,
            required: true,
            min: 0
        },

        extractedDirectoryCount: {
            type: Number,
            required: true,
            min: 0
        },

        totalExtractedBytes: {
            type: Number,
            required: true,
            min: 0
        },

        sourceFileCount: {
            type: Number,
            required: true,
            min: 0
        },

        languageSummary: {
            type: languageSummarySchema,
            default: () => ({})
        },

        extractedFiles: {
            type: [String],
            default: [],
            select: false
        },

        storage: {
            type: storageReferenceSchema,
            required: true,
            select: false
        },

        uploadedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        githubMetadata: {
            type: githubMetadataSchema,
            default: undefined
        },

        isActive: {
            type: Boolean,
            default: true
        }
    },
    {
        timestamps: true,
        toJSON: {
            transform: (doc, ret) => {
                delete ret.storage;
                delete ret.__v;
                return ret;
            }
        },
        toObject: {
            transform: (doc, ret) => {
                delete ret.storage;
                delete ret.__v;
                return ret;
            }
        }
    }
);

sourceArtifactSchema.index({ project: 1, createdAt: -1 });
sourceArtifactSchema.index({ project: 1, isActive: 1 });

// Enforce uniqueness on { project, label, version } among active artifacts
// only when a version string is provided.
sourceArtifactSchema.index(
    { project: 1, label: 1, version: 1 },
    {
        unique: true,
        partialFilterExpression: {
            isActive: true,
            version: { $type: "string" }
        }
    }
);

export const serializeSourceArtifact = (artifact, { includeFiles = false } = {}) => {
    const payload = {
        id: artifact._id,
        project: artifact.project,
        sourceType: artifact.sourceType,
        status: artifact.status,
        label: artifact.label,
        version: artifact.version ?? "",
        originalFileName: artifact.originalFileName,
        compressedSizeBytes: artifact.compressedSizeBytes,
        archiveSha256: artifact.archiveSha256,
        extractedFileCount: artifact.extractedFileCount,
        extractedDirectoryCount: artifact.extractedDirectoryCount,
        totalExtractedBytes: artifact.totalExtractedBytes,
        sourceFileCount: artifact.sourceFileCount,
        languageSummary: artifact.languageSummary || {
            js: 0,
            jsx: 0,
            ts: 0,
            tsx: 0,
            mjs: 0,
            cjs: 0
        },
        uploadedBy: artifact.uploadedBy,
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt
    };

    if (artifact.githubMetadata) {
        payload.githubMetadata = {
            owner: artifact.githubMetadata.owner || "",
            repo: artifact.githubMetadata.repo || "",
            fullName: artifact.githubMetadata.fullName || "",
            branch: artifact.githubMetadata.branch || "",
            commitSha: artifact.githubMetadata.commitSha || "",
            archiveUrl: artifact.githubMetadata.archiveUrl || "",
            visibility: artifact.githubMetadata.visibility || "UNKNOWN",
            importedAt: artifact.githubMetadata.importedAt || null
        };
    }

    if (includeFiles) {
        payload.extractedFiles = Array.isArray(artifact.extractedFiles)
            ? artifact.extractedFiles
            : [];
    }

    return payload;
};

const SourceArtifact = mongoose.model("SourceArtifact", sourceArtifactSchema);

export default SourceArtifact;
