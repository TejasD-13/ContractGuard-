import mongoose from "mongoose";

const consumerSchema = new mongoose.Schema(
    {
        project: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: true,
            index: true
        },

        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 100
        },

        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        team: {
            type: String,
            trim: true,
            default: ""
        },

        contactEmail: {
            type: String,
            trim: true,
            lowercase: true,
            default: ""
        },

        environment: {
            type: String,
            enum: ["DEVELOPMENT", "STAGING", "PRODUCTION"],
            default: "DEVELOPMENT"
        },

        consumedEndpoints: [
            {
                path: {
                    type: String,
                    required: true,
                    trim: true
                },

                method: {
                    type: String,
                    required: true,
                    uppercase: true,
                    enum: [
                        "GET",
                        "POST",
                        "PUT",
                        "PATCH",
                        "DELETE",
                        "OPTIONS",
                        "HEAD",
                        "TRACE"
                    ]
                }
            }
        ],

        isActive: {
            type: Boolean,
            default: true
        },

        registeredBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        }
    },
    { timestamps: true }
);

consumerSchema.index(
    { project: 1, name: 1 },
    { unique: true }
);

consumerSchema.index({ project: 1, isActive: 1 });

const Consumer = mongoose.model("Consumer", consumerSchema);

export default Consumer;