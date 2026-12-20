import mongoose from "mongoose";

const comparisonSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            index: true
        },
        oldSpecification: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Specification",
            required: true
        },
        newSpecification: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Specification"
        },
        oldVersion: {
            type: String,
            required: true
        },
        newVersion: {
            type: String,
            required: true
        },

        compatibility: {
            type: String,
            enum: [
                "BACKWARD_COMPATIBLE",
                "POTENTIALLY_BREAKING",
                "BREAKING"
            ],
            required: true
        },

        totalChanges: {
            type: Number,
            default: 0
        },

        summary: {
            breaking: {
                type: Number,
                default: 0
            },

            nonBreaking: {
                type: Number,
                default: 0
            },

            potentiallyBreaking: {
                type: Number,
                default: 0
            }
        },

        changes: {
            type: [mongoose.Schema.Types.Mixed],
            default: []
        },

        comparedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        }
    },
    {
        timestamps: true
    }
);

// Efficiently retrieve project comparison history
comparisonSchema.index({
    project: 1,
    createdAt: -1
});

const Comparison = mongoose.model(
    "Comparison",
    comparisonSchema
);

export default Comparison;