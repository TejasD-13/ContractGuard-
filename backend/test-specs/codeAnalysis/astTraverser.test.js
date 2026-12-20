import { describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import { parseSourceFile } from "../../src/services/codeAnalysis/astParser.js";
import { traverseAst } from "../../src/services/codeAnalysis/astTraverser.js";

describe("Bounded AST traverser", () => {
    test("traverses AST nodes and tracks node count and maximum depth", () => {
        const parsed = parseSourceFile({
            filePath: "src/sample.js",
            content: "export function add(a, b) { return a + b; }\n"
        });

        let seenIdentifiers = 0;
        const stats = traverseAst(parsed.sourceFile, (node) => {
            if (ts.isIdentifier(node)) {
                seenIdentifiers += 1;
            }
        });

        assert.ok(seenIdentifiers >= 5);
        assert.ok(stats.nodeCount > 0);
        assert.ok(stats.maxDepthReached > 0);
    });

    test("supports early subtree pruning when visitor returns false", () => {
        const parsed = parseSourceFile({
            filePath: "src/prune.js",
            content: "function a() { const inner = 1 + 2; return inner; }\n"
        });

        const fullStats = traverseAst(parsed.sourceFile, () => true);
        const prunedStats = traverseAst(parsed.sourceFile, (node) => {
            if (ts.isFunctionDeclaration(node)) {
                return false;
            }
            return true;
        });

        assert.ok(prunedStats.nodeCount < fullStats.nodeCount);
    });

    test("enforces maxDepth limit on deeply nested expressions without stack overflow", () => {
        const depth = 60;
        const nested = `${"(".repeat(depth)}1${")".repeat(depth)}`;
        const sourceFile = ts.createSourceFile(
            "src/deep.js",
            `const x = ${nested};`,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.JS
        );

        assert.throws(
            () => traverseAst(sourceFile, null, { filePath: "src/deep.js", maxDepth: 20 }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "AST_DEPTH_LIMIT_EXCEEDED" &&
                error.filePath === "src/deep.js"
        );

        // Also verified independently through parseSourceFile
        assert.throws(
            () =>
                parseSourceFile({
                    filePath: "src/deep.js",
                    content: `const x = ${nested};`,
                    options: { maxAstDepth: 20 }
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "AST_DEPTH_LIMIT_EXCEEDED" &&
                error.filePath === "src/deep.js"
        );
    });

    test("enforces maxNodes limit independently", () => {
        const manyStatements = Array.from({ length: 40 }, (_, i) => `const v${i} = ${i};`).join("\n");
        const sourceFile = ts.createSourceFile(
            "src/many.js",
            manyStatements,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.JS
        );

        assert.throws(
            () => traverseAst(sourceFile, null, { filePath: "src/many.js", maxNodes: 25 }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "AST_NODE_LIMIT_EXCEEDED" &&
                error.filePath === "src/many.js"
        );
    });

    test("aborts cleanly when AbortSignal is triggered", () => {
        const controller = new AbortController();
        const parsed = parseSourceFile({
            filePath: "src/abort.js",
            content: "const a = 1; const b = 2; const c = 3;"
        });

        let calls = 0;
        assert.throws(
            () =>
                traverseAst(
                    parsed.sourceFile,
                    () => {
                        calls += 1;
                        if (calls === 2) {
                            controller.abort();
                        }
                    },
                    { filePath: "src/abort.js", signal: controller.signal }
                ),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "ANALYSIS_ABORTED" &&
                error.filePath === "src/abort.js"
        );
    });
});
