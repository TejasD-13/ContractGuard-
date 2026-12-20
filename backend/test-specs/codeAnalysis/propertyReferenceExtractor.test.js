import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import { extractPropertyReferencesFromSource } from "../../src/services/codeAnalysis/propertyRefs/propertyReferenceExtractor.js";

describe("Property reference extractor", () => {
    test("extracts fetch response dot, bracket, optional chain, nested, and destructured reads", () => {
        const code = `
            async function loadProduct() {
                const res = await fetch("/api/products/1");
                const product: Product = await res.json();
                const a = product.name;
                const b = product["sku"];
                const c = product?.details?.price;
                const d = product?.["category"];
                const { title, meta: { rating = 5 } } = product;
                const { id, ...rest } = product;
                return [a, b, c, d, title, rating, id, rest];
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/pages/Product.tsx",
            content: code
        });

        assert.equal(result.summary.totalWrites, 0);
        const byPath = new Map(result.references.map((r) => [r.normalizedPath, r]));

        assert.equal(byPath.get("name").accessKind, "PROPERTY_ACCESS");
        assert.equal(byPath.get("name").confidence, "HIGH");
        assert.equal(byPath.get("name").rootProvenance, "FETCH_JSON");
        assert.equal(byPath.get("name").typeAnnotation, "Product");
        assert.equal(byPath.get("name").apiCallRef.staticUrl, "/api/products/1");
        assert.equal(byPath.get("name").apiCallRef.httpMethod, "GET");

        assert.equal(byPath.get("sku").accessKind, "ELEMENT_ACCESS");
        assert.equal(byPath.get("details.price").accessKind, "OPTIONAL_CHAIN");
        assert.equal(byPath.get("details.price").hasOptionalChaining, true);
        assert.equal(byPath.get("category").hasOptionalChaining, true);
        assert.equal(byPath.get("title").accessKind, "DESTRUCTURING");
        assert.equal(byPath.get("meta.rating").hasDefaultValue, true);
        assert.equal(byPath.get("...").accessKind, "REST_DESTRUCTURING");
        assert.equal(byPath.get("...").confidence, "LOW");

        // Ensure no duplicate inner chain finding for `details` alone
        assert.equal(byPath.has("details"), false);
    });

    test("handles Axios response envelopes, excludes metadata fields, and strips .data prefix", () => {
        const code = `
            import axios from "axios";
            async function loadOrder() {
                const res = await axios.get("/api/orders/42");
                console.log(res.status, res.statusText, res.headers, res.config, res.request);
                const total = res.data.total;
                const { data: { customerName }, status } = await axios.get("/api/orders/43");
                const inline = (await axios.get("/api/orders/44")).data.currency;
                return [total, customerName, status, inline];
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/api/orders.ts",
            content: code
        });

        const paths = result.references.map((r) => r.normalizedPath);
        assert.deepEqual(paths, ["total", "customerName", "currency"]);
        assert.ok(result.references.every((r) => r.rootProvenance === "AXIOS_DATA"));
        assert.equal(result.references[0].apiCallRef.staticUrl, "/api/orders/42");
        assert.equal(result.references[1].apiCallRef.staticUrl, "/api/orders/43");
        assert.equal(result.references[2].apiCallRef.staticUrl, "/api/orders/44");
    });

    test("supports aliases, nested aliases, array indices, array callbacks, for...of, and .then chains", () => {
        const code = `
            import axios from "axios";
            async function listProducts() {
                const res = await fetch("/api/products");
                const products = await res.json();
                const first = products[0];
                const firstName = first.name;
                const labels = products.map((p) => p.details.label);
                products.forEach(({ sku }) => console.log(sku));
                for (const item of products) {
                    console.log(item.price);
                }
                const [{ id: firstId }] = products;
                fetch("/api/single").then((r) => r.json()).then((p) => console.log(p.title));
                axios.get("/api/ax").then(({ data }) => console.log(data.code));
                return [firstName, labels, firstId];
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/list.js",
            content: code
        });

        const paths = new Set(result.references.map((r) => r.normalizedPath));
        assert.ok(paths.has("[0].name"));
        assert.ok(paths.has("[].details.label"));
        assert.ok(paths.has("[].sku"));
        assert.ok(paths.has("[].price"));
        assert.ok(paths.has("[0].id"));
        assert.ok(paths.has("title"));
        assert.ok(paths.has("code"));

        const mapRef = result.references.find((r) => r.normalizedPath === "[].details.label");
        assert.equal(mapRef.confidence, "MEDIUM");
        assert.equal(mapRef.isArrayElement, true);
    });

    test("distinguishes property WRITE operations from READ references", () => {
        const code = `
            async function mutate() {
                const res = await fetch("/api/products/1");
                const product = await res.json();
                const current = product.name;
                product.name = "Updated";
                product.stock += 1;
                product.views++;
                delete product.legacyFlag;
                return current;
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/mutate.js",
            content: code
        });

        assert.equal(result.summary.totalReads, 1);
        assert.equal(result.summary.totalWrites, 4);

        const writes = result.references.filter((r) => r.usage === "WRITE");
        assert.deepEqual(
            writes.map((w) => w.normalizedPath),
            ["name", "stock", "views", "legacyFlag"]
        );
    });

    test("marks dynamic property keys conservatively with LOW confidence", () => {
        const code = `
            async function dynamicRead(key) {
                const res = await fetch("/api/products");
                const product = await res.json();
                const v = product[key];
                const { [key]: dynamicProp } = product;
                return [v, dynamicProp];
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/dynamic.js",
            content: code
        });

        assert.equal(result.summary.dynamicKeyCount, 2);
        for (const ref of result.references) {
            assert.equal(ref.isDynamicKey, true);
            assert.equal(ref.leafProperty, null);
            assert.equal(ref.confidence, "LOW");
        }
    });

    test("suppresses unrelated objects, shadowed variables, and reassigned bindings", () => {
        const code = `
            const unrelated = { name: "local", details: { price: 10 } };
            const a = unrelated.name;
            const b = window.location.href;
            async function test() {
                const res = await fetch("/api/products");
                let product = await res.json();
                product = unrelated;
                console.log(product.name);
                const real = await res.json();
                console.log(real.price);
                function shadowed(real) {
                    console.log(real.secret);
                }
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/fp.js",
            content: code
        });

        assert.deepEqual(
            result.references.map((r) => r.normalizedPath),
            ["price"]
        );
    });

    test("supports opt-in explicitRoots at LOW confidence while defaulting to empty", () => {
        const code = "const x = product.name;\n";

        const defaultRes = extractPropertyReferencesFromSource({
            filePath: "src/explicit.js",
            content: code
        });
        assert.equal(defaultRes.references.length, 0);

        const explicitRes = extractPropertyReferencesFromSource({
            filePath: "src/explicit.js",
            content: code,
            options: { explicitRoots: ["product"] }
        });
        assert.equal(explicitRes.references.length, 1);
        assert.equal(explicitRes.references[0].rootProvenance, "EXPLICIT_ROOT");
        assert.equal(explicitRes.references[0].confidence, "LOW");
        assert.equal(explicitRes.references[0].apiCallRef, null);
    });

    test("records CRLF line/column locations, UTF-16 sourceRange, and recovers from syntax errors", () => {
        const code =
            "const bad = ;\r\n" +
            "async function f() {\r\n" +
            "  const r = await fetch('/api/p');\r\n" +
            "  const p = await r.json();\r\n" +
            "  return p.name;\r\n" +
            "}\r\n";

        const result = extractPropertyReferencesFromSource({
            filePath: "src/crlf.js",
            content: code
        });

        assert.ok(result.metadata.diagnosticCount > 0);
        assert.equal(result.references.length, 1);
        const ref = result.references[0];
        assert.equal(ref.location.startLine, 5);
        assert.equal(ref.location.startColumn, 10);
        assert.equal(
            code.slice(ref.sourceRange.start, ref.sourceRange.end),
            "p.name"
        );
    });

    test("enforces finding limits, rejects invalid limits, and supports cancellation", () => {
        const props = Array.from({ length: 10 }, (_, i) => `console.log(p.f${i});`).join("\n");
        const code = `async function f() { const r = await fetch("/a"); const p = await r.json();\n${props}\n}`;

        const truncated = extractPropertyReferencesFromSource({
            filePath: "src/trunc.js",
            content: code,
            options: { maxPropertyRefs: 3 }
        });
        assert.equal(truncated.references.length, 3);
        assert.equal(truncated.metadata.referencesTruncated, true);

        for (const bad of [0, -1, NaN, Infinity, 99999, "5"]) {
            assert.throws(
                () =>
                    extractPropertyReferencesFromSource({
                        filePath: "src/trunc.js",
                        content: code,
                        options: { maxPropertyRefs: bad }
                    }),
                (error) => error instanceof CodeAnalysisError && error.code === "INVALID_LIMIT"
            );
        }

        const controller = new AbortController();
        controller.abort();
        assert.throws(
            () =>
                extractPropertyReferencesFromSource({
                    filePath: "src/trunc.js",
                    content: code,
                    options: { signal: controller.signal }
                }),
            (error) => error instanceof CodeAnalysisError && error.code === "ANALYSIS_ABORTED"
        );
    });

    test("returns JSON-safe output with relative paths and never executes uploaded code", async () => {
        const sentinel = path.join(os.tmpdir(), `cg-propref-noexec-${Date.now()}.txt`);
        const code = `
            import fs from "node:fs";
            fs.writeFileSync(${JSON.stringify(sentinel)}, "executed");
            async function load() {
                const r = await fetch("/api/items");
                const item = await r.json();
                return item.title;
            }
        `;

        const result = extractPropertyReferencesFromSource({
            filePath: "src/safe.mjs",
            content: code
        });
        const roundTrip = JSON.parse(JSON.stringify(result));

        assert.equal("sourceFile" in roundTrip, false);
        assert.equal(roundTrip.references[0].normalizedPath, "title");
        assert.equal(path.isAbsolute(roundTrip.references[0].location.filePath), false);
        await assert.rejects(() => fs.access(sentinel), { code: "ENOENT" });
    });
});
