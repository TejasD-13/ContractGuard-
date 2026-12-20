import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import {
    getNodeLocation,
    parseSourceFile,
    serializeParseSummary
} from "../../src/services/codeAnalysis/astParser.js";

describe("TypeScript AST parser foundation", () => {
    test("parses valid .js, .jsx, .ts, .tsx, .mjs, and .cjs files cleanly", () => {
        const fixtures = [
            { filePath: "src/app.js", content: "const x = fetch('/users');\n" },
            { filePath: "src/App.jsx", content: "export function App() { return <div>Hi</div>; }\n" },
            {
                filePath: "src/api.ts",
                content: "export interface User { id: string; }\nexport const load = () => fetch('/users');\n"
            },
            {
                filePath: "src/Users.tsx",
                content: "type Props = { name: string };\nexport const Users = ({ name }: Props) => <span>{name}</span>;\n"
            },
            { filePath: "src/esm.mjs", content: "import axios from 'axios';\nexport default axios.get('/orders');\n" },
            { filePath: "src/cjs.cjs", content: "const axios = require('axios');\nmodule.exports = axios.post('/items', {});\n" }
        ];

        for (const fixture of fixtures) {
            const parsed = parseSourceFile(fixture);
            assert.equal(parsed.filePath, fixture.filePath);
            assert.equal(parsed.metadata.diagnosticCount, 0);
            assert.equal(parsed.diagnostics.length, 0);
            assert.ok(parsed.metadata.nodeCount > 0);
            assert.ok(parsed.sourceFile);
        }
    });

    test("returns accurate 1-based line and column locations including CRLF files", () => {
        const content = "const a = 1;\r\nconst b = fetch('/users');\r\n";
        const parsed = parseSourceFile({ filePath: "src/crlf.js", content });

        let foundLocation = null;
        const visit = (node) => {
            if (ts.isCallExpression(node)) {
                foundLocation = getNodeLocation(parsed.sourceFile, node, parsed.filePath);
            }
            ts.forEachChild(node, visit);
        };
        visit(parsed.sourceFile);

        assert.deepEqual(foundLocation, {
            filePath: "src/crlf.js",
            startLine: 2,
            startColumn: 11,
            endLine: 2,
            endColumn: 26
        });
    });

    test("reports syntax errors as structured diagnostics without aborting", () => {
        const brokenCode = "export const user = {\n  name: 'Alice',\n  age: ;\n};\n";
        const parsed = parseSourceFile({ filePath: "src/broken.ts", content: brokenCode });

        assert.ok(parsed.metadata.diagnosticCount > 0);
        assert.ok(parsed.diagnostics.length > 0);
        assert.equal(parsed.diagnostics[0].severity, "ERROR");
        assert.equal(parsed.diagnostics[0].location.filePath, "src/broken.ts");
        assert.ok(parsed.diagnostics[0].location.line >= 1);
        assert.ok(parsed.diagnostics[0].location.column >= 1);
        assert.ok(parsed.sourceFile);
    });

    test("caps retained diagnostics at maxDiagnostics", () => {
        const manyErrors = Array.from({ length: 15 }, (_, i) => `const a${i} = ;`).join("\n");
        const parsed = parseSourceFile({
            filePath: "src/many-errors.js",
            content: manyErrors,
            options: { maxDiagnostics: 3 }
        });

        assert.ok(parsed.metadata.diagnosticCount > 3);
        assert.equal(parsed.metadata.diagnosticsTruncated, true);
        assert.equal(parsed.diagnostics.length, 3);
    });

    test("enforces parse byte limit independently and reports relative path only", () => {
        assert.throws(
            () =>
                parseSourceFile({
                    filePath: "src/large.js",
                    content: "const x = 1234567890;",
                    options: { maxFileBytes: 10 }
                }),
            (error) =>
                error instanceof CodeAnalysisError &&
                error.code === "FILE_TOO_LARGE" &&
                error.statusCode === 413 &&
                error.filePath === "src/large.js"
        );
    });

    test("keeps declaration files opt-in during parsing", () => {
        const dts = "export interface Order { id: string; }\n";

        assert.throws(
            () => parseSourceFile({ filePath: "src/types/order.d.ts", content: dts }),
            (error) => error instanceof CodeAnalysisError && error.code === "DECLARATION_FILE_SKIPPED"
        );

        const parsed = parseSourceFile({
            filePath: "src/types/order.d.ts",
            content: dts,
            options: { includeDeclarationFiles: true }
        });
        assert.equal(parsed.isDeclarationFile, true);
        assert.equal(parsed.metadata.diagnosticCount, 0);
    });

    test("serializeParseSummary strips raw SourceFile AST and is safely JSON-serializable", () => {
        const parsed = parseSourceFile({
            filePath: "src/client.ts",
            content: "export const ping = () => fetch('/health');\n"
        });
        const summary = serializeParseSummary(parsed);

        assert.equal("sourceFile" in summary, false);
        const json = JSON.stringify(summary);
        const roundTrip = JSON.parse(json);
        assert.equal(roundTrip.filePath, "src/client.ts");
        assert.equal(roundTrip.language, "ts");
        assert.equal(typeof roundTrip.metadata.nodeCount, "number");
    });

    test("never executes uploaded source code with side effects", async () => {
        const sentinelPath = path.join(os.tmpdir(), `cg-ast-noexec-${Date.now()}.txt`);
        const maliciousCode = `
            import fs from "node:fs";
            fs.writeFileSync(${JSON.stringify(sentinelPath)}, "executed!");
            throw new Error("should never run");
            process.exit(99);
        `;

        const parsed = parseSourceFile({
            filePath: "src/evil.mjs",
            content: maliciousCode
        });

        assert.ok(parsed.metadata.nodeCount > 0);
        await assert.rejects(() => fs.access(sentinelPath), { code: "ENOENT" });
    });
});
