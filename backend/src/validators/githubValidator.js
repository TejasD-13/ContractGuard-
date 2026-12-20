import { z } from "zod";

const optionalTrimmedString = (maxLength, fieldLabel) =>
    z
        .string({ error: `${fieldLabel} must be a string` })
        .trim()
        .max(maxLength, `${fieldLabel} cannot exceed ${maxLength} characters`)
        .optional()
        .transform((value) => (value && value.length > 0 ? value : undefined));

export const connectGitHubSchema = z
    .object({
        token: z
            .string({ error: "GitHub token must be a string" })
            .trim()
            .min(10, "GitHub token looks too short")
            .max(500, "GitHub token is too long"),
        authType: z
            .enum(["FINE_GRAINED_PAT", "GITHUB_APP_INSTALLATION"])
            .optional()
            .default("FINE_GRAINED_PAT")
    })
    .strict();

export const importGitHubRepoSchema = z
    .object({
        owner: z
            .string({ error: "Repository owner is required" })
            .trim()
            .min(1, "Repository owner is required")
            .max(39, "Repository owner cannot exceed 39 characters"),
        repo: z
            .string({ error: "Repository name is required" })
            .trim()
            .min(1, "Repository name is required")
            .max(100, "Repository name cannot exceed 100 characters"),
        branch: z
            .string({ error: "Branch name is required" })
            .trim()
            .min(1, "Branch name is required")
            .max(255, "Branch name cannot exceed 255 characters"),
        label: optionalTrimmedString(100, "Label"),
        version: optionalTrimmedString(50, "Version"),
        useConnection: z.boolean().optional().default(true)
    })
    .strict();
