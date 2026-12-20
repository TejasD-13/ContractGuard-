import mongoose from "mongoose";

const encryptedTokenSchema = new mongoose.Schema(
    {
        ciphertext: { type: String, required: true },
        iv: { type: String, required: true },
        authTag: { type: String, required: true },
        keyVersion: { type: Number, required: true, default: 1 }
    },
    { _id: false }
);

const gitHubConnectionSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            unique: true,
            index: true
        },
        provider: {
            type: String,
            enum: ["GITHUB"],
            default: "GITHUB",
            required: true
        },
        authType: {
            type: String,
            enum: ["FINE_GRAINED_PAT", "GITHUB_APP_INSTALLATION"],
            default: "FINE_GRAINED_PAT",
            required: true
        },
        status: {
            type: String,
            enum: ["CONNECTED", "REVOKED", "INVALID"],
            default: "CONNECTED",
            required: true
        },
        githubLogin: {
            type: String,
            trim: true,
            default: ""
        },
        accountId: {
            type: String,
            trim: true,
            default: ""
        },
        tokenFingerprint: {
            type: String,
            trim: true,
            default: "****"
        },
        scopes: {
            type: [String],
            default: []
        },
        encryptedToken: {
            type: encryptedTokenSchema,
            required: true,
            select: false
        },
        connectedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },
        lastVerifiedAt: {
            type: Date,
            default: Date.now
        }
    },
    {
        timestamps: true,
        toJSON: {
            transform: (doc, ret) => {
                delete ret.encryptedToken;
                delete ret.__v;
                return ret;
            }
        },
        toObject: {
            transform: (doc, ret) => {
                delete ret.encryptedToken;
                delete ret.__v;
                return ret;
            }
        }
    }
);

export const serializeGitHubConnection = (connection) => {
    if (!connection) {
        return null;
    }

    return {
        id: connection._id,
        project: connection.project,
        provider: connection.provider,
        authType: connection.authType,
        status: connection.status,
        githubLogin: connection.githubLogin || "",
        accountId: connection.accountId || "",
        tokenFingerprint: connection.tokenFingerprint || "****",
        scopes: Array.isArray(connection.scopes) ? connection.scopes : [],
        connectedBy: connection.connectedBy,
        lastVerifiedAt: connection.lastVerifiedAt || null,
        createdAt: connection.createdAt,
        updatedAt: connection.updatedAt
    };
};

const GitHubConnection = mongoose.model("GitHubConnection", gitHubConnectionSchema);

export default GitHubConnection;
