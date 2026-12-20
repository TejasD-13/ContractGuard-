import fs from "node:fs/promises";
import path from "node:path";

import { CODE_ANALYSIS_LIMITS } from "../../config/codeAnalysisConfig.js";
import { isPathInsideRoot } from "../../utils/source/tempStorage.js";
import { CodeAnalysisError } from "./astParserError.js";
import { classifySourceFile } from "./sourceFileClassifier.js";

const isBinaryBuffer = (buffer, sniffBytes) => {
    const inspectLength = Math.min(buffer.length, sniffBytes);
    for (let i = 0; i < inspectLength; i += 1) {
        if (buffer[i] === 0) {
            return true;
        }
    }
    return false;
};

const exceedsMaxLineLength = (content, maxLineLength) => {
    let currentLineLength = 0;

    for (let i = 0; i < content.length; i += 1) {
        const charCode = content.charCodeAt(i);
        if (charCode === 10 || charCode === 13) {
            currentLineLength = 0;
            continue;
        }

        currentLineLength += 1;
        if (currentLineLength > maxLineLength) {
            return true;
        }
    }

    return false;
};

const assertValidExtractionRoot = async (extractionRoot) => {
    if (
        typeof extractionRoot !== "string" ||
        extractionRoot.trim().length === 0 ||
        extractionRoot.includes("\0")
    ) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "Extraction root directory must be a non-empty string"
        );
    }

    const stats = await fs.lstat(extractionRoot);

    if (stats.isSymbolicLink()) {
        throw new CodeAnalysisError(
            "SYMLINK_REJECTED",
            "Extraction root directory must not be a symbolic link"
        );
    }

    if (!stats.isDirectory()) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "Extraction root must be a directory"
        );
    }

    return fs.realpath(extractionRoot);
};

export const loadAnalyzableSourceFile = async ({
    extractionRoot,
    relativePath,
    options = {}
}) => {
    const includeDeclarationFiles = Boolean(options.includeDeclarationFiles);
    const maxFileBytes = options.maxFileBytes ?? CODE_ANALYSIS_LIMITS.MAX_PARSE_FILE_BYTES;
    const maxTotalBytes = options.maxTotalBytes ?? CODE_ANALYSIS_LIMITS.MAX_TOTAL_PARSE_BYTES;
    const totalBytesSoFar = options.totalBytesSoFar ?? 0;
    const maxLineLength = options.maxLineLength ?? CODE_ANALYSIS_LIMITS.MAX_LINE_LENGTH;
    const binarySniffBytes = options.binarySniffBytes ?? CODE_ANALYSIS_LIMITS.BINARY_SNIFF_BYTES;

    const classification = classifySourceFile(relativePath, { includeDeclarationFiles });

    if (!classification.analyzable) {
        throw new CodeAnalysisError(
            classification.skipReason,
            `Source file skipped (${classification.skipReason})`,
            { filePath: classification.filePath }
        );
    }

    const canonicalRoot = await assertValidExtractionRoot(extractionRoot);
    const segments = classification.filePath.split("/");
    const resolvedTarget = path.resolve(canonicalRoot, ...segments);

    if (!isPathInsideRoot(canonicalRoot, resolvedTarget, { allowEqual: false })) {
        throw new CodeAnalysisError(
            "PATH_OUTSIDE_ROOT",
            "Source file path escapes the extraction root",
            { filePath: classification.filePath }
        );
    }

    let stats;
    try {
        stats = await fs.lstat(resolvedTarget);
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new CodeAnalysisError(
                "SOURCE_FILE_NOT_FOUND",
                "Source file was not found in the extraction directory",
                { statusCode: 404, filePath: classification.filePath }
            );
        }
        throw error;
    }

    if (stats.isSymbolicLink()) {
        throw new CodeAnalysisError(
            "SYMLINK_REJECTED",
            "Refusing to read a symbolic link as source code",
            { filePath: classification.filePath }
        );
    }

    if (!stats.isFile()) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "Source path must reference a regular file",
            { filePath: classification.filePath }
        );
    }

    const canonicalTarget = await fs.realpath(resolvedTarget);
    if (!isPathInsideRoot(canonicalRoot, canonicalTarget, { allowEqual: false })) {
        throw new CodeAnalysisError(
            "PATH_OUTSIDE_ROOT",
            "Resolved source file path escapes the extraction root",
            { filePath: classification.filePath }
        );
    }

    if (stats.size > maxFileBytes) {
        throw new CodeAnalysisError(
            "FILE_TOO_LARGE",
            `Source file exceeds maximum parse size of ${maxFileBytes} bytes`,
            {
                statusCode: 413,
                filePath: classification.filePath,
                details: { byteLength: stats.size, maxFileBytes }
            }
        );
    }

    if (totalBytesSoFar + stats.size > maxTotalBytes) {
        throw new CodeAnalysisError(
            "TOTAL_BYTES_LIMIT_EXCEEDED",
            `Cumulative source bytes exceed maximum parse limit of ${maxTotalBytes} bytes`,
            {
                statusCode: 413,
                filePath: classification.filePath,
                details: { totalBytesSoFar, byteLength: stats.size, maxTotalBytes }
            }
        );
    }

    const buffer = await fs.readFile(canonicalTarget);

    if (buffer.length > maxFileBytes) {
        throw new CodeAnalysisError(
            "FILE_TOO_LARGE",
            `Source file exceeds maximum parse size of ${maxFileBytes} bytes`,
            {
                statusCode: 413,
                filePath: classification.filePath,
                details: { byteLength: buffer.length, maxFileBytes }
            }
        );
    }

    if (isBinaryBuffer(buffer, binarySniffBytes)) {
        throw new CodeAnalysisError(
            "BINARY_FILE_SKIPPED",
            "Binary content detected in source file",
            { filePath: classification.filePath }
        );
    }

    const content = buffer.toString("utf8");

    if (exceedsMaxLineLength(content, maxLineLength)) {
        throw new CodeAnalysisError(
            "MINIFIED_FILE_SKIPPED",
            `Source file exceeds maximum line length of ${maxLineLength} characters`,
            {
                filePath: classification.filePath,
                details: { maxLineLength }
            }
        );
    }

    return {
        filePath: classification.filePath,
        language: classification.language,
        scriptKind: classification.scriptKind,
        isDeclarationFile: classification.isDeclarationFile,
        byteLength: buffer.length,
        content
    };
};
