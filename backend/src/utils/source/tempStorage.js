import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import {
    BACKEND_ROOT,
    REPOSITORY_ROOT,
    SOURCE_TEMP_STORAGE
} from "../../config/sourceIngestionConfig.js";

const PREFIX_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;
const MAX_DIR_CREATE_RETRIES = 3;

export class TempStorageError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "TempStorageError";
        this.code = code;
    }
}

const normalizeForComparison = (targetPath) => {
    const resolved = path.resolve(targetPath);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

const assertValidPathString = (value, label) => {
    if (typeof value !== "string" || value.trim().length === 0) {
        throw new TempStorageError(
            "INVALID_PATH",
            `${label} must be a non-empty string`
        );
    }

    if (value.includes("\0")) {
        throw new TempStorageError(
            "INVALID_PATH",
            `${label} must not contain null bytes`
        );
    }
};

export const isPathInsideRoot = (rootDir, targetPath, { allowEqual = false } = {}) => {
    const normalizedRoot = normalizeForComparison(rootDir);
    const normalizedTarget = normalizeForComparison(targetPath);

    const relative = path.relative(normalizedRoot, normalizedTarget);

    if (relative === "") {
        return allowEqual;
    }

    if (
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
    ) {
        return false;
    }

    return true;
};

const isFilesystemRoot = (resolvedPath) => {
    return normalizeForComparison(path.parse(resolvedPath).root) ===
        normalizeForComparison(resolvedPath);
};

export const getSourceTempRoot = (customRoot) => {
    const configuredRoot = customRoot ?? process.env.SOURCE_TEMP_ROOT ?? SOURCE_TEMP_STORAGE.DEFAULT_ROOT_DIR;

    assertValidPathString(configuredRoot, "Temporary storage root");

    const resolvedRoot = path.resolve(configuredRoot);

    if (isFilesystemRoot(resolvedRoot)) {
        throw new TempStorageError(
            "INVALID_ROOT",
            "Temporary storage root cannot be a filesystem root directory"
        );
    }

    if (
        isPathInsideRoot(REPOSITORY_ROOT, resolvedRoot, { allowEqual: true }) ||
        isPathInsideRoot(BACKEND_ROOT, resolvedRoot, { allowEqual: true })
    ) {
        throw new TempStorageError(
            "ROOT_INSIDE_WORKSPACE",
            "Temporary storage root must be located outside the repository and web root"
        );
    }

    return resolvedRoot;
};

const resolveExistingCanonicalRoot = async (resolvedRoot) => {
    try {
        const stats = await fs.lstat(resolvedRoot);

        if (stats.isSymbolicLink()) {
            throw new TempStorageError(
                "SYMLINK_REJECTED",
                "Temporary storage root must not be a symbolic link"
            );
        }

        if (!stats.isDirectory()) {
            throw new TempStorageError(
                "NOT_A_DIRECTORY",
                "Temporary storage root exists but is not a directory"
            );
        }

        return await fs.realpath(resolvedRoot);
    } catch (error) {
        if (error.code === "ENOENT") {
            return null;
        }
        throw error;
    }
};

const assertNotInsideWorkspace = (candidatePath, label) => {
    if (
        isPathInsideRoot(REPOSITORY_ROOT, candidatePath, { allowEqual: true }) ||
        isPathInsideRoot(BACKEND_ROOT, candidatePath, { allowEqual: true })
    ) {
        throw new TempStorageError(
            "ROOT_INSIDE_WORKSPACE",
            `${label} must be located outside the repository and web root`
        );
    }
};

export const ensureTempRoot = async (options = {}) => {
    const resolvedRoot = getSourceTempRoot(options.root);

    await fs.mkdir(resolvedRoot, {
        recursive: true,
        mode: SOURCE_TEMP_STORAGE.DIR_MODE
    });

    const canonicalRoot = await resolveExistingCanonicalRoot(resolvedRoot);

    if (!canonicalRoot) {
        throw new TempStorageError(
            "INVALID_ROOT",
            "Failed to initialize temporary storage root directory"
        );
    }

    assertNotInsideWorkspace(canonicalRoot, "Temporary storage root");

    if (process.platform !== "win32") {
        await fs.chmod(canonicalRoot, SOURCE_TEMP_STORAGE.DIR_MODE);
    }

    return canonicalRoot;
};

const validatePrefix = (prefix) => {
    if (prefix === undefined) {
        return SOURCE_TEMP_STORAGE.DIR_PREFIX;
    }

    if (typeof prefix !== "string" || !PREFIX_PATTERN.test(prefix)) {
        throw new TempStorageError(
            "INVALID_PREFIX",
            "Temporary directory prefix must match /^[a-zA-Z0-9_-]{1,32}$/"
        );
    }

    return prefix;
};

const removeCreatedDirectory = async (canonicalRoot, candidatePath, createdStats) => {
    if (!isPathInsideRoot(canonicalRoot, candidatePath, { allowEqual: false })) {
        throw new TempStorageError(
            "PATH_OUTSIDE_ROOT",
            "Refusing to remove a created directory outside the designated root"
        );
    }

    if (!createdStats) {
        throw new TempStorageError(
            "IDENTITY_UNVERIFIED",
            "Refusing to remove directory because its identity and ownership could not be verified"
        );
    }

    let currentStats;
    try {
        currentStats = await fs.lstat(candidatePath);
    } catch (error) {
        if (error.code === "ENOENT") {
            return;
        }
        throw error;
    }

    if (currentStats.isSymbolicLink()) {
        throw new TempStorageError(
            "SYMLINK_REJECTED",
            "Refusing to remove a symbolic link during creation rollback"
        );
    }

    if (!currentStats.isDirectory()) {
        throw new TempStorageError(
            "NOT_A_DIRECTORY",
            "Refusing to remove a non-directory during creation rollback"
        );
    }

    if (
        currentStats.dev !== createdStats.dev ||
        currentStats.ino !== createdStats.ino
    ) {
        throw new TempStorageError(
            "OWNERSHIP_MISMATCH",
            "Directory identity changed before creation rollback"
        );
    }

    if (
        typeof process.getuid === "function" &&
        currentStats.uid !== process.getuid()
    ) {
        throw new TempStorageError(
            "OWNERSHIP_MISMATCH",
            "Refusing to remove a directory not owned by the current process user"
        );
    }

    await fs.rm(candidatePath, {
        recursive: true,
        force: false,
        maxRetries: 3,
        retryDelay: 25
    });
};

export const createTempDirectory = async (options = {}) => {
    const prefix = validatePrefix(options.prefix);
    const canonicalRoot = await ensureTempRoot({ root: options.root });

    for (let attempt = 0; attempt < MAX_DIR_CREATE_RETRIES; attempt += 1) {
        const randomSegment = crypto
            .randomBytes(SOURCE_TEMP_STORAGE.RANDOM_BYTES_LENGTH)
            .toString("hex");
        const candidatePath = path.join(canonicalRoot, `${prefix}${randomSegment}`);

        if (!isPathInsideRoot(canonicalRoot, candidatePath, { allowEqual: false })) {
            throw new TempStorageError(
                "PATH_OUTSIDE_ROOT",
                "Generated temporary directory path escaped the designated root"
            );
        }

        let directoryCreated = false;
        let createdStats = null;

        try {
            await fs.mkdir(candidatePath, {
                recursive: false,
                mode: SOURCE_TEMP_STORAGE.DIR_MODE
            });
            directoryCreated = true;

            createdStats = await fs.lstat(candidatePath);

            if (createdStats.isSymbolicLink() || !createdStats.isDirectory()) {
                throw new TempStorageError(
                    "INVALID_DIRECTORY",
                    "Created temporary entry is not a regular directory"
                );
            }

            if (process.platform !== "win32") {
                await fs.chmod(candidatePath, SOURCE_TEMP_STORAGE.DIR_MODE);
            }

            return await fs.realpath(candidatePath);
        } catch (error) {
            if (error.code === "EEXIST" && !directoryCreated && attempt < MAX_DIR_CREATE_RETRIES - 1) {
                continue;
            }

            if (directoryCreated) {
                try {
                    await removeCreatedDirectory(canonicalRoot, candidatePath, createdStats);
                } catch (cleanupError) {
                    console.error(
                        "Failed to roll back temporary directory after creation error:",
                        cleanupError
                    );
                    if (
                        error &&
                        typeof error === "object" &&
                        Object.isExtensible(error)
                    ) {
                        error.cleanupError = cleanupError;
                    }
                }
            }

            throw error;
        }
    }

    throw new TempStorageError(
        "CREATE_FAILED",
        "Unable to create a unique temporary directory"
    );
};

export const cleanupTempDirectory = async (targetPath, options = {}) => {
    assertValidPathString(targetPath, "Cleanup target path");

    const resolvedRoot = getSourceTempRoot(options.root);
    const resolvedTarget = path.resolve(targetPath);
    const canonicalRoot = await resolveExistingCanonicalRoot(resolvedRoot);

    const allowedByResolvedRoot = isPathInsideRoot(resolvedRoot, resolvedTarget, {
        allowEqual: false
    });
    const allowedByCanonicalRoot = canonicalRoot
        ? isPathInsideRoot(canonicalRoot, resolvedTarget, { allowEqual: false })
        : false;

    if (!allowedByResolvedRoot && !allowedByCanonicalRoot) {
        throw new TempStorageError(
            "PATH_OUTSIDE_ROOT",
            "Refusing to delete a path outside the designated temporary storage root"
        );
    }

    let stats;
    try {
        stats = await fs.lstat(resolvedTarget);
    } catch (error) {
        if (error.code === "ENOENT") {
            return {
                cleaned: false,
                existed: false,
                path: resolvedTarget
            };
        }
        throw error;
    }

    if (stats.isSymbolicLink()) {
        throw new TempStorageError(
            "SYMLINK_REJECTED",
            "Refusing to recursively delete a symbolic link"
        );
    }

    if (!stats.isDirectory()) {
        throw new TempStorageError(
            "NOT_A_DIRECTORY",
            "Cleanup target must be a directory"
        );
    }

    if (!canonicalRoot) {
        throw new TempStorageError(
            "PATH_OUTSIDE_ROOT",
            "Temporary storage root does not exist for target cleanup verification"
        );
    }

    const canonicalTarget = await fs.realpath(resolvedTarget);

    if (!isPathInsideRoot(canonicalRoot, canonicalTarget, { allowEqual: false })) {
        throw new TempStorageError(
            "PATH_OUTSIDE_ROOT",
            "Resolved cleanup target lies outside the designated temporary storage root"
        );
    }

    try {
        await fs.rm(canonicalTarget, {
            recursive: true,
            force: false,
            maxRetries: 3,
            retryDelay: 25
        });
    } catch (error) {
        if (error.code === "ENOENT") {
            return {
                cleaned: false,
                existed: false,
                path: canonicalTarget
            };
        }
        throw error;
    }

    return {
        cleaned: true,
        existed: true,
        path: canonicalTarget
    };
};

export const withTempDirectory = async (callback, options = {}) => {
    const tempDir = await createTempDirectory(options);
    let callbackSucceeded = false;
    let callbackResult;
    let callbackError;

    try {
        callbackResult = await callback(tempDir);
        callbackSucceeded = true;
    } catch (error) {
        callbackError = error;
    }

    try {
        await cleanupTempDirectory(tempDir, { root: options.root });
    } catch (cleanupError) {
        if (callbackSucceeded) {
            const wrappedError = new TempStorageError(
                "CLEANUP_FAILED",
                `Temporary directory cleanup failed: ${cleanupError.message}`
            );
            wrappedError.cause = cleanupError;
            wrappedError.cleanupError = cleanupError;
            wrappedError.tempDir = tempDir;
            throw wrappedError;
        }

        console.error(
            "Failed to clean up temporary source directory after callback error:",
            cleanupError
        );

        if (
            callbackError &&
            typeof callbackError === "object" &&
            Object.isExtensible(callbackError)
        ) {
            callbackError.cleanupError = cleanupError;
        }
    }

    if (!callbackSucceeded) {
        throw callbackError;
    }

    return callbackResult;
};
