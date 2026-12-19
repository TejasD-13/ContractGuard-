import { z } from "zod";

export const uploadSpecificationSchema = z.object({
    version: z.string()
        .trim()
        .min(1, "Version is required")
        .max(50, "Version cannot exceed 50 characters")
});