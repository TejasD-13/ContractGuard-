import { describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

import {
    classifyMemberUsage,
    formatPropertyPaths,
    isOutermostMemberAccess,
    unwrapMemberChain
} from "../../src/services/codeAnalysis/propertyRefs/memberAccessAnalyzer.js";

const parseStatementExpr = (code) => {
    const sf = ts.createSourceFile("src/test.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    return { sourceFile: sf, expr: sf.statements[0].expression };
};

describe("Member access analyzer", () => {
    test("unwraps dot, optional chain, static element, const key, numeric index, and dynamic keys", () => {
        const dot = parseStatementExpr("product.name;");
        const dotChain = unwrapMemberChain(dot.expr, dot.sourceFile);
        assert.equal(dotChain.accessKind, "PROPERTY_ACCESS");
        assert.equal(dotChain.hasOptionalChaining, false);
        assert.equal(dotChain.isDynamicKey, false);
        assert.deepEqual(formatPropertyPaths(dotChain.segments), {
            propertyPath: "name",
            normalizedPath: "name",
            leafProperty: "name"
        });

        const opt = parseStatementExpr("product?.details?.price;");
        const optChain = unwrapMemberChain(opt.expr, opt.sourceFile);
        assert.equal(optChain.accessKind, "OPTIONAL_CHAIN");
        assert.equal(optChain.hasOptionalChaining, true);
        assert.deepEqual(formatPropertyPaths(optChain.segments), {
            propertyPath: "details?.price",
            normalizedPath: "details.price",
            leafProperty: "price"
        });

        const bracket = parseStatementExpr('product?.["name"];');
        const bracketChain = unwrapMemberChain(bracket.expr, bracket.sourceFile);
        assert.equal(bracketChain.hasOptionalChaining, true);
        assert.equal(bracketChain.isDynamicKey, false);
        assert.equal(bracketChain.segments[0].access, "ELEMENT_STATIC");
        assert.equal(formatPropertyPaths(bracketChain.segments).normalizedPath, "name");

        const constKey = parseStatementExpr("product[KEY];");
        const constChain = unwrapMemberChain(constKey.expr, constKey.sourceFile, {
            resolveStringConst: (ident) => (ident.text === "KEY" ? "sku" : null)
        });
        assert.equal(constChain.isDynamicKey, false);
        assert.equal(formatPropertyPaths(constChain.segments).normalizedPath, "sku");

        const dyn = parseStatementExpr("product[key];");
        const dynChain = unwrapMemberChain(dyn.expr, dyn.sourceFile);
        assert.equal(dynChain.isDynamicKey, true);
        assert.equal(dynChain.segments[0].access, "ELEMENT_DYNAMIC");
        assert.deepEqual(formatPropertyPaths(dynChain.segments), {
            propertyPath: "[key]",
            normalizedPath: "[key]",
            leafProperty: null
        });

        const idx = parseStatementExpr("products[0].name;");
        const idxChain = unwrapMemberChain(idx.expr, idx.sourceFile);
        assert.equal(idxChain.isArrayElement, true);
        assert.deepEqual(formatPropertyPaths(idxChain.segments), {
            propertyPath: "[0].name",
            normalizedPath: "[0].name",
            leafProperty: "name"
        });
    });

    test("unwraps TypeScript wrappers and suppresses inner chain duplicates", () => {
        const { sourceFile, expr } = parseStatementExpr("(product as Product)!.details.price;");
        assert.equal(isOutermostMemberAccess(expr), true);
        assert.equal(isOutermostMemberAccess(expr.expression), false);

        const chain = unwrapMemberChain(expr, sourceFile);
        assert.equal(chain.rootExpr.text, "product");
        assert.equal(formatPropertyPaths(chain.segments).normalizedPath, "details.price");
    });

    test("classifies READ vs WRITE usages accurately", () => {
        assert.equal(classifyMemberUsage(parseStatementExpr("product.name;").expr), "READ");
        assert.equal(classifyMemberUsage(parseStatementExpr('product.name = "x";').expr.left), "WRITE");
        assert.equal(classifyMemberUsage(parseStatementExpr("product.count += 1;").expr.left), "WRITE");
        assert.equal(classifyMemberUsage(parseStatementExpr("product.count++;").expr.operand), "WRITE");
        assert.equal(classifyMemberUsage(parseStatementExpr("delete product.oldField;").expr.expression), "WRITE");
    });

    test("truncates segment chains exceeding maxPathDepth", () => {
        const { sourceFile, expr } = parseStatementExpr("p.a.b.c.d.e;");
        const chain = unwrapMemberChain(expr, sourceFile, { maxPathDepth: 3 });
        assert.equal(chain.pathTruncated, true);
        assert.equal(chain.segments.length, 3);
        assert.equal(formatPropertyPaths(chain.segments).normalizedPath, "a.b.c");
    });
});
