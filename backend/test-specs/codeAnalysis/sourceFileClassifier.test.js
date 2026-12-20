import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
    CODE_ANALYSIS_LIMITS
} from "../../src/config/codeAnalysisConfig.js";
import {
    IGNORED_DIRECTORIES,
    SUPPORTED_SOURCE_EXTENSIONS
} from "../../src/config/sourceFileRules.js";
import { SOURCE_INGESTION_LIMITS } from "../../src/config/sourceIngestionConfig.js";
import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import {
    classifySourceFile,
    normalizeRelativeSourcePath
} from "../../src/services/codeAnalysis/sourceFileClassifier.js";

describe("Code analysis config and source file classifier", () => {
    test("analysis limits are frozen and bounded by ingestion limits", () => {
        assert.equal(Object.isFrozen(CODE_ANALYSIS_LIMITS), true);
        assert.ok(
            CODE_ANALYSIS_LIMITS.MAX_PARSE_FILE_BYTES <=
            SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES
        );
        assert.ok(
            CODE_ANALYSIS_LIMITS.MAX_FILES_PER_ANALYSIS <=
            SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT
        );
        assert.ok(
            CODE_ANALYSIS_LIMITS.MAX_TOTAL_PARSE_BYTES <=
            SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_TOTAL_BYTES
        );
    });

    test("classifies all six supported JS/TS extensions and module languages", () => {
        const expected = [
            ["src/index.js", "js", "JS"],
            ["src/App.jsx", "jsx", "JSX"],
            ["src/client.ts", "ts", "TS"],
            ["src/View.tsx", "tsx", "TSX"],
            ["src/mod.mjs", "mjs", "JS"],
            ["src/legacy.cjs", "cjs", "JS"],
            ["src/UPPER.TSX", "tsx", "TSX"]
        ];

        assert.equal(SUPPORTED_SOURCE_EXTENSIONS.length, 6);

        for (const [filePath, language, scriptKind] of expected) {
            const result = classifySourceFile(filePath);
            assert.equal(result.analyzable, true);
            assert.equal(result.skipReason, null);
            assert.equal(result.language, language);
            assert.equal(result.scriptKind, scriptKind);
            assert.equal(result.isDeclarationFile, false);
        }
    });

    test("keeps declaration files opt-in", () => {
        const declarationPaths = [
            "src/types/api.d.ts",
            "src/types/esm.d.mts",
            "src/types/cjs.d.cts"
        ];

        for (const filePath of declarationPaths) {
            const skipped = classifySourceFile(filePath);
            assert.equal(skipped.analyzable, false);
            assert.equal(skipped.skipReason, "DECLARATION_FILE_SKIPPED");
            assert.equal(skipped.isDeclarationFile, true);

            const optedIn = classifySourceFile(filePath, { includeDeclarationFiles: true });
            assert.equal(optedIn.analyzable, true);
            assert.equal(optedIn.skipReason, null);
            assert.equal(optedIn.isDeclarationFile, true);
        }
    });

    test("skips ignored directories and unsupported extensions", () => {
        for (const dir of IGNORED_DIRECTORIES) {
            const result = classifySourceFile(`${dir}/pkg/index.js`);
            assert.equal(result.analyzable, false);
            assert.equal(result.skipReason, "IGNORED_DIRECTORY");
        }

        for (const filePath of ["README.md", "package.json", "src/style.css", "assets/logo.png"]) {
            const result = classifySourceFile(filePath);
            assert.equal(result.analyzable, false);
            assert.equal(result.skipReason, "UNSUPPORTED_FILE_EXTENSION");
        }
    });

    test("rejects absolute, backslash, traversal, and NUL-byte paths without leaking absolute paths", () => {
        const badPaths = [
            "",
            "../secret.js",
            "src/../../secret.js",
            "src\\app.js",
            "/etc/passwd",
            "C:/Users/dev/app.js",
            "src/a//b.js",
            "src/./a.js",
            "src/bad\0.js"
        ];

        for (const bad of badPaths) {
            assert.throws(
                () => normalizeRelativeSourcePath(bad),
                (error) => {
                    assert.ok(error instanceof CodeAnalysisError);
                    assert.equal(error.code, "INVALID_SOURCE_PATH");
                    if (error.filePath) {
                        assert.equal(error.filePath.startsWith("/"), false);
                        assert.equal(/^[a-zA-Z]:/.test(error.filePath), false);
                    }
                    return true;
                }
            );
        }
    });
});
