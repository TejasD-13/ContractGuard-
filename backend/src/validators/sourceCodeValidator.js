import { z } from "zod";

const optionalTrimmedString = (maxLength, fieldLabel) =>
    z
        .string({ error: `${fieldLabel} must be a string` })
        .trim()
        .max(maxLength, `${fieldLabel} cannot exceed ${maxLength} characters`)
        .optional()
        .transform((value) => (value && value.length > 0 ? value : undefined));

export const uploadSourceCodeSchema = z.object({
    label: optionalTrimmedString(100, "Label"),
    name: optionalTrimmedString(100, "Name"),
    version: optionalTrimmedString(50, "Version")
});
