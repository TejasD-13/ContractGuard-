import { describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

import { analyzeDestructuringPattern } from "../../src/services/codeAnalysis/propertyRefs/destructuringAnalyzer.js";

const parseBindingPattern = (code) => {
    const sf = ts.createSourceFile("src/test.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    return {
        sourceFile: sf,
        pattern: sf.statements[0].declarationList.declarations[0].name
    };
};

describe("Destructuring analyzer", () => {
    test("extracts simple, renamed, defaulted, nested, computed-static, and rest properties", () => {
        const { sourceFile, pattern } = parseBindingPattern(
            `const {
                name,
                category: cat,
                price = 0,
                details: { weight, sku: itemSku },
                ["brand"]: brandName,
                [KEY]: code,
                [dynKey]: dynVal,
                ...rest
            } = product;`
        );

        const result = analyzeDestructuringPattern(
            pattern,
            { isAxiosResponseEnvelope: false, prefixSegments: [] },
            sourceFile,
            { resolveStringConst: (id) => (id.text === "KEY" ? "productCode" : null) }
        );

        const byPath = new Map(result.findings.map((f) => [f.normalizedPath, f]));

        assert.equal(byPath.get("name").leafProperty, "name");
        assert.equal(byPath.get("category").localAlias, "cat");
        assert.equal(byPath.get("price").hasDefaultValue, true);
        assert.equal(byPath.get("details.weight").leafProperty, "weight");
        assert.equal(byPath.get("details.sku").localAlias, "itemSku");
        assert.equal(byPath.get("brand").localAlias, "brandName");
        assert.equal(byPath.get("productCode").localAlias, "code");
        assert.equal(byPath.get("[dynKey]").isDynamicKey, true);
        assert.equal(byPath.get("[dynKey]").leafProperty, null);
        assert.equal(byPath.get("...").accessKind, "REST_DESTRUCTURING");

        const restDerived = result.derivedBindings.find((d) => d.localName === "rest");
        assert.ok(restDerived);
        assert.equal(restDerived.isRest, true);
    });

    test("unwraps Axios response envelope and skips status/headers metadata", () => {
        const { sourceFile, pattern } = parseBindingPattern(
            "const { data: { id, title }, status, headers } = res;"
        );

        const result = analyzeDestructuringPattern(
            pattern,
            { isAxiosResponseEnvelope: true, prefixSegments: [] },
            sourceFile
        );

        assert.deepEqual(
            result.findings.map((f) => f.normalizedPath),
            ["id", "title"]
        );
    });

    test("handles array destructuring and nested object patterns inside arrays", () => {
        const { sourceFile, pattern } = parseBindingPattern(
            "const [first, , { name }] = products;"
        );

        const result = analyzeDestructuringPattern(
            pattern,
            { isAxiosResponseEnvelope: false, prefixSegments: [] },
            sourceFile
        );

        assert.equal(result.findings.length, 1);
        assert.equal(result.findings[0].normalizedPath, "[2].name");
        assert.equal(result.findings[0].isArrayElement, true);

        const firstDerived = result.derivedBindings.find((d) => d.localName === "first");
        assert.ok(firstDerived);
        assert.equal(firstDerived.isArrayElementBinding, true);
        assert.equal(firstDerived.prefixSegments[0].index, 0);
    });
});
