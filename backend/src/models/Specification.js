import mongoose  from "mongoose";

const specificationSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            index: true
        },
        fileName: {
            type: String,
            required: true
        },
        fileSize: {
            type: Number,
            required: true
        },
        version: {
            type: String,
            required: [true, "Specification version is required"],
            trim: true,
            maxlength: 50
        },

        format: {
            type: String,
            enum: ["json", "yaml"],
            required: true
        },
        specification: {
            type: mongoose.Schema.Types.Mixed,
            required: true
        },

        openApiVersion: {
            type: String,
            required: true
        },

        title: {
            type: String,
            required: true,
            maxlength: 255
        },

        specVersion: {
            type: String,
            required: true,
            maxlength: 50
        },
        uploadedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },
        isActive: {
            type: Boolean,
            default: true
        }
    },
    {
        timestamps: true
    }
);

// Prevent duplicate versions within the same project

// Prevent duplicate versions among active specifications only
specificationSchema.index(
    { project: 1, version: 1 },
    {
        unique: true,
        partialFilterExpression: {
            isActive: true
        }
    }
);

specificationSchema.index({ project: 1, createdAt: -1 });

const Specification = mongoose.model("Specification", specificationSchema);

export default Specification;
