import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { CODE_ANALYSIS_LIMITS } from "../../src/config/codeAnalysisConfig.js";
import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import {
    buildEndpointMatchIndex,
    extractServerBasePaths,
    matchEndpoint,
    matchEndpointsForChange,
    normalizeCallUrl
} from "../../src/services/codeAnalysis/correlation/endpointMatcher.js";

const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze(value[key]);
        }
    }
    return value;
};

const makeCall = (overrides = {}) => ({
    clientType: "FETCH",
    httpMethod: "GET",
    isMethodDynamic: false,
    urlKind: "STATIC",
    staticUrl: "/products",
    urlTemplate: null,
    resolvedUrl: "/products",
    baseUrl: null,
    isBaseUrlDynamic: false,
    confidence: "HIGH",
    location: { filePath: "src/api.ts", startLine: 10, startColumn: 1, endLine: 10, endColumn: 30 },
    ...overrides
});

const makeChange = (overrides = {}) => ({
    changeId: "chg_test",
    type: "RESPONSE_PROPERTY_REMOVED",
    severity: "BREAKING",
    direction: "RESPONSE",
    path: "/products",
    method: "GET",
    ...overrides
});

describe("Endpoint matcher (Batch 3.4.3)", () => {
    test("extracts declared server base paths and ignores templated/non-HTTP server URLs", () => {
        const basePaths = extractServerBasePaths([
            {
                servers: [
                    { url: "https://api.example.com/api/v2/" },
                    { url: "http://localhost:5000/api" },
                    { url: "https://{env}.example.com/api" },
                    { url: "ftp://files.example.com/pub" },
                    { url: "/api" }
                ]
            }
        ]);

        assert.deepEqual(basePaths, ["/api/v2", "/api"]);
    });

    test("normalizes absolute, relative, query/hash, duplicate slash, and trailing slash URLs", () => {
        const abs = normalizeCallUrl(makeCall({
            resolvedUrl: "https://api.example.com//products/?limit=10#top",
            staticUrl: "https://api.example.com//products/?limit=10#top"
        }));
        assert.equal(abs.ok, true);
        assert.equal(abs.normalizedPath, "/products");
        assert.equal(abs.isAbsolute, true);

        const rel = normalizeCallUrl(makeCall({
            resolvedUrl: "/users//42/?active=true",
            staticUrl: "/users//42/?active=true"
        }));
        assert.equal(rel.ok, true);
        assert.equal(rel.normalizedPath, "/users/42");
        assert.equal(rel.isAbsolute, false);

        const badScheme = normalizeCallUrl(makeCall({
            resolvedUrl: "ftp://example.com/products",
            staticUrl: "ftp://example.com/products"
        }));
        assert.equal(badScheme.ok, false);
        assert.equal(badScheme.rejectionReason, "UNSUPPORTED_URL_SCHEME");

        const jsScheme = normalizeCallUrl(makeCall({
            resolvedUrl: "javascript:alert(1)",
            staticUrl: "javascript:alert(1)"
        }));
        assert.equal(jsScheme.ok, false);
        assert.equal(jsScheme.rejectionReason, "UNSUPPORTED_URL_SCHEME");
    });

    test("rejects genuinely dynamic and missing URLs", () => {
        const dyn = matchEndpoint(
            makeChange(),
            makeCall({ urlKind: "DYNAMIC", staticUrl: null, resolvedUrl: null, urlExpression: "endpointUrl", confidence: "LOW" })
        );
        assert.equal(dyn.matched, false);
        assert.equal(dyn.matchKind, "DYNAMIC_UNMATCHED");
        assert.equal(dyn.rejectionReason, "DYNAMIC_URL");

        const missing = matchEndpoint(
            makeChange(),
            makeCall({ urlKind: "MISSING", staticUrl: null, resolvedUrl: null, urlExpression: "", confidence: "LOW" })
        );
        assert.equal(missing.matched, false);
        assert.equal(missing.rejectionReason, "MISSING_URL");
    });

    test("handles declared base paths at HIGH confidence and undeclared /api fallback at MEDIUM only", () => {
        const apiCall = makeCall({ staticUrl: "/api/products", resolvedUrl: "/api/products" });

        const declared = matchEndpoint(makeChange(), apiCall, { basePaths: ["/api"] });
        assert.equal(declared.matched, true);
        assert.equal(declared.matchKind, "DECLARED_BASE_STRIPPED");
        assert.equal(declared.confidence, "HIGH");
        assert.equal(declared.strippedBasePath, "/api");

        const undeclared = matchEndpoint(makeChange(), apiCall);
        assert.equal(undeclared.matched, true);
        assert.equal(undeclared.matchKind, "UNDECLARED_PREFIX_STRIPPED");
        assert.equal(undeclared.confidence, "MEDIUM");
        assert.equal(undeclared.strippedBasePath, "/api");

        // Arbitrary undeclared prefix must NOT be stripped
        const arbitraryPrefix = matchEndpoint(
            makeChange(),
            makeCall({ staticUrl: "/v1/products", resolvedUrl: "/v1/products" })
        );
        assert.equal(arbitraryPrefix.matched, false);
        assert.equal(arbitraryPrefix.rejectionReason, "PATH_MISMATCH");

        // Prefix/substring must never match
        const subPath = matchEndpoint(
            makeChange({ path: "/products" }),
            makeCall({ staticUrl: "/products/search", resolvedUrl: "/products/search" })
        );
        assert.equal(subPath.matched, false);
        assert.equal(subPath.rejectionReason, "PATH_MISMATCH");
    });

    test("prefers literal static path /products/featured over parameterized /products/{id}", () => {
        const allPaths = ["/products/featured", "/products/{id}"];
        const call = makeCall({ staticUrl: "/products/featured", resolvedUrl: "/products/featured" });

        const staticMatch = matchEndpoint(makeChange({ path: "/products/featured" }), call, {
            allOpenApiPaths: allPaths
        });
        assert.equal(staticMatch.matched, true);
        assert.equal(staticMatch.matchKind, "EXACT");
        assert.equal(staticMatch.confidence, "HIGH");

        const paramMatch = matchEndpoint(makeChange({ path: "/products/{id}" }), call, {
            allOpenApiPaths: allPaths
        });
        assert.equal(paramMatch.matched, false);
        assert.equal(paramMatch.rejectionReason, "BETTER_STATIC_PATH_EXISTS");
    });

    test("matches concrete path values and template URLs against OpenAPI parameters at reduced confidence", () => {
        const concrete = matchEndpoint(
            makeChange({ path: "/products/{id}" }),
            makeCall({ staticUrl: "/products/123", resolvedUrl: "/products/123" })
        );
        assert.equal(concrete.matched, true);
        assert.equal(concrete.matchKind, "PARAM_VALUE_MATCH");
        assert.equal(concrete.confidence, "MEDIUM");
        assert.equal(concrete.matchedParams[0].callValue, "123");

        const template = matchEndpoint(
            makeChange({ path: "/products/{productId}" }),
            makeCall({
                urlKind: "TEMPLATE_INTERPOLATED",
                staticUrl: null,
                urlTemplate: "/products/{param0}",
                resolvedUrl: "/products/{param0}",
                confidence: "MEDIUM"
            })
        );
        assert.equal(template.matched, true);
        assert.equal(template.matchKind, "TEMPLATE_PARAM_MATCH");
        assert.equal(template.confidence, "MEDIUM");
        assert.equal(template.matchedParams[0].kind, "TEMPLATE_UNCERTAIN_NAME");
    });

    test("caps dynamic Axios baseURL with static relative URL at MEDIUM confidence", () => {
        const result = matchEndpoint(
            makeChange({ path: "/products" }),
            makeCall({
                clientType: "AXIOS_INSTANCE",
                staticUrl: "/products",
                resolvedUrl: null,
                baseUrl: null,
                isBaseUrlDynamic: true,
                confidence: "HIGH"
            })
        );
        assert.equal(result.matched, true);
        assert.equal(result.hasDynamicBaseUrl, true);
        assert.equal(result.confidence, "MEDIUM");
    });

    test("strictly enforces HTTP methods, flags unknown methods LOW/ambiguous, and preserves endpoint-removal semantics", () => {
        const mismatch = matchEndpoint(
            makeChange({ method: "GET" }),
            makeCall({ httpMethod: "POST" })
        );
        assert.equal(mismatch.matched, false);
        assert.equal(mismatch.rejectionReason, "METHOD_MISMATCH");

        const unknownCall = matchEndpoint(
            makeChange({ method: "GET" }),
            makeCall({ httpMethod: "UNKNOWN", isMethodDynamic: true, confidence: "MEDIUM" })
        );
        assert.equal(unknownCall.matched, true);
        assert.equal(unknownCall.methodMatch, "UNKNOWN_IN_CALL");
        assert.equal(unknownCall.isAmbiguous, true);
        assert.equal(unknownCall.confidence, "LOW");

        // Endpoint-level removal applies to any HTTP method
        const endpointRemoved = matchEndpoint(
            makeChange({ type: "ENDPOINT_REMOVED", direction: "ENDPOINT", method: null }),
            makeCall({ httpMethod: "DELETE" })
        );
        assert.equal(endpointRemoved.matched, true);
        assert.equal(endpointRemoved.methodMatch, "ANY_METHOD");
        assert.equal(endpointRemoved.isAmbiguous, false);

        // Legacy property change missing method must stay LOW and ambiguous
        const legacyNoMethod = matchEndpoint(
            makeChange({ direction: "RESPONSE", method: null }),
            makeCall({ httpMethod: "POST" })
        );
        assert.equal(legacyNoMethod.matched, true);
        assert.equal(legacyNoMethod.methodMatch, "MISSING_IN_CHANGE");
        assert.equal(legacyNoMethod.isAmbiguous, true);
        assert.equal(legacyNoMethod.confidence, "LOW");
    });

    test("flags multiple equally ranked endpoint matches as ambiguous at LOW confidence", () => {
        const call = makeCall({ staticUrl: "/users/abc", resolvedUrl: "/users/abc" });
        const result = matchEndpoint(
            makeChange({ path: "/users/{id}" }),
            call,
            { allOpenApiPaths: ["/users/{id}", "/users/{slug}"] }
        );

        assert.equal(result.matched, true);
        assert.equal(result.isAmbiguous, true);
        assert.equal(result.confidence, "LOW");
        assert.ok(result.ambiguityReasons.some((r) => r.includes("/users/{slug}")));
    });

    test("sorts multi-call matches deterministically, respects index limits, avoids mutation, and stays JSON-safe", () => {
        const change = deepFreeze(makeChange());
        const calls = deepFreeze([
            makeCall({
                httpMethod: "UNKNOWN",
                isMethodDynamic: true,
                confidence: "LOW",
                location: { filePath: "src/b.ts", startLine: 20, startColumn: 1, endLine: 20, endColumn: 20 }
            }),
            makeCall({
                location: { filePath: "src/a.ts", startLine: 5, startColumn: 1, endLine: 5, endColumn: 20 }
            }),
            makeCall({ httpMethod: "POST" })
        ]);

        const matches = matchEndpointsForChange(change, calls);
        assert.equal(matches.length, 2);
        assert.equal(matches[0].match.confidence, "HIGH");
        assert.equal(matches[1].match.confidence, "LOW");
        assert.deepEqual(JSON.parse(JSON.stringify(matches)), matches);

        const idx = buildEndpointMatchIndex([
            makeChange({ path: "/a" }),
            makeChange({ path: "/b" }),
            makeChange({ path: "/c" })
        ], { maxPaths: 2 });
        assert.equal(idx.pathCount, 2);
        assert.equal(idx.truncated, true);

        assert.throws(
            () => buildEndpointMatchIndex([], { maxPaths: CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX + 1 }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_LIMIT"
        );
    });
});
