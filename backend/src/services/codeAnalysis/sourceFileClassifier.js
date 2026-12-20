import path from "node:path";

import {
    DECLARATION_FILE_SUFFIXES,
    EXTENSION_LANGUAGE_MAP,
    IGNORED_DIRECTORY_SET
} from "../../config/sourceFileRules.js";
import { CodeAnalysisError } from "./astParserError.js";

const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;

const LANGUAGE_TO_SCRIPT_KIND = Object.freeze({
    js: "JS",
    mjs: "JS",
    cjs: "JS",
    jsx: "JSX",
    ts: "TS",
    tsx: "TSX"
});

export const normalizeRelativeSourcePath = (rawPath) => {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_PATH",
            "Source file path must be a non-empty relative path"
        );
    }

    if (rawPath.includes("\0")) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_PATH",
            "Source file path must not contain null bytes"
        );
    }

    if (rawPath.includes("\\")) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_PATH",
            "Source file path must use POSIX forward slashes",
            { filePath: rawPath }
        );
    }

    if (rawPath.startsWith("/") || WINDOWS_DRIVE_PATTERN.test(rawPath)) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_PATH",
            "Source file path must be relative, not absolute",
            { filePath: rawPath }
        );
    }

    const segments = rawPath.split("/");

    for (const segment of segments) {
        if (segment.length === 0 || segment === "." || segment === "..") {
            throw new CodeAnalysisError(
                "INVALID_SOURCE_PATH",
                "Source file path must not contain empty, '.', or '..' segments",
                { filePath: rawPath }
            );
        }
    }

    return segments.join("/");
};

export const isDeclarationSourceFile = (relativePath) => {
    const lower = relativePath.toLowerCase();
    return DECLARATION_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
};

export const classifySourceFile = (rawPath, { includeDeclarationFiles = false } = {}) => {
    const relativePath = normalizeRelativeSourcePath(rawPath);
    const segments = relativePath.split("/");
    const parentSegments = segments.slice(0, -1);

    if (parentSegments.some((segment) => IGNORED_DIRECTORY_SET.has(segment.toLowerCase()))) {
        return {
            filePath: relativePath,
            analyzable: false,
            skipReason: "IGNORED_DIRECTORY",
            language: null,
            scriptKind: null,
            isDeclarationFile: isDeclarationSourceFile(relativePath)
        };
    }

    const isDeclarationFile = isDeclarationSourceFile(relativePath);

    if (isDeclarationFile) {
        const lower = relativePath.toLowerCase();
        const declarationLanguage = lower.endsWith(".d.mts")
            ? "mts"
            : lower.endsWith(".d.cts")
                ? "cts"
                : "ts";

        if (!includeDeclarationFiles) {
            return {
                filePath: relativePath,
                analyzable: false,
                skipReason: "DECLARATION_FILE_SKIPPED",
                language: declarationLanguage,
                scriptKind: "TS",
                isDeclarationFile: true
            };
        }

        return {
            filePath: relativePath,
            analyzable: true,
            skipReason: null,
            language: declarationLanguage,
            scriptKind: "TS",
            isDeclarationFile: true
        };
    }

    const extension = path.posix.extname(relativePath).toLowerCase();
    const language = EXTENSION_LANGUAGE_MAP[extension] || null;

    if (!language) {
        return {
            filePath: relativePath,
            analyzable: false,
            skipReason: "UNSUPPORTED_FILE_EXTENSION",
            language: null,
            scriptKind: null,
            isDeclarationFile: false
        };
    }

    const scriptKind = LANGUAGE_TO_SCRIPT_KIND[language];

    return {
        filePath: relativePath,
        analyzable: true,
        skipReason: null,
        language,
        scriptKind,
        isDeclarationFile: false
    };
};
