import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { CODE_ANALYSIS_LIMITS } from "../../src/config/codeAnalysisConfig.js";
import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import {
    matchPropertyPath,
    normalizeChangePropertySegments
} from "../../src/services/codeAnalysis/correlation/propertyPathMatcher.js";

const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze(value[key]);
        }
    }
    return value;
};

const propSeg = (name, extra = {}) => ({
    kind: "PROPERTY",
    name,
    keyExpression: null,
    index: null,
    optional: false,
    access: "DOT",
    ...extra
});

const arrSeg = (index = null, access = "ELEMENT_STATIC") => ({
    kind: "ARRAY_ELEMENT",
    name: null,
    keyExpression: null,
    index,
    optional: false,
    access
});

const makeChange = (overrides = {}) => ({
    changeId: "chg_prop",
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
    propertySegments: [{ kind: "PROPERTY", name: "name", placeholder: null }],
    oldValue: { types: ["string"], nullable: false, required: true },
    newValue: null,
    compositionContext: null,
    ...overrides
});

const makeRef = (overrides = {}) => ({
    rootName: "product",
    rootProvenance: "FETCH_JSON",
    accessKind: "PROPERTY_ACCESS",
    usage: "READ",
    hasOptionalChaining: false,
    hasDefaultValue: false,
    isDynamicKey: false,
    isArrayElement: false,
    propertyPath: "name",
    normalizedPath: "name",
    leafProperty: "name",
    segments: [propSeg("name")],
    confidence: "HIGH",
    ...overrides
});

describe("Property path matcher (Batch 3.4.3)", () => {
    test("matches exact response property paths including optional chaining and renamed destructuring", () => {
        const exact = matchPropertyPath(makeChange(), makeRef());
        assert.equal(exact.matched, true);
        assert.equal(exact.matchKind, "EXACT_PROPERTY_MATCH");
        assert.equal(exact.confidence, "HIGH");
        assert.equal(exact.isReadImpact, true);
        assert.equal(exact.impactUsage, "READ");

        const optChain = matchPropertyPath(
            makeChange(),
            makeRef({
                accessKind: "OPTIONAL_CHAIN",
                hasOptionalChaining: true,
                hasDefaultValue: true,
                segments: [propSeg("name", { optional: true })]
            })
        );
        assert.equal(optChain.matched, true);
        assert.equal(optChain.hasOptionalChaining, true);
        assert.equal(optChain.hasDefaultValue, true);
        assert.equal(optChain.confidence, "HIGH");

        const destructured = matchPropertyPath(
            makeChange(),
            makeRef({
                accessKind: "DESTRUCTURING",
                localAlias: "productName",
                segments: [propSeg("name", { access: "DESTRUCTURING" })]
            })
        );
        assert.equal(destructured.matched, true);
        assert.equal(destructured.matchKind, "EXACT_PROPERTY_MATCH");
    });

    test("requires complete nested path alignment and never matches solely by leaf property name", () => {
        const change = makeChange({
            property: "price",
            propertyPath: "details.price",
            normalizedPropertyPath: "details.price",
            propertySegments: [
                { kind: "PROPERTY", name: "details", placeholder: null },
                { kind: "PROPERTY", name: "price", placeholder: null }
            ]
        });

        const wrongParent = matchPropertyPath(
            change,
            makeRef({
                propertyPath: "summary.price",
                normalizedPath: "summary.price",
                leafProperty: "price",
                segments: [propSeg("summary"), propSeg("price")]
            })
        );
        assert.equal(wrongParent.matched, false);
        assert.equal(wrongParent.rejectionReason, "PROPERTY_PATH_MISMATCH");

        const leafOnly = matchPropertyPath(
            change,
            makeRef({
                propertyPath: "price",
                normalizedPath: "price",
                leafProperty: "price",
                segments: [propSeg("price")]
            })
        );
        assert.equal(leafOnly.matched, false);
        assert.equal(leafOnly.rejectionReason, "PROPERTY_PATH_MISMATCH");

        const fullMatch = matchPropertyPath(
            change,
            makeRef({
                propertyPath: "details.price",
                normalizedPath: "details.price",
                leafProperty: "price",
                segments: [propSeg("details"), propSeg("price")]
            })
        );
        assert.equal(fullMatch.matched, true);
        assert.equal(fullMatch.confidence, "HIGH");
    });

    test("isolates response references from request, parameter, and endpoint changes", () => {
        for (const dir of ["REQUEST", "PARAMETER", "ENDPOINT"]) {
            const res = matchPropertyPath(makeChange({ direction: dir }), makeRef());
            assert.equal(res.matched, false);
            assert.equal(res.rejectionReason, "DIRECTION_MISMATCH");
        }
    });

    test("rejects Axios envelope, Fetch Response, and unverified provenance; caps EXPLICIT_ROOT at LOW", () => {
        const axiosEnv = matchPropertyPath(
            makeChange(),
            makeRef({ rootProvenance: "AXIOS_RESPONSE", segments: [propSeg("status")] })
        );
        assert.equal(axiosEnv.matched, false);

        const fetchEnv = matchPropertyPath(
            makeChange(),
            makeRef({ rootProvenance: "FETCH_RESPONSE", segments: [propSeg("ok")] })
        );
        assert.equal(fetchEnv.matched, false);
        assert.equal(fetchEnv.rejectionReason, "NON_BODY_PROVENANCE");

        const explicit = matchPropertyPath(
            makeChange(),
            makeRef({ rootProvenance: "EXPLICIT_ROOT", confidence: "LOW" })
        );
        assert.equal(explicit.matched, true);
        assert.equal(explicit.confidence, "LOW");
        assert.equal(explicit.isAmbiguous, true);
    });

    test("matches array wildcards and numeric indexes conservatively, and rejects array/object collisions", () => {
        const arrayChange = makeChange({
            property: "name",
            propertyPath: "[].name",
            normalizedPropertyPath: "[].name",
            propertySegments: [
                { kind: "ARRAY_ELEMENT", name: null, placeholder: "[]" },
                { kind: "PROPERTY", name: "name", placeholder: null }
            ]
        });

        const numericIdx = matchPropertyPath(
            arrayChange,
            makeRef({
                isArrayElement: true,
                propertyPath: "[0].name",
                normalizedPath: "[0].name",
                segments: [arrSeg(0), propSeg("name")]
            })
        );
        assert.equal(numericIdx.matched, true);
        assert.equal(numericIdx.isArrayWildcard, true);
        assert.equal(numericIdx.confidence, "MEDIUM");

        const callback = matchPropertyPath(
            arrayChange,
            makeRef({
                rootProvenance: "CALLBACK_ELEMENT",
                isArrayElement: true,
                propertyPath: "[].name",
                normalizedPath: "[].name",
                segments: [arrSeg(null, "CALLBACK_ELEMENT"), propSeg("name")]
            })
        );
        assert.equal(callback.matched, true);
        assert.equal(callback.isArrayWildcard, true);
        assert.equal(callback.confidence, "MEDIUM");

        // Array schema vs plain object access must NOT collide
        const mismatch = matchPropertyPath(arrayChange, makeRef());
        assert.equal(mismatch.matched, false);
        assert.equal(mismatch.rejectionReason, "ARRAY_SHAPE_MISMATCH");

        // Object schema vs array access must NOT collide
        const reverseMismatch = matchPropertyPath(
            makeChange(),
            makeRef({
                isArrayElement: true,
                segments: [arrSeg(0), propSeg("name")]
            })
        );
        assert.equal(reverseMismatch.matched, false);
        assert.equal(reverseMismatch.rejectionReason, "ARRAY_SHAPE_MISMATCH");
    });

    test("supports parent-prefix matches for removed/incompatible parent changes only", () => {
        const parentRemoved = makeChange({
            type: "RESPONSE_PROPERTY_REMOVED",
            property: "details",
            propertyPath: "details",
            normalizedPropertyPath: "details",
            propertySegments: [{ kind: "PROPERTY", name: "details", placeholder: null }],
            oldValue: { types: ["object"], nullable: false, required: true }
        });

        const childRef = makeRef({
            propertyPath: "details.price",
            normalizedPath: "details.price",
            leafProperty: "price",
            segments: [propSeg("details"), propSeg("price")]
        });

        const matchRemoved = matchPropertyPath(parentRemoved, childRef);
        assert.equal(matchRemoved.matched, true);
        assert.equal(matchRemoved.matchKind, "PARENT_PREFIX_MATCH");
        assert.equal(matchRemoved.confidence, "MEDIUM");

        const parentTypeChanged = makeChange({
            type: "RESPONSE_PROPERTY_TYPE_CHANGED",
            property: "details",
            propertyPath: "details",
            normalizedPropertyPath: "details",
            propertySegments: [{ kind: "PROPERTY", name: "details", placeholder: null }],
            oldValue: { types: ["object"], nullable: false },
            newValue: { types: ["string"], nullable: false }
        });
        const matchType = matchPropertyPath(parentTypeChanged, childRef);
        assert.equal(matchType.matched, true);
        assert.equal(matchType.matchKind, "PARENT_PREFIX_MATCH");

        const parentAdded = makeChange({
            type: "RESPONSE_PROPERTY_ADDED",
            severity: "NON_BREAKING",
            property: "details",
            propertyPath: "details",
            normalizedPropertyPath: "details",
            propertySegments: [{ kind: "PROPERTY", name: "details", placeholder: null }]
        });
        const noMatch = matchPropertyPath(parentAdded, childRef);
        assert.equal(noMatch.matched, false);
        assert.equal(noMatch.rejectionReason, "NON_BREAKING_PARENT_CHANGE");
    });

    test("handles dynamic keys, rest destructuring, and suspected depth-truncated paths at LOW confidence", () => {
        const dyn = matchPropertyPath(
            makeChange(),
            makeRef({
                isDynamicKey: true,
                segments: [{ kind: "DYNAMIC_KEY", name: null, placeholder: "[key]", index: null, optional: false, access: "ELEMENT_DYNAMIC" }],
                confidence: "LOW"
            })
        );
        assert.equal(dyn.matched, true);
        assert.equal(dyn.matchKind, "DYNAMIC_KEY_PREFIX");
        assert.equal(dyn.isAmbiguous, true);
        assert.equal(dyn.confidence, "LOW");

        const rest = matchPropertyPath(
            makeChange(),
            makeRef({
                accessKind: "REST_DESTRUCTURING",
                segments: [{ kind: "REST", name: null, placeholder: "...", index: null, optional: false, access: "DESTRUCTURING" }],
                confidence: "LOW"
            })
        );
        assert.equal(rest.matched, true);
        assert.equal(rest.matchKind, "REST_DESTRUCTURING");
        assert.equal(rest.isAmbiguous, true);
        assert.equal(rest.confidence, "LOW");

        // Suspected truncation when reference hits MAX_PROPERTY_PATH_DEPTH
        const depth = CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH;
        const deepChangeSegs = Array.from({ length: depth + 1 }, (_, i) => ({
            kind: "PROPERTY",
            name: `p${i}`,
            placeholder: null
        }));
        const truncRefSegs = Array.from({ length: depth }, (_, i) => propSeg(`p${i}`));

        const trunc = matchPropertyPath(
            makeChange({ propertySegments: deepChangeSegs }),
            makeRef({ segments: truncRefSegs })
        );
        assert.equal(trunc.matched, true);
        assert.equal(trunc.matchKind, "POSSIBLE_TRUNCATED_PREFIX");
        assert.equal(trunc.isTruncatedPathSuspected, true);
        assert.equal(trunc.isAmbiguous, true);
        assert.equal(trunc.confidence, "LOW");
    });

    test("distinguishes WRITE_ONLY from READ and keeps composition branches ambiguous at MEDIUM max", () => {
        const writeRes = matchPropertyPath(makeChange(), makeRef({ usage: "WRITE" }));
        assert.equal(writeRes.matched, true);
        assert.equal(writeRes.impactUsage, "WRITE_ONLY");
        assert.equal(writeRes.isReadImpact, false);

        const compRes = matchPropertyPath(
            makeChange({
                compositionContext: { kind: "oneOf", branchIndex: 0, ref: "#/components/schemas/Card" }
            }),
            makeRef()
        );
        assert.equal(compRes.matched, true);
        assert.equal(compRes.isAmbiguous, true);
        assert.equal(compRes.confidence, "MEDIUM");
        assert.equal(compRes.compositionContext.kind, "oneOf");
    });

    test("excludes non-2xx statuses by default and supports includeNon2xxStatuses opt-in at LOW confidence", () => {
        const errChange = makeChange({ statusCode: "404" });
        const excluded = matchPropertyPath(errChange, makeRef());
        assert.equal(excluded.matched, false);
        assert.equal(excluded.rejectionReason, "NON_2XX_STATUS");

        const optIn = matchPropertyPath(errChange, makeRef(), { includeNon2xxStatuses: true });
        assert.equal(optIn.matched, true);
        assert.equal(optIn.statusCodeUnverified, true);
        assert.equal(optIn.isAmbiguous, true);
        assert.equal(optIn.confidence, "LOW");

        const nonJson = matchPropertyPath(
            makeChange({ contentType: "text/plain" }),
            makeRef({ rootProvenance: "FETCH_JSON" })
        );
        assert.equal(nonJson.matched, false);
        assert.equal(nonJson.rejectionReason, "CONTENT_TYPE_MISMATCH");
    });

    test("parses legacy property paths, preserves immutability, validates limits, and returns JSON-safe output", () => {
        const legacySegs = normalizeChangePropertySegments({ propertyPath: "orders[0].items[].name" });
        assert.deepEqual(
            legacySegs.map((s) => `${s.kind}:${s.name ?? s.index ?? ""}`),
            ["PROPERTY:orders", "ARRAY_ELEMENT:0", "PROPERTY:items", "ARRAY_ELEMENT:", "PROPERTY:name"]
        );

        const change = deepFreeze(makeChange());
        const ref = deepFreeze(makeRef());
        const result = matchPropertyPath(change, ref);
        assert.deepEqual(JSON.parse(JSON.stringify(result)), result);

        assert.throws(
            () => matchPropertyPath(change, ref, { maxPropertyPathDepth: CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH + 1 }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_LIMIT"
        );
    });
});
