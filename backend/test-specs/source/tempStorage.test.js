import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
    BACKEND_ROOT,
    REPOSITORY_ROOT,
    SOURCE_INGESTION_LIMITS,
    SOURCE_TEMP_STORAGE
} from "../../src/config/sourceIngestionConfig.js";
import {
    TempStorageError,
    cleanupTempDirectory,
    createTempDirectory,
    ensureTempRoot,
    getSourceTempRoot,
    isPathInsideRoot,
    withTempDirectory
} from "../../src/utils/source/tempStorage.js";

describe("Source ingestion configuration constants", () => {
    test("defines frozen positive ingestion limits", () => {
        assert.equal(Object.isFrozen(SOURCE_INGESTION_LIMITS), true);

        const requiredKeys = [
            "MAX_COMPRESSED_ZIP_BYTES",
            "MAX_EXTRACTED_TOTAL_BYTES",
            "MAX_EXTRACTED_FILE_BYTES",
            "MAX_ARCHIVE_ENTRY_COUNT",
            "MAX_DIRECTORY_DEPTH",
            "MAX_COMPRESSION_RATIO"
        ];

        for (const key of requiredKeys) {
            assert.equal(typeof SOURCE_INGESTION_LIMITS[key], "number");
            assert.ok(Number.isFinite(SOURCE_INGESTION_LIMITS[key]));
            assert.ok(SOURCE_INGESTION_LIMITS[key] > 0);
        }

        assert.ok(
            SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES <=
            SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_TOTAL_BYTES
        );
    });

    test("default temp root is located outside repository and backend web root", () => {
        const defaultRoot = getSourceTempRoot(SOURCE_TEMP_STORAGE.DEFAULT_ROOT_DIR);

        assert.equal(
            isPathInsideRoot(REPOSITORY_ROOT, defaultRoot, { allowEqual: true }),
            false
        );
        assert.equal(
            isPathInsideRoot(BACKEND_ROOT, defaultRoot, { allowEqual: true }),
            false
        );
    });

    test("rejects temp root inside repository or backend directory", () => {
        assert.throws(
            () => getSourceTempRoot(path.join(BACKEND_ROOT, "tmp-uploads")),
            (error) => error instanceof TempStorageError && error.code === "ROOT_INSIDE_WORKSPACE"
        );

        assert.throws(
            () => getSourceTempRoot(REPOSITORY_ROOT),
            (error) => error instanceof TempStorageError && error.code === "ROOT_INSIDE_WORKSPACE"
        );
    });
});

describe("Temporary source storage utility", () => {
    let testRoot;
    let outsideDir;

    before(async () => {
        const base = await fs.mkdtemp(path.join(os.tmpdir(), "cg-test-suite-"));
        testRoot = path.join(base, "temp-root");
        outsideDir = path.join(base, "outside-dir");
        await fs.mkdir(outsideDir, { recursive: true });
    });

    after(async () => {
        if (testRoot) {
            const suiteBase = path.dirname(testRoot);
            await fs.rm(suiteBase, { recursive: true, force: true });
        }
    });

    test("creates a temporary directory inside the designated root and outside repo", async () => {
        const dirPath = await createTempDirectory({ root: testRoot });

        try {
            const stats = await fs.lstat(dirPath);
            const canonicalRoot = await ensureTempRoot({ root: testRoot });

            assert.equal(stats.isDirectory(), true);
            assert.equal(stats.isSymbolicLink(), false);
            assert.equal(
                isPathInsideRoot(canonicalRoot, dirPath, { allowEqual: false }),
                true
            );
            assert.equal(
                isPathInsideRoot(REPOSITORY_ROOT, dirPath, { allowEqual: true }),
                false
            );

            if (process.platform !== "win32") {
                assert.equal(stats.mode & 0o777, SOURCE_TEMP_STORAGE.DIR_MODE);
            }
        } finally {
            await cleanupTempDirectory(dirPath, { root: testRoot });
        }
    });

    test("generates unique, unpredictable directory names", async () => {
        const created = await Promise.all(
            Array.from({ length: 10 }, () => createTempDirectory({ root: testRoot }))
        );

        try {
            const names = created.map((dirPath) => path.basename(dirPath));
            const uniqueNames = new Set(names);

            assert.equal(uniqueNames.size, created.length);

            const expectedPattern = new RegExp(
                `^${SOURCE_TEMP_STORAGE.DIR_PREFIX}[0-9a-f]{${SOURCE_TEMP_STORAGE.RANDOM_BYTES_LENGTH * 2}}$`
            );

            for (const name of names) {
                assert.match(name, expectedPattern);
            }
        } finally {
            await Promise.all(
                created.map((dirPath) => cleanupTempDirectory(dirPath, { root: testRoot }))
            );
        }
    });

    test("rejects invalid temporary directory prefixes", async () => {
        await assert.rejects(
            () => createTempDirectory({ root: testRoot, prefix: "../escape" }),
            (error) => error instanceof TempStorageError && error.code === "INVALID_PREFIX"
        );
    });

    test("cleans up a valid temporary directory including nested files", async () => {
        const dirPath = await createTempDirectory({ root: testRoot });
        const nestedDir = path.join(dirPath, "src", "api");
        const nestedFile = path.join(nestedDir, "client.js");

        await fs.mkdir(nestedDir, { recursive: true });
        await fs.writeFile(nestedFile, "export const x = 1;\n", "utf8");

        const result = await cleanupTempDirectory(dirPath, { root: testRoot });

        assert.equal(result.cleaned, true);
        assert.equal(result.existed, true);

        await assert.rejects(() => fs.access(dirPath), { code: "ENOENT" });
    });

    test("handles missing directories inside the designated root gracefully", async () => {
        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const missingDir = path.join(canonicalRoot, "cg-src-does-not-exist");

        const result = await cleanupTempDirectory(missingDir, { root: testRoot });

        assert.equal(result.cleaned, false);
        assert.equal(result.existed, false);
    });

    test("rejects cleanup paths outside the designated root", async () => {
        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const siblingPrefixDir = `${canonicalRoot}-sibling`;
        const traversalPath = path.join(canonicalRoot, "..", "outside-dir");

        const invalidTargets = [
            canonicalRoot,
            outsideDir,
            traversalPath,
            siblingPrefixDir,
            path.join(canonicalRoot, "..", "nonexistent-outside"),
            ""
        ];

        for (const target of invalidTargets) {
            await assert.rejects(
                () => cleanupTempDirectory(target, { root: testRoot }),
                (error) => error instanceof TempStorageError
            );
        }

        // Reject null bytes
        await assert.rejects(
            () => cleanupTempDirectory(`${canonicalRoot}${path.sep}bad\0name`, { root: testRoot }),
            (error) => error instanceof TempStorageError && error.code === "INVALID_PATH"
        );

        // Verify outside directory was never deleted
        const outsideStats = await fs.stat(outsideDir);
        assert.equal(outsideStats.isDirectory(), true);
    });

    test("rejects cleanup of a symbolic link placed inside the root", async (t) => {
        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const linkPath = path.join(canonicalRoot, "cg-src-symlink-test");
        const sentinelFile = path.join(outsideDir, "sentinel.txt");
        await fs.writeFile(sentinelFile, "keep me", "utf8");

        try {
            await fs.symlink(
                outsideDir,
                linkPath,
                process.platform === "win32" ? "junction" : "dir"
            );
        } catch (error) {
            t.skip(`Unable to create symlink in this environment: ${error.code}`);
            return;
        }

        try {
            await assert.rejects(
                () => cleanupTempDirectory(linkPath, { root: testRoot }),
                (error) => error instanceof TempStorageError && error.code === "SYMLINK_REJECTED"
            );

            // Sentinel file outside root must remain intact
            assert.equal(await fs.readFile(sentinelFile, "utf8"), "keep me");
        } finally {
            await fs.unlink(linkPath).catch(() => {});
            await fs.unlink(sentinelFile).catch(() => {});
        }
    });

    test("withTempDirectory cleans up even when callback throws", async () => {
        let capturedDir;

        await assert.rejects(
            () =>
                withTempDirectory(
                    async (dirPath) => {
                        capturedDir = dirPath;
                        await fs.writeFile(path.join(dirPath, "data.txt"), "temp", "utf8");
                        throw new Error("simulated failure");
                    },
                    { root: testRoot }
                ),
            { message: "simulated failure" }
        );

        assert.ok(capturedDir);
        await assert.rejects(() => fs.access(capturedDir), { code: "ENOENT" });
    });

    test("rolls back created directory and preserves error if realpath fails", async () => {
        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const beforeEntries = await fs.readdir(canonicalRoot);
        const originalRealpath = fs.realpath.bind(fs);
        const realpathError = new Error("simulated realpath failure");

        const realpathMock = mock.method(fs, "realpath", async (target, ...args) => {
            if (path.basename(target).startsWith(SOURCE_TEMP_STORAGE.DIR_PREFIX)) {
                throw realpathError;
            }
            return originalRealpath(target, ...args);
        });

        try {
            await assert.rejects(
                () => createTempDirectory({ root: testRoot }),
                (error) => error === realpathError
            );
        } finally {
            realpathMock.mock.restore();
        }

        const afterEntries = await fs.readdir(canonicalRoot);
        assert.deepEqual(afterEntries, beforeEntries);
    });

    test("rolls back created directory and preserves error if chmod fails", async (t) => {
        if (process.platform === "win32") {
            t.skip("POSIX chmod is not executed on win32");
            return;
        }

        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const beforeEntries = await fs.readdir(canonicalRoot);
        const originalChmod = fs.chmod.bind(fs);
        const chmodError = new Error("simulated chmod failure");

        const chmodMock = mock.method(fs, "chmod", async (target, ...args) => {
            if (path.basename(target).startsWith(SOURCE_TEMP_STORAGE.DIR_PREFIX)) {
                throw chmodError;
            }
            return originalChmod(target, ...args);
        });

        try {
            await assert.rejects(
                () => createTempDirectory({ root: testRoot }),
                (error) => error === chmodError
            );
        } finally {
            chmodMock.mock.restore();
        }

        const afterEntries = await fs.readdir(canonicalRoot);
        assert.deepEqual(afterEntries, beforeEntries);
    });

    test("preserves original creation error and attaches cleanupError if rollback also fails", async () => {
        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const beforeEntries = new Set(await fs.readdir(canonicalRoot));
        const originalRealpath = fs.realpath.bind(fs);
        const originalRm = fs.rm.bind(fs);
        const realpathError = new Error("simulated realpath failure");
        const rmError = new Error("simulated rollback rm failure");
        const consoleErrors = [];

        const realpathMock = mock.method(fs, "realpath", async (target, ...args) => {
            if (path.basename(target).startsWith(SOURCE_TEMP_STORAGE.DIR_PREFIX)) {
                throw realpathError;
            }
            return originalRealpath(target, ...args);
        });
        const rmMock = mock.method(fs, "rm", async (target, ...args) => {
            if (path.basename(target).startsWith(SOURCE_TEMP_STORAGE.DIR_PREFIX)) {
                throw rmError;
            }
            return originalRm(target, ...args);
        });
        const consoleMock = mock.method(console, "error", (...args) => {
            consoleErrors.push(args);
        });

        try {
            await assert.rejects(
                () => createTempDirectory({ root: testRoot }),
                (error) => error === realpathError && error.cleanupError === rmError
            );
            assert.ok(consoleErrors.length >= 1);
        } finally {
            realpathMock.mock.restore();
            rmMock.mock.restore();
            consoleMock.mock.restore();
        }

        // Clean up the directory left behind by the simulated rm failure
        const afterEntries = await fs.readdir(canonicalRoot);
        for (const entry of afterEntries) {
            if (!beforeEntries.has(entry)) {
                await cleanupTempDirectory(path.join(canonicalRoot, entry), { root: testRoot });
            }
        }
    });

    test("withTempDirectory preserves callback error and attaches cleanupError when both fail", async () => {
        const callbackError = new Error("callback exploded");
        const rmError = new Error("cleanup exploded");
        const originalRm = fs.rm.bind(fs);
        let capturedDir;
        const consoleErrors = [];

        const rmMock = mock.method(fs, "rm", async (target, ...args) => {
            if (capturedDir && path.resolve(target) === path.resolve(capturedDir)) {
                throw rmError;
            }
            return originalRm(target, ...args);
        });
        const consoleMock = mock.method(console, "error", (...args) => {
            consoleErrors.push(args);
        });

        try {
            await assert.rejects(
                () =>
                    withTempDirectory(
                        async (dirPath) => {
                            capturedDir = dirPath;
                            throw callbackError;
                        },
                        { root: testRoot }
                    ),
                (error) => error === callbackError && error.cleanupError === rmError
            );
            assert.ok(consoleErrors.length >= 1);
        } finally {
            rmMock.mock.restore();
            consoleMock.mock.restore();
            if (capturedDir) {
                await cleanupTempDirectory(capturedDir, { root: testRoot });
            }
        }
    });

    test("withTempDirectory throws CLEANUP_FAILED when callback succeeds but cleanup fails", async () => {
        const rmError = new Error("disk busy");
        const originalRm = fs.rm.bind(fs);
        let capturedDir;

        const rmMock = mock.method(fs, "rm", async (target, ...args) => {
            if (capturedDir && path.resolve(target) === path.resolve(capturedDir)) {
                throw rmError;
            }
            return originalRm(target, ...args);
        });

        try {
            await assert.rejects(
                () =>
                    withTempDirectory(
                        async (dirPath) => {
                            capturedDir = dirPath;
                            return "should-not-succeed";
                        },
                        { root: testRoot }
                    ),
                (error) =>
                    error instanceof TempStorageError &&
                    error.code === "CLEANUP_FAILED" &&
                    error.cause === rmError &&
                    error.cleanupError === rmError &&
                    error.tempDir === capturedDir
            );
        } finally {
            rmMock.mock.restore();
            if (capturedDir) {
                await cleanupTempDirectory(capturedDir, { root: testRoot });
            }
        }
    });

    test("does not recursively delete unverified directory when lstat fails after mkdir", async () => {
        const canonicalRoot = await ensureTempRoot({ root: testRoot });
        const beforeEntries = new Set(await fs.readdir(canonicalRoot));
        const originalLstat = fs.lstat.bind(fs);
        const originalRm = fs.rm.bind(fs);
        const lstatError = new Error("simulated post-mkdir lstat failure");
        const rmCalls = [];
        const consoleErrors = [];

        const lstatMock = mock.method(fs, "lstat", async (target, ...args) => {
            if (path.basename(target).startsWith(SOURCE_TEMP_STORAGE.DIR_PREFIX)) {
                throw lstatError;
            }
            return originalLstat(target, ...args);
        });
        const rmMock = mock.method(fs, "rm", async (target, ...args) => {
            rmCalls.push(target);
            return originalRm(target, ...args);
        });
        const consoleMock = mock.method(console, "error", (...args) => {
            consoleErrors.push(args);
        });

        try {
            await assert.rejects(
                () => createTempDirectory({ root: testRoot }),
                (error) =>
                    error === lstatError &&
                    error.cleanupError instanceof TempStorageError &&
                    error.cleanupError.code === "IDENTITY_UNVERIFIED"
            );

            assert.equal(rmCalls.length, 0);
            assert.ok(consoleErrors.length >= 1);

            const afterEntries = await fs.readdir(canonicalRoot);
            const createdDirs = afterEntries.filter((entry) => !beforeEntries.has(entry));
            assert.equal(createdDirs.length, 1);
        } finally {
            lstatMock.mock.restore();
            rmMock.mock.restore();
            consoleMock.mock.restore();

            const afterEntries = await fs.readdir(canonicalRoot);
            for (const entry of afterEntries) {
                if (!beforeEntries.has(entry)) {
                    await cleanupTempDirectory(path.join(canonicalRoot, entry), { root: testRoot });
                }
            }
        }
    });
});
