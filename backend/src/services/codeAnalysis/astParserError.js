const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/g;
const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;

export const sanitizeRelativeFilePathForError = (value) => {
    if (typeof value !== "string" || value.trim().length === 0) {
        return undefined;
    }

    const cleaned = value.replace(CONTROL_CHAR_PATTERN, "").replace(/\\/g, "/").trim();

    if (
        cleaned.startsWith("/") ||
        WINDOWS_DRIVE_PATTERN.test(cleaned)
    ) {
        return "[redacted-absolute-path]";
    }

    return cleaned.slice(0, 200);
};

export class CodeAnalysisError extends Error {
    constructor(code, message, options = {}) {
        super(message);
        this.name = "CodeAnalysisError";
        this.code = code;
        this.statusCode = options.statusCode ?? 400;

        const safeFilePath = sanitizeRelativeFilePathForError(options.filePath);
        if (safeFilePath !== undefined) {
            this.filePath = safeFilePath;
        }

        if (options.details !== undefined) {
            this.details = options.details;
        }

        if (options.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}
