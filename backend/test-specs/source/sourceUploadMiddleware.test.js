import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import multer from "multer";

import {
    BACKEND_ROOT,
    SOURCE_UPLOAD_CONFIG
} from "../../src/config/sourceIngestionConfig.js";
import {
    SourceUploadError,
    cleanupUploadedSource,
    createSourceZipUploadMiddleware
} from "../../src/middleware/sourceUploadMiddleware.js";
import {
    TempStorageError,
    ensureTempRoot
} from "../../src/utils/source/tempStorage.js";

const runMiddlewareThroughHttp = async (middleware, formData) => {
    let outcome;

    const server = http.createServer((req, res) => {
        middleware(req, res, (error) => {
            outcome = {
                error: error || null,
                file: req.file || null,
                sourceUploadDir: req.sourceUploadDir || null,
                req
            };
            res.statusCode = error ? 400 : 200;
            res.end(error ? error.message : "ok");
        });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
        await fetch(`http://127.0.0.1:${port}/upload`, {
            method: "POST",
            body: formData
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }

    return outcome;
};

describe("Source ZIP upload middleware", () => {
    let testRoot;
    let outsideDir;

    before(async () => {
        const base = await fs.mkdtemp(path.join(os.tmpdir(), "cg-upload-test-"));
        testRoot = path.join(base, "temp-root");
        outsideDir = path.join(base, "outside-dir");
        await fs.mkdir(outsideDir, { recursive: true });
        await ensureTempRoot({ root: testRoot });
    });

    after(async () => {
        if (testRoot) {
            await fs.rm(path.dirname(testRoot), { recursive: true, force: true });
        }
    });

    test("accepts a valid .zip upload in an isolated temp directory and cleans it up", async () => {
        const middleware = createSourceZipUploadMiddleware({ root: testRoot });
        const formData = new FormData();
        formData.append(
            "file",
            new Blob([Buffer.from("placeholder-bytes")], { type: "application/zip" }),
            "source.zip"
        );

        const outcome = await runMiddlewareThroughHttp(middleware, formData);

        assert.equal(outcome.error, null);
        assert.ok(outcome.file?.path);
        assert.ok(outcome.sourceUploadDir);
        assert.equal(path.dirname(outcome.file.path), outcome.sourceUploadDir);

        const cleanupResult = await cleanupUploadedSource(outcome.req, { root: testRoot });
        assert.equal(cleanupResult.cleaned, true);
        assert.equal(outcome.req.sourceUploadDir, null);

        const remaining = await fs.readdir(testRoot);
        assert.deepEqual(remaining, []);
    });

    test("rejects disallowed extensions and MIME types without leaving temp directories", async () => {
        const middleware = createSourceZipUploadMiddleware({ root: testRoot });

        const badExtForm = new FormData();
        badExtForm.append(
            "file",
            new Blob(["hello"], { type: "application/zip" }),
            "notes.txt"
        );
        const badExtOutcome = await runMiddlewareThroughHttp(middleware, badExtForm);
        assert.ok(badExtOutcome.error instanceof SourceUploadError);
        assert.equal(badExtOutcome.error.code, "INVALID_FILE_EXTENSION");
        assert.equal(badExtOutcome.sourceUploadDir, null);

        const badMimeForm = new FormData();
        badMimeForm.append(
            "file",
            new Blob(["hello"], { type: "text/plain" }),
            "source.zip"
        );
        const badMimeOutcome = await runMiddlewareThroughHttp(middleware, badMimeForm);
        assert.ok(badMimeOutcome.error instanceof SourceUploadError);
        assert.equal(badMimeOutcome.error.code, "INVALID_FILE_MIME_TYPE");
        assert.equal(badMimeOutcome.sourceUploadDir, null);

        const remaining = await fs.readdir(testRoot);
        assert.deepEqual(remaining, []);
    });

    test("cleans up temporary directory on Multer size-limit error", async () => {
        const middleware = createSourceZipUploadMiddleware({ root: testRoot });
        const oversizedPayload = Buffer.alloc(SOURCE_UPLOAD_CONFIG.MAX_FILE_SIZE_BYTES + 1024, 0x41);
        const formData = new FormData();
        formData.append(
            "file",
            new Blob([oversizedPayload], { type: "application/zip" }),
            "too-large.zip"
        );

        const outcome = await runMiddlewareThroughHttp(middleware, formData);

        assert.ok(outcome.error instanceof multer.MulterError);
        assert.equal(outcome.error.code, "LIMIT_FILE_SIZE");
        assert.equal(outcome.sourceUploadDir, null);

        const remaining = await fs.readdir(testRoot);
        assert.deepEqual(remaining, []);
    });

    test("cleans up temporary directory on unexpected additional files", async () => {
        const middleware = createSourceZipUploadMiddleware({ root: testRoot });

        // Single file under an unexpected field name triggers LIMIT_UNEXPECTED_FILE
        const wrongFieldForm = new FormData();
        wrongFieldForm.append(
            "extra",
            new Blob([Buffer.from("wrong")], { type: "application/zip" }),
            "wrong.zip"
        );

        const wrongFieldOutcome = await runMiddlewareThroughHttp(middleware, wrongFieldForm);
        assert.ok(wrongFieldOutcome.error instanceof multer.MulterError);
        assert.equal(wrongFieldOutcome.error.code, "LIMIT_UNEXPECTED_FILE");
        assert.equal(wrongFieldOutcome.sourceUploadDir, null);

        // Extra file under an unexpected field name triggers LIMIT_FILE_COUNT (limits.files = 1)
        const extraFieldForm = new FormData();
        extraFieldForm.append(
            "file",
            new Blob([Buffer.from("first")], { type: "application/zip" }),
            "first.zip"
        );
        extraFieldForm.append(
            "extra",
            new Blob([Buffer.from("second")], { type: "application/zip" }),
            "second.zip"
        );

        const extraFieldOutcome = await runMiddlewareThroughHttp(middleware, extraFieldForm);
        assert.ok(extraFieldOutcome.error instanceof multer.MulterError);
        assert.equal(extraFieldOutcome.error.code, "LIMIT_FILE_COUNT");
        assert.equal(extraFieldOutcome.sourceUploadDir, null);

        // Two files under the allowed "file" field name trigger LIMIT_FILE_COUNT
        const multiFileForm = new FormData();
        multiFileForm.append(
            "file",
            new Blob([Buffer.from("first")], { type: "application/zip" }),
            "first.zip"
        );
        multiFileForm.append(
            "file",
            new Blob([Buffer.from("second")], { type: "application/zip" }),
            "second.zip"
        );

        const multiFileOutcome = await runMiddlewareThroughHttp(middleware, multiFileForm);
        assert.ok(multiFileOutcome.error instanceof multer.MulterError);
        assert.equal(multiFileOutcome.error.code, "LIMIT_FILE_COUNT");
        assert.equal(multiFileOutcome.sourceUploadDir, null);

        const remaining = await fs.readdir(testRoot);
        assert.deepEqual(remaining, []);
    });

    test("does not leave abandoned directories on storage failure", async () => {
        // Case 1: temp root configured inside backend workspace
        const badRootMiddleware = createSourceZipUploadMiddleware({
            root: path.join(BACKEND_ROOT, "forbidden-temp-root")
        });
        const badRootForm = new FormData();
        badRootForm.append(
            "file",
            new Blob([Buffer.from("zip")], { type: "application/zip" }),
            "source.zip"
        );
        const badRootOutcome = await runMiddlewareThroughHttp(badRootMiddleware, badRootForm);
        assert.ok(badRootOutcome.error instanceof TempStorageError);
        assert.equal(badRootOutcome.error.code, "ROOT_INSIDE_WORKSPACE");

        // Case 2: realpath failure after mkdir inside valid temp root
        const middleware = createSourceZipUploadMiddleware({ root: testRoot });
        const originalRealpath = fs.realpath.bind(fs);
        const storageFailure = new Error("simulated storage realpath failure");
        const realpathMock = mock.method(fs, "realpath", async (target, ...args) => {
            if (path.basename(target).startsWith("cg-zip-")) {
                throw storageFailure;
            }
            return originalRealpath(target, ...args);
        });

        try {
            const formData = new FormData();
            formData.append(
                "file",
                new Blob([Buffer.from("zip")], { type: "application/zip" }),
                "source.zip"
            );
            const outcome = await runMiddlewareThroughHttp(middleware, formData);
            assert.equal(outcome.error, storageFailure);
            assert.equal(outcome.sourceUploadDir, null);
        } finally {
            realpathMock.mock.restore();
        }

        const remaining = await fs.readdir(testRoot);
        assert.deepEqual(remaining, []);
    });

    test("cleanupUploadedSource refuses to delete paths outside the designated temp root", async () => {
        const sentinelFile = path.join(outsideDir, "keep.txt");
        await fs.writeFile(sentinelFile, "do not delete", "utf8");

        const fakeReq = { sourceUploadDir: outsideDir };

        await assert.rejects(
            () => cleanupUploadedSource(fakeReq, { root: testRoot }),
            (error) => error instanceof TempStorageError && error.code === "PATH_OUTSIDE_ROOT"
        );

        assert.equal(fakeReq.sourceUploadDir, outsideDir);
        assert.equal(await fs.readFile(sentinelFile, "utf8"), "do not delete");
    });

    test("preserves primary upload error and attaches cleanupError when late directory cleanup fails", async () => {
        const middleware = createSourceZipUploadMiddleware({ root: testRoot });
        const beforeEntries = new Set(await fs.readdir(testRoot));
        const originalRealpath = fs.realpath.bind(fs);
        const originalRm = fs.rm.bind(fs);
        const lateCleanupFailure = new Error("simulated late cleanup failure");
        const consoleErrors = [];
        const unhandledRejections = [];
        let rmAttempted = false;
        let sawLateCleanupLog = false;
        let outcome;
        let releaseRealpath;
        const realpathGate = new Promise((resolve) => {
            releaseRealpath = resolve;
        });
        let signalRealpathEntered;
        const realpathEntered = new Promise((resolve) => {
            signalRealpathEntered = resolve;
        });

        const onUnhandledRejection = (reason) => {
            unhandledRejections.push(reason);
        };
        process.on("unhandledRejection", onUnhandledRejection);

        // Pause createTempDirectory so the client abort settles Multer via
        // abortWithError(err, true) before directory creation completes.
        const realpathMock = mock.method(fs, "realpath", async (target, ...args) => {
            if (path.basename(target).startsWith("cg-zip-")) {
                signalRealpathEntered();
                await realpathGate;
            }
            return originalRealpath(target, ...args);
        });
        const rmMock = mock.method(fs, "rm", async (target, ...args) => {
            if (path.basename(target).startsWith("cg-zip-")) {
                rmAttempted = true;
                throw lateCleanupFailure;
            }
            return originalRm(target, ...args);
        });
        const consoleMock = mock.method(console, "error", (...args) => {
            consoleErrors.push(args);
            if (String(args[0]).includes("late-created")) {
                sawLateCleanupLog = true;
            }
        });

        let middlewareFinished;
        const done = new Promise((resolve) => {
            middlewareFinished = resolve;
        });

        const server = http.createServer((req, res) => {
            req.once("close", () => {
                setImmediate(releaseRealpath);
            });

            middleware(req, res, (error) => {
                outcome = {
                    error: error || null,
                    sourceUploadDir: req.sourceUploadDir || null
                };
                if (!res.destroyed && !res.writableEnded) {
                    res.statusCode = 400;
                    res.end(error ? error.message : "ok");
                }
                middlewareFinished();
            });
        });

        try {
            await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
            const { port } = server.address();
            const boundary = "----cg-late-cleanup-boundary";
            const filePart = Buffer.from(
                `--${boundary}\r\n` +
                `Content-Disposition: form-data; name="file"; filename="late.zip"\r\n` +
                `Content-Type: application/zip\r\n\r\n` +
                `partial-content`
            );

            const clientReq = http.request({
                host: "127.0.0.1",
                port,
                path: "/upload",
                method: "POST",
                headers: {
                    "Content-Type": `multipart/form-data; boundary=${boundary}`
                }
            });
            clientReq.on("error", () => {
                // Expected when aborting the request mid-upload.
            });
            clientReq.write(filePart);

            await realpathEntered;
            clientReq.destroy();

            await done;

            assert.equal(rmAttempted, true);
            assert.equal(sawLateCleanupLog, true);
            assert.ok(outcome.error instanceof Error);
            assert.notEqual(outcome.error.code, "UPLOAD_ABORTED");
            assert.equal(outcome.error.cleanupError, lateCleanupFailure);
            assert.equal(outcome.sourceUploadDir, null);
            assert.equal(unhandledRejections.length, 0);
        } finally {
            releaseRealpath();
            await new Promise((resolve) => server.close(resolve));
            realpathMock.mock.restore();
            rmMock.mock.restore();
            consoleMock.mock.restore();
            process.off("unhandledRejection", onUnhandledRejection);

            const afterEntries = await fs.readdir(testRoot);
            for (const entry of afterEntries) {
                if (!beforeEntries.has(entry)) {
                    await originalRm(path.join(testRoot, entry), { recursive: true, force: true });
                }
            }
        }
    });
});
