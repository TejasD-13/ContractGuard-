import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { CODE_ANALYSIS_LIMITS } from "../../src/config/codeAnalysisConfig.js";
import { compareSpecifications } from "../../src/services/comparisonEngine.js";
import { parseSourceFile } from "../../src/services/codeAnalysis/astParser.js";
import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import { extractApiCallsFromParsedFile } from "../../src/services/codeAnalysis/apiCalls/apiCallExtractor.js";
import { extractPropertyReferencesFromParsedFile } from "../../src/services/codeAnalysis/propertyRefs/propertyReferenceExtractor.js";
import {
    buildApiCallLocationKey,
    correlateChangesWithCode
} from "../../src/services/codeAnalysis/correlation/changeCodeCorrelator.js";

const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze(value[key]);
        }
    }
    return value;
};

const analyzeSnippet = (filePath, content, refOptions = {}) => {
    const parsed = parseSourceFile({ filePath, content });
    const apiCallsResult = extractApiCallsFromParsedFile(parsed);
    const propertyRefsResult = extractPropertyReferencesFromParsedFile(parsed, {
        ...refOptions,
        apiCallsResult
    });
    return { filePath, apiCallsResult, propertyRefsResult };
};

describe("Change-to-code correlation orchestrator (Batch 3.4.4b)", () => {
    test("1. confirmed endpoint + property match through full real AST + comparison pipeline", () => {
        const oldSpec = deepFreeze({
            openapi: "3.0.3",
            servers: [{ url: "http://localhost:5000/api" }],
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name", "category", "price"],
                                            properties: {
                                                name: { type: "string" },
                                                category: { type: "string" },
                                                price: { type: "number" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        const newSpec = deepFreeze({
            openapi: "3.0.3",
            servers: [{ url: "http://localhost:5000/api" }],
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["productName", "price"],
                                            properties: {
                                                productName: { type: "string" },
                                                price: { type: "number" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        const analysis = deepFreeze(analyzeSnippet("src/api/products.ts", `
            async function loadProducts() {
                const response = await fetch("/api/products");
                const product = await response.json();
                console.log(product.name);
                console.log(product.category);
                console.log(product.price);
            }
        `));

        const comparison = deepFreeze(compareSpecifications(oldSpec, newSpec));
        const result = correlateChangesWithCode({
            comparison,
            oldSpec,
            newSpec,
            fileAnalyses: deepFreeze([analysis])
        });

        assert.equal(result.summary.confirmedReadImpacts, 2);
        assert.equal(result.summary.ambiguousCount, 0);
        assert.deepEqual(result.affectedFiles, ["src/api/products.ts"]);

        const nameMatch = result.correlations.find((c) => c.propertyPath === "name");
        const catMatch = result.correlations.find((c) => c.propertyPath === "category");
        const priceMatch = result.correlations.find((c) => c.propertyPath === "price");

        assert.equal(nameMatch.impactClassification, "CONFIRMED_BREAKING_READ");
        assert.equal(nameMatch.confidence, "HIGH");
        assert.equal(nameMatch.callJoinStatus, "JOINED_FULL_CALL");
        assert.equal(nameMatch.renameCandidate?.property, "productName");
        assert.equal(nameMatch.renameCandidate?.isHeuristic, true);

        assert.equal(catMatch.impactClassification, "CONFIRMED_BREAKING_READ");
        assert.equal(catMatch.confidence, "HIGH");
        assert.equal(priceMatch, undefined);

        // JSON round-trip & no absolute paths / timestamps
        assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
        const serialized = JSON.stringify(result);
        assert.equal(serialized.includes("D:\\"), false);
        assert.equal(serialized.includes("createdAt"), false);
    });

    test("2. preserves ENDPOINT_ONLY finding when endpoint matches without tracked property ref", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["category"],
                                            properties: { category: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const analysis = analyzeSnippet("src/services/fetcher.js", `
            export async function getRaw() {
                const res = await fetch("/products");
                return res.json();
            }
        `);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [analysis]
        });

        assert.equal(result.correlations.length, 1);
        assert.equal(result.correlations[0].matchScope, "ENDPOINT_ONLY");
        assert.equal(result.correlations[0].impactClassification, "ENDPOINT_CALLSITE_IMPACT");
        assert.equal(result.correlations[0].propertyMatchStatus, "NO_MATCHING_PROPERTY_REF");
        assert.equal(result.summary.confirmedReadImpacts, 0);
        assert.equal(result.summary.endpointOnlyCount, 1);
    });

    test("3. records unresolved API-call references without guessing or creating confirmed matches", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const orphanRef = {
            rootName: "product",
            rootProvenance: "FETCH_JSON",
            accessKind: "PROPERTY_ACCESS",
            usage: "READ",
            propertyPath: "product.name",
            normalizedPath: "name",
            leafProperty: "name",
            segments: [{ kind: "PROPERTY", name: "name", keyExpression: null, index: null, optional: false, access: "DOT" }],
            apiCallRef: {
                clientType: "FETCH",
                httpMethod: "GET",
                staticUrl: "/products",
                urlTemplate: null,
                resolvedUrl: "/products",
                confidence: "HIGH",
                location: { filePath: "src/orphan.ts", startLine: 99, startColumn: 1, endLine: 99, endColumn: 20 }
            },
            confidence: "HIGH",
            confidenceReasons: [],
            location: { filePath: "src/orphan.ts", startLine: 100, startColumn: 1, endLine: 100, endColumn: 13 },
            sourceRange: { start: 10, end: 22 }
        };

        // Cross-file apiCallRef must also be rejected as unresolved
        const crossFileRef = {
            ...orphanRef,
            apiCallRef: {
                ...orphanRef.apiCallRef,
                location: { filePath: "src/other.ts", startLine: 2, startColumn: 1, endLine: 2, endColumn: 20 }
            },
            location: { filePath: "src/orphan.ts", startLine: 101, startColumn: 1, endLine: 101, endColumn: 13 }
        };

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [
                {
                    filePath: "src/other.ts",
                    calls: [{
                        clientType: "FETCH",
                        httpMethod: "GET",
                        urlKind: "STATIC",
                        staticUrl: "/products",
                        resolvedUrl: "/products",
                        confidence: "HIGH",
                        location: { filePath: "src/other.ts", startLine: 2, startColumn: 1, endLine: 2, endColumn: 20 }
                    }],
                    references: []
                },
                {
                    filePath: "src/orphan.ts",
                    calls: [],
                    references: [orphanRef, crossFileRef]
                }
            ]
        });

        assert.equal(result.unresolvedReferences.length, 2);
        assert.ok(result.unresolvedReferences.some((r) => r.reason.includes("different file")));
        assert.equal(result.summary.confirmedReadImpacts, 0);
    });

    test("4. rejects incorrect HTTP method and 5. rejects dynamic URLs", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const analysis = analyzeSnippet("src/client.ts", `
            async function send(dynamicUrl) {
                const a = await fetch("/products", { method: "POST" });
                const dataA = await a.json();
                console.log(dataA.name);
                const b = await fetch(dynamicUrl);
                const dataB = await b.json();
                console.log(dataB.name);
            }
        `);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [analysis]
        });

        assert.equal(result.correlations.length, 0);
        assert.equal(result.unmatchedChanges.length, 1);
    });

    test("6. marks ambiguous endpoint matches as AMBIGUOUS_CANDIDATE at LOW confidence", () => {
        const oldSpec = {
            paths: {
                "/users/{id}": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["email"],
                                            properties: { email: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                "/users/{slug}": {
                    get: { responses: { "200": { description: "ok" } } }
                }
            }
        };
        const newSpec = structuredClone(oldSpec);
        delete newSpec.paths["/users/{id}"].get.responses["200"].content["application/json"].schema.properties.email;

        const analysis = analyzeSnippet("src/users.ts", `
            async function load() {
                const res = await fetch("/users/abc");
                const user = await res.json();
                console.log(user.email);
            }
        `);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [analysis]
        });

        assert.equal(result.correlations.length, 1);
        assert.equal(result.correlations[0].isAmbiguous, true);
        assert.equal(result.correlations[0].confidence, "LOW");
        assert.equal(result.correlations[0].impactClassification, "AMBIGUOUS_CANDIDATE");
        assert.equal(result.summary.confirmedReadImpacts, 0);
        assert.equal(result.summary.ambiguousCount, 1);
    });

    test("7. isolates explicit-root references in explicitRootCandidates at LOW confidence", () => {
        const analysis = analyzeSnippet(
            "src/view.ts",
            `export function show() { return product.name; }`,
            { explicitRoots: ["product"] }
        );

        const result = correlateChangesWithCode({
            changes: [{
                changeId: "chg_1",
                type: "RESPONSE_PROPERTY_REMOVED",
                severity: "BREAKING",
                direction: "RESPONSE",
                path: "/products",
                method: "GET",
                statusCode: "200",
                contentType: "application/json",
                property: "name",
                propertyPath: "name",
                normalizedPropertyPath: "name",
                propertySegments: [{ kind: "PROPERTY", name: "name", placeholder: null }]
            }],
            fileAnalyses: [analysis]
        });

        assert.equal(result.correlations.length, 0);
        assert.equal(result.explicitRootCandidates.length, 1);
        assert.equal(result.explicitRootCandidates[0].confidence, "LOW");
        assert.equal(result.explicitRootCandidates[0].isAmbiguous, true);
        assert.equal(result.explicitRootCandidates[0].endpointMatched, false);
        assert.equal(result.explicitRootCandidates[0].callJoinStatus, "EXPLICIT_ROOT_NO_CALL");
    });

    test("8. distinguishes READ and WRITE semantics accurately", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["category"],
                                            properties: { category: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const analysis = analyzeSnippet("src/mutate.ts", `
            async function run() {
                const res = await fetch("/products");
                const p = await res.json();
                console.log(p.category);
                p.category = "override";
            }
        `);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [analysis]
        });

        assert.equal(result.summary.confirmedReadImpacts, 1);
        assert.equal(result.summary.writeOnlyCount, 1);
        const writeFinding = result.correlations.find((c) => c.impactUsage === "WRITE_ONLY");
        assert.equal(writeFinding.impactClassification, "WRITE_ONLY_REFERENCE");
        assert.equal(writeFinding.isReadImpact, false);
    });

    test("9. separates multiple source files with identical line/column locations", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        // Exact same character offsets/lines in two different files
        const productsSrc = `async function f(){const r=await fetch("/products");const x=await r.json();return x.name;}`;
        const usersSrc = `async function f(){const r=await fetch("/usrlists");const x=await r.json();return x.name;}`;

        const a = analyzeSnippet("src/products.ts", productsSrc);
        const b = analyzeSnippet("src/users.ts", usersSrc);

        const keyA = buildApiCallLocationKey(a.apiCallsResult.calls[0].location);
        const keyB = buildApiCallLocationKey(b.apiCallsResult.calls[0].location);
        assert.notEqual(keyA, keyB);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [a, b]
        });

        assert.deepEqual(result.affectedFiles, ["src/products.ts"]);
        assert.equal(result.summary.confirmedReadImpacts, 1);
    });

    test("10. deduplicates duplicate fileAnalyses entries and merges reasons without inflating counts", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const analysis = analyzeSnippet("src/dup.ts", `
            async function load() {
                const res = await fetch("/products");
                const p = await res.json();
                return p.name;
            }
        `);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [analysis, structuredClone(analysis)]
        });

        assert.equal(result.summary.totalFilesProcessed, 1);
        assert.equal(result.summary.totalCorrelations, 1);
        assert.equal(result.summary.confirmedReadImpacts, 1);
    });

    test("two-pass normalization resolves references regardless of entry ordering (refs before calls vs calls before refs)", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const full = analyzeSnippet("src/split.ts", `
            async function load() {
                const res = await fetch("/products");
                const p = await res.json();
                return p.name;
            }
        `);
        const callsOnly = { filePath: "src/split.ts", calls: full.apiCallsResult.calls, references: [] };
        const refsOnly = { filePath: "src/split.ts", calls: [], references: full.propertyRefsResult.references };
        const comparison = compareSpecifications(oldSpec, newSpec);

        const refsFirst = correlateChangesWithCode({
            comparison,
            oldSpec,
            newSpec,
            fileAnalyses: [refsOnly, callsOnly]
        });
        const callsFirst = correlateChangesWithCode({
            comparison,
            oldSpec,
            newSpec,
            fileAnalyses: [callsOnly, refsOnly]
        });

        assert.equal(refsFirst.unresolvedReferences.length, 0);
        assert.equal(callsFirst.unresolvedReferences.length, 0);
        assert.equal(refsFirst.summary.confirmedReadImpacts, 1);
        assert.equal(callsFirst.summary.confirmedReadImpacts, 1);
        assert.deepEqual(refsFirst.correlations, callsFirst.correlations);
    });

    test("11. isolates REQUEST and PARAMETER changes in outOfScopeChanges and 12. avoids cross-call false matches", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    post: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        properties: { title: { type: "string" } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        parameters: [{ name: "limit", in: "query", schema: { type: "string" } }],
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    },
                    post: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        required: ["sku"],
                                        properties: { title: { type: "string" }, sku: { type: "string" } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        // File reads user.name from /users (must NOT associate with /products removal)
        const analysis = analyzeSnippet("src/mixed.ts", `
            async function load() {
                const uRes = await fetch("/users");
                const user = await uRes.json();
                console.log(user.name);
                const pRes = await fetch("/products");
                await pRes.json();
            }
        `);

        const result = correlateChangesWithCode({
            comparison: compareSpecifications(oldSpec, newSpec),
            oldSpec,
            newSpec,
            fileAnalyses: [analysis]
        });

        assert.equal(result.outOfScopeChanges.length, 2);
        assert.ok(result.outOfScopeChanges.some((c) => c.direction === "PARAMETER"));
        assert.ok(result.outOfScopeChanges.some((c) => c.direction === "REQUEST"));
        assert.equal(result.summary.confirmedReadImpacts, 0);
        assert.equal(result.summary.endpointOnlyCount, 1);
    });

    test("handles static-vs-parameterized precedence, non-2xx filtering, oneOf ambiguity, and missing path inventory", () => {
        const oldSpec = {
            paths: {
                "/products/featured": {
                    get: { responses: { "200": { description: "ok" } } }
                },
                "/products/{id}": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            oneOf: [
                                                {
                                                    type: "object",
                                                    required: ["cardLast4"],
                                                    properties: { cardLast4: { type: "string" } }
                                                },
                                                {
                                                    type: "object",
                                                    properties: { cash: { type: "boolean" } }
                                                }
                                            ]
                                        }
                                    }
                                }
                            },
                            "404": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["errCode"],
                                            properties: { errCode: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
        const newSpec = structuredClone(oldSpec);
        delete newSpec.paths["/products/{id}"].get.responses["200"].content["application/json"].schema.oneOf[0].properties.cardLast4;
        delete newSpec.paths["/products/{id}"].get.responses["404"].content["application/json"].schema.properties.errCode;

        const analysis = analyzeSnippet("src/precedence.ts", `
            async function load() {
                const a = await fetch("/products/featured");
                const feat = await a.json();
                console.log(feat.cardLast4);
                const b = await fetch("/products/123");
                const item = await b.json();
                console.log(item.cardLast4);
                console.log(item.errCode);
            }
        `);

        const comparison = compareSpecifications(oldSpec, newSpec);
        const result = correlateChangesWithCode({
            comparison,
            oldSpec,
            newSpec,
            fileAnalyses: [analysis]
        });

        // /products/featured must NOT match /products/{id}
        assert.ok(result.correlations.every((c) => c.matchedApiCall.rawUrl !== "/products/featured"));

        // oneOf branch match must be ambiguous
        const cardFinding = result.correlations.find((c) => c.propertyPath === "cardLast4");
        assert.ok(cardFinding);
        assert.equal(cardFinding.isAmbiguous, true);
        assert.equal(cardFinding.impactClassification, "AMBIGUOUS_CANDIDATE");

        // 404 change must NOT produce a property match by default
        assert.ok(!result.correlations.some((c) => c.propertyPath === "errCode" && c.matchScope === "ENDPOINT_AND_PROPERTY"));

        // Missing spec path inventory emits warning
        const noInventory = correlateChangesWithCode({
            comparison,
            fileAnalyses: [analysis]
        });
        assert.equal(noInventory.metadata.hasCompletePathInventory, false);
        assert.ok(noInventory.warnings.some((w) => w.code === "INCOMPLETE_OPENAPI_PATH_INVENTORY"));
    });

    test("13. handles malformed top-level and individual entries safely without leaking absolute paths", () => {
        assert.throws(
            () => correlateChangesWithCode({ fileAnalyses: [] }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_CORRELATION_INPUT"
        );
        assert.throws(
            () => correlateChangesWithCode({ changes: [], fileAnalyses: "bad" }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_CORRELATION_INPUT"
        );

        const valid = analyzeSnippet("src/ok.ts", `
            async function load() {
                const r = await fetch("/products");
                return r.json();
            }
        `);

        const result = correlateChangesWithCode({
            changes: [
                null,
                {
                    changeId: "chg_ok",
                    type: "ENDPOINT_REMOVED",
                    severity: "BREAKING",
                    direction: "ENDPOINT",
                    path: "/products",
                    method: null
                }
            ],
            fileAnalyses: [
                "not-an-object",
                { filePath: "C:\\secret\\tmp\\leak.ts", calls: [], references: [] },
                { filePath: "src/bad.ts", calls: [null], references: [null] },
                valid
            ]
        });

        assert.equal(result.correlations.length, 1);
        assert.ok(result.warnings.some((w) => w.code === "MALFORMED_CHANGE_RECORD"));
        assert.ok(result.warnings.some((w) => w.code === "MALFORMED_FILE_ANALYSIS"));
        assert.ok(result.warnings.some((w) => w.code === "INVALID_SOURCE_PATH"));
        assert.ok(result.warnings.some((w) => w.code === "MALFORMED_API_CALL"));
        assert.ok(result.warnings.some((w) => w.code === "MALFORMED_PROPERTY_REF"));
        assert.equal(JSON.stringify(result).includes("secret\\tmp"), false);
    });

    test("14. enforces AbortSignal, configured limits, and deterministic truncation", () => {
        const controller = new AbortController();
        controller.abort();
        assert.throws(
            () => correlateChangesWithCode({
                changes: [],
                fileAnalyses: [],
                options: { signal: controller.signal }
            }),
            (err) => err instanceof CodeAnalysisError && err.code === "ANALYSIS_ABORTED"
        );

        assert.throws(
            () => correlateChangesWithCode({
                changes: [],
                fileAnalyses: [],
                options: { maxCorrelations: CODE_ANALYSIS_LIMITS.MAX_CORRELATIONS_PER_RUN + 1 }
            }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_LIMIT"
        );

        const changes = [
            { changeId: "chg_b", type: "ENDPOINT_REMOVED", severity: "BREAKING", direction: "ENDPOINT", path: "/products", method: null },
            { changeId: "chg_a", type: "ENDPOINT_REMOVED", severity: "BREAKING", direction: "ENDPOINT", path: "/products", method: null }
        ];
        const fileAnalyses = [
            analyzeSnippet("src/a.ts", `async function f(){return fetch("/products");}`),
            analyzeSnippet("src/b.ts", `async function f(){return fetch("/products");}`)
        ];

        const capped1 = correlateChangesWithCode({
            changes,
            fileAnalyses,
            options: { maxCorrelations: 1 }
        });
        const capped2 = correlateChangesWithCode({
            changes: [...changes].reverse(),
            fileAnalyses: [...fileAnalyses].reverse(),
            options: { maxCorrelations: 1 }
        });

        assert.equal(capped1.metadata.correlationsTruncated, true);
        assert.equal(capped1.correlations.length, 1);
        assert.equal(capped1.correlations[0].changeId, "chg_a");
        assert.deepEqual(capped1.correlations, capped2.correlations);
        // Unemitted chg_b must appear in unmatchedChanges
        assert.ok(capped1.unmatchedChanges.some((c) => c.changeId === "chg_b"));

        const fileCapped = correlateChangesWithCode({
            changes,
            fileAnalyses,
            options: { maxFiles: 1 }
        });
        assert.equal(fileCapped.metadata.filesTruncated, true);
        assert.equal(fileCapped.summary.totalFilesProcessed, 1);
    });
});
