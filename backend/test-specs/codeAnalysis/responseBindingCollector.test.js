import { describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

import { parseSourceFile } from "../../src/services/codeAnalysis/astParser.js";
import { extractApiCallsFromParsedFile } from "../../src/services/codeAnalysis/apiCalls/apiCallExtractor.js";
import { collectResponseBindings } from "../../src/services/codeAnalysis/propertyRefs/responseBindingCollector.js";

const collectForCode = (code, options = {}) => {
    const parsed = parseSourceFile({ filePath: "src/test.ts", content: code });
    const apiCalls = extractApiCallsFromParsedFile(parsed);
    const ctx = collectResponseBindings(parsed.sourceFile, {
        filePath: parsed.filePath,
        apiCalls: apiCalls.calls,
        ...options
    });
    return { parsed, apiCalls, ctx };
};

const findFirstIdentifier = (sourceFile, name, predicate = () => true) => {
    let match = null;
    const visit = (node) => {
        if (match) return;
        if (ts.isIdentifier(node) && node.text === name && predicate(node)) {
            match = node;
            return;
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return match;
};

describe("Response binding collector", () => {
    test("tracks fetch -> res.json() and Axios response -> data provenance", () => {
        const { parsed, ctx } = collectForCode(`
            import axios from "axios";
            async function load() {
                const res = await fetch("/api/products");
                const product: Product = await res.json();
                const axRes = await axios.get("/api/orders");
                const { data: order } = await axios.get("/api/orders/1");
                const item = product;
                const details = item.details;
                return [product, axRes, order, details];
            }
        `);

        const resNode = findFirstIdentifier(parsed.sourceFile, "res", (n) => ts.isPropertyAccessExpression(n.parent));
        const productNode = findFirstIdentifier(parsed.sourceFile, "product", (n) => ts.isArrayLiteralExpression(n.parent));
        const axResNode = findFirstIdentifier(parsed.sourceFile, "axRes", (n) => ts.isArrayLiteralExpression(n.parent));
        const orderNode = findFirstIdentifier(parsed.sourceFile, "order", (n) => ts.isArrayLiteralExpression(n.parent));
        const detailsNode = findFirstIdentifier(parsed.sourceFile, "details", (n) => ts.isArrayLiteralExpression(n.parent));

        assert.equal(ctx.resolveBindingAtNode(resNode, "res").kind, "FETCH_RESPONSE");
        assert.equal(ctx.resolveBindingAtNode(productNode, "product").kind, "FETCH_JSON");
        assert.equal(ctx.resolveBindingAtNode(productNode, "product").typeAnnotation, "Product");
        assert.equal(ctx.resolveBindingAtNode(axResNode, "axRes").kind, "AXIOS_RESPONSE");
        assert.equal(ctx.resolveBindingAtNode(orderNode, "order").kind, "AXIOS_DATA");
        assert.equal(ctx.resolveBindingAtNode(detailsNode, "details").prefixSegments[0].name, "details");
    });

    test("handles shadowing and invalidates reassigned let/var bindings", () => {
        const { parsed, ctx } = collectForCode(`
            async function run() {
                const res = await fetch("/api/products");
                const product = await res.json();
                let mutable = await res.json();
                mutable = { name: "local" };
                function inner(product) {
                    return product.name;
                }
                return [product, mutable];
            }
        `);

        const innerParamUse = findFirstIdentifier(
            parsed.sourceFile,
            "product",
            (n) => ts.isPropertyAccessExpression(n.parent)
        );
        const mutableUse = findFirstIdentifier(
            parsed.sourceFile,
            "mutable",
            (n) => ts.isArrayLiteralExpression(n.parent)
        );
        const realUse = findFirstIdentifier(
            parsed.sourceFile,
            "product",
            (n) => ts.isArrayLiteralExpression(n.parent)
        );

        assert.equal(ctx.resolveBindingAtNode(innerParamUse, "product").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(mutableUse, "mutable").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(realUse, "product").kind, "FETCH_JSON");
    });

    test("tracks array iteration callbacks and keeps inner scope response bindings isolated", () => {
        const { parsed, ctx } = collectForCode(`
            async function run() {
                const res = await fetch("/api/products");
                const products = await res.json();
                products.map((p) => p.name);
            }
            async function other() {
                const res = await fetch("/api/users");
                const products = await res.json();
                return products;
            }
        `);

        const pUse = findFirstIdentifier(parsed.sourceFile, "p", (n) => ts.isPropertyAccessExpression(n.parent));
        const otherProducts = findFirstIdentifier(parsed.sourceFile, "products", (n) => ts.isReturnStatement(n.parent));

        assert.equal(ctx.resolveBindingAtNode(pUse, "p").kind, "CALLBACK_ELEMENT");
        assert.equal(ctx.resolveBindingAtNode(otherProducts, "products").kind, "FETCH_JSON");
        assert.equal(
            ctx.resolveBindingAtNode(otherProducts, "products").apiCallRef.staticUrl,
            "/api/users"
        );
    });
});
