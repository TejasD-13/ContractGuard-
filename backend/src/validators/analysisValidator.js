import { z } from "zod";

import {
    ANALYSIS_FINDING_KINDS,
    ANALYSIS_LIMITS,
    ANALYSIS_STATUS_LIST
} from "../config/analysisConfig.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const analysisOptionsInputSchema = z
    .object({
        includeNonBreaking: z.boolean().optional(),
        includeNon2xxStatuses: z.boolean().optional(),
        allowUndeclaredApiPrefix: z.boolean().optional(),
        includeDeclarationFiles: z.boolean().optional(),
        basePaths: z.array(z.string().trim().min(1).max(200)).max(20).optional()
    })
    .strict();

// Strict schema prevents callers from injecting status, project, requestedBy, summary, etc.
export const startAnalysisSchema = z
    .object({
        sourceArtifactId: z
            .string()
            .trim()
            .regex(OBJECT_ID_PATTERN, "Invalid sourceArtifactId"),
        existingSpecificationId: z
            .string()
            .trim()
            .regex(OBJECT_ID_PATTERN, "Invalid existingSpecificationId"),
        proposedSpecificationId: z
            .string()
            .trim()
            .regex(OBJECT_ID_PATTERN, "Invalid proposedSpecificationId"),
        options: analysisOptionsInputSchema.optional()
    })
    .strict();

export const listAnalysesQuerySchema = z
    .object({
        status: z.enum(ANALYSIS_STATUS_LIST).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        limit: z.coerce.number().int().min(1).max(ANALYSIS_LIMITS.MAX_PAGE_LIMIT).optional()
    })
    .strict();

export const listFindingsQuerySchema = z
    .object({
        recordKind: z.enum(ANALYSIS_FINDING_KINDS).optional(),
        confidence: z.enum(["HIGH", "MEDIUM", "LOW"]).optional(),
        severity: z.enum(["BREAKING", "POTENTIALLY_BREAKING", "NON_BREAKING"]).optional(),
        filePath: z.string().trim().min(1).max(300).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional()
    })
    .strict();
