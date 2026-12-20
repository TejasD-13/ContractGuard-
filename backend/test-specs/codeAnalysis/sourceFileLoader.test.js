import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import { loadAnalyzableSourceFile } from "../../src/services/codeAnalysis/sourceFileLoader.js";

describe("Source file loader", () => {
    let baseDir;
    let extractionRoot;
    let outsideDir;

    before(async () => {
        baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-loader-test-"));
        extractionRoot = path.join(baseDir, "extracted");
        outsideDir = path.join(baseDir, "outside");
        await fs.mkdir(path.join(extractionRoot, "src", "api"), { recursive: true });
        await fs.mkdir(outsideDir, { recursive: true });
    });

    after(async () => {
        if (baseDir) {
            await fs.rm(baseDir, { recursive: true, force: true });
        }
    });

    test("loads a valid JS/TS file inside the extraction root", async () => {
        const rel = "src/api/client.ts";
        const content = "export const getOrders = () => fetch('/orders');\n";
        await fs.writeFile(path.join(extractionRoot, rel), content, "utf8");

        const loaded = await loadAnalyzableSourceFile({
            extractionRoot,
            relativePath: rel
        });

        assert.equal(loaded.filePath, rel);
        assert.equal(loaded.language, "ts");
        assert.equal(loaded.scriptKind, "TS");
        assert.equal(loaded.content, content);
        assert.equal(loaded.byteLength, Buffer.byteLength(content, "utf8"));
    });

    test("rejects traversal and absolute paths without exposing extraction root", async () => {
        for (const badPath of ["../outside/secret.js", "/etc/passwd", "C:/secret.js"]) {
            await assert.rejects(
                () =>
                    loadAnalyzableSourceFile({
                        extractionRoot,
                        relativePath: badPath
                    }),
                (error) => {
                    assert.ok(error instanceof CodeAnalysisError);
                    assert.equal(error.code, "INVALID_SOURCE_PATH");
                    assert.equal(error.message.includes(extractionRoot), false);
                    if (error.filePath) {
                        assert.equal(error.filePath.includes(extractionRoot), false);
                    }
                    return true;
                }
            );
        }
    });

    test("rejects symbolic links pointing outside the extraction root", async (t) => {
        const outsideFile = path.join(outsideDir, "secret.js");
        const linkPath = path.join(extractionRoot, "src", "link.js");
        await fs.writeFile(outsideFile, "export const secret = true;\n", "utf8");

        try {
            await fs.symlink(outsideFile, linkPath, "file");
        } catch (error) {
            t.skip(`Unable to create file symlink in this environment: ${error.code}`);
            return;
        }

        await assert.rejects(
            () =>
                loadAnalyzableSourceFile({
                    extractionRoot,
                    relativePath: "src/link.js"
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "SYMLINK_REJECTED" &&
                error.filePath === "src/link.js"
        );
    });

    test("skips binary files and minified single-line files", async () => {
        const binaryPath = path.join(extractionRoot, "src", "binary.js");
        await fs.writeFile(binaryPath, Buffer.from([0x63, 0x6f, 0x00, 0x6e, 0x73, 0x74]));

        await assert.rejects(
            () =>
                loadAnalyzableSourceFile({
                    extractionRoot,
                    relativePath: "src/binary.js"
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "BINARY_FILE_SKIPPED" &&
                error.filePath === "src/binary.js"
        );

        const minifiedPath = path.join(extractionRoot, "src", "bundle.js");
        await fs.writeFile(minifiedPath, `const x="${"a".repeat(2500)}";`, "utf8");

        await assert.rejects(
            () =>
                loadAnalyzableSourceFile({
                    extractionRoot,
                    relativePath: "src/bundle.js"
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "MINIFIED_FILE_SKIPPED" &&
                error.filePath === "src/bundle.js"
        );
    });

    test("enforces individual and cumulative byte limits", async () => {
        const filePath = path.join(extractionRoot, "src", "sized.js");
        await fs.writeFile(filePath, "const data = '1234567890';\n", "utf8");

        await assert.rejects(
            () =>
                loadAnalyzableSourceFile({
                    extractionRoot,
                    relativePath: "src/sized.js",
                    options: { maxFileBytes: 10 }
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "FILE_TOO_LARGE" &&
                error.filePath === "src/sized.js"
        );

        await assert.rejects(
            () =>
                loadAnalyzableSourceFile({
                    extractionRoot,
                    relativePath: "src/sized.js",
                    options: { maxTotalBytes: 20, totalBytesSoFar: 15 }
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "TOTAL_BYTES_LIMIT_EXCEEDED" &&
                error.filePath === "src/sized.js"
        );
    });

    test("reports missing file with relative path only", async () => {
        await assert.rejects(
            () =>
                loadAnalyzableSourceFile({
                    extractionRoot,
                    relativePath: "src/missing.ts"
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "SOURCE_FILE_NOT_FOUND" &&
                error.statusCode === 404 &&
                error.filePath === "src/missing.ts" &&
                error.message.includes(extractionRoot) === false
        );
    });
});
