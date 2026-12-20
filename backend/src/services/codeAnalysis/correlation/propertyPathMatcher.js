import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { resolvePositiveLimit } from "../apiCalls/astExpressionUtils.js";

const CONFIDENCE_RANK = Object.freeze({
    LOW: 1,
    MEDIUM: 2,
    HIGH: 3
});

const minConfidence = (...levels) => {
    let best = "HIGH";
    for (const level of levels) {
        if (!level || !Object.hasOwn(CONFIDENCE_RANK, level)) {
            continue;
        }
        if (CONFIDENCE_RANK[level] < CONFIDENCE_RANK[best]) {
            best = level;
        }
    }
    return best;
};

const VERIFIED_RESPONSE_PROVENANCE = new Set([
    "FETCH_JSON",
    "AXIOS_DATA",
    "CALLBACK_ELEMENT"
]);

const AXIOS_ENVELOPE_METADATA = new Set([
    "status",
    "statusText",
    "headers",
    "config",
    "request"
]);

const JSON_CONTENT_TYPE_HINTS = ["application/json", "+json"];

const isPlainObject = (value) => {
    return value !== null && typeof value === "object" && !Array.isArray(value);
};

const isJsonContentType = (contentType) => {
    if (typeof contentType !== "string" || contentType.trim().length === 0) {
        return true; // Unknown/unspecified content type treated neutrally
    }
    const lower = contentType.split(";")[0].trim().toLowerCase();
    return JSON_CONTENT_TYPE_HINTS.some((hint) => lower === hint || lower.endsWith(hint));
};

const is2xxStatusCode = (statusCode) => {
    if (statusCode === null || statusCode === undefined || statusCode === "") {
        return true;
    }
    const str = String(statusCode).trim();
    return str.length === 3 && str[0] === "2" && /^\d{3}$/.test(str);
};

const formatSegments = (segments) => {
    if (!Array.isArray(segments) || segments.length === 0) {
        return "";
    }
    let result = "";
    for (const seg of segments) {
        if (seg.kind === "ARRAY_ELEMENT") {
            result += seg.index !== null && seg.index !== undefined ? `[${seg.index}]` : "[]";
        } else if (seg.kind === "DYNAMIC_KEY") {
            result += seg.placeholder || "[dynamic]";
        } else if (seg.kind === "REST") {
            result += result ? ". ..." : "...";
        } else if (seg.kind === "PROPERTY") {
            result = result ? `${result}.${seg.name}` : seg.name;
        }
    }
    return result;
};

const parseLegacyPropertyPath = (rawPath) => {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
        return [];
    }

    const segments = [];
    const parts = rawPath.split(".");

    for (const part of parts) {
        if (!part) {
            continue;
        }

        // Linear bracket extraction without nested quantifiers
        let cursor = 0;
        while (cursor < part.length) {
            const openIdx = part.indexOf("[", cursor);
            if (openIdx === -1) {
                const name = part.slice(cursor);
                if (name) {
                    segments.push({ kind: "PROPERTY", name, index: null });
                }
                break;
            }

            if (openIdx > cursor) {
                const name = part.slice(cursor, openIdx);
                segments.push({ kind: "PROPERTY", name, index: null });
            }

            const closeIdx = part.indexOf("]", openIdx + 1);
            if (closeIdx === -1) {
                break;
            }

            const inside = part.slice(openIdx + 1, closeIdx);
            if (inside === "" || /^(0|[1-9]\d*)$/.test(inside)) {
                segments.push({
                    kind: "ARRAY_ELEMENT",
                    name: null,
                    index: inside === "" ? null : Number(inside)
                });
            } else {
                segments.push({ kind: "DYNAMIC_KEY", name: null, index: null });
            }
            cursor = closeIdx + 1;
        }
    }

    return segments;
};

/**
 * Normalizes an enriched change record's property path into canonical segment objects.
 * Prefers `change.propertySegments`, falling back safely to `normalizedPropertyPath` / `propertyPath`.
 */
export const normalizeChangePropertySegments = (change) => {
    if (!isPlainObject(change)) {
        return [];
    }

    if (Array.isArray(change.propertySegments) && change.propertySegments.length > 0) {
        const result = [];
        for (const seg of change.propertySegments) {
            if (!isPlainObject(seg)) {
                continue;
            }
            if (seg.kind === "ARRAY_ELEMENT") {
                result.push({
                    kind: "ARRAY_ELEMENT",
                    name: null,
                    index: typeof seg.index === "number" ? seg.index : null
                });
            } else if (seg.kind === "PROPERTY" && typeof seg.name === "string" && seg.name.length > 0) {
                result.push({
                    kind: "PROPERTY",
                    name: seg.name,
                    index: null
                });
            }
        }
        return result;
    }

    const fallbackPath =
        typeof change.normalizedPropertyPath === "string" && change.normalizedPropertyPath.length > 0
            ? change.normalizedPropertyPath
            : typeof change.propertyPath === "string" && change.propertyPath.length > 0
                ? change.propertyPath
                : typeof change.property === "string" && change.property.length > 0
                    ? change.property
                    : "";

    return parseLegacyPropertyPath(fallbackPath);
};

const isBreakingParentChange = (change) => {
    const type = change?.type;
    if (
        type === "RESPONSE_PROPERTY_REMOVED" ||
        type === "RESPONSE_PROPERTY_OPTIONAL"
    ) {
        return true;
    }

    if (type === "RESPONSE_PROPERTY_NULLABILITY_CHANGED") {
        return Boolean(change.newValue?.nullable === true && change.oldValue?.nullable !== true);
    }

    if (type === "RESPONSE_PROPERTY_TYPE_CHANGED") {
        const oldTypes = Array.isArray(change.oldValue?.types) ? change.oldValue.types : [];
        const newTypes = Array.isArray(change.newValue?.types) ? change.newValue.types : [];
        if (oldTypes.includes("object") && !newTypes.includes("object")) {
            return true;
        }
        if (oldTypes.includes("array") && !newTypes.includes("array")) {
            return true;
        }
        // Fallback when oldType/newType scalar strings are provided without oldValue/newValue
        if (
            oldTypes.length === 0 &&
            (change.oldType === "object" || change.oldType === "array") &&
            change.newType !== change.oldType
        ) {
            return true;
        }
    }

    return false;
};

const buildRejection = (change, propertyRef, rejectionReason, extra = {}) => ({
    matched: false,
    matchKind: "UNMATCHED",
    direction: change?.direction ?? null,
    impactUsage: null,
    isReadImpact: false,
    changePropertyPath: extra.changePropertyPath ?? (change?.normalizedPropertyPath || change?.propertyPath || null),
    refNormalizedPath: extra.refNormalizedPath ?? (propertyRef?.normalizedPath || propertyRef?.propertyPath || null),
    hasOptionalChaining: Boolean(propertyRef?.hasOptionalChaining),
    hasDefaultValue: Boolean(propertyRef?.hasDefaultValue),
    isArrayWildcard: false,
    isTruncatedPathSuspected: false,
    statusCodeUnverified: false,
    compositionContext: change?.compositionContext ? { ...change.compositionContext } : null,
    provenance: propertyRef?.rootProvenance ?? null,
    isAmbiguous: false,
    ambiguityReasons: [],
    rejectionReason,
    confidence: null,
    confidenceReasons: Array.isArray(extra.confidenceReasons)
        ? extra.confidenceReasons
        : [`Property match rejected: ${rejectionReason}`]
});

/**
 * Matches a single enriched OpenAPI RESPONSE change against a Batch 3.3 property reference.
 * Pure, conservative, deterministic, non-mutating, and strictly JSON-safe.
 */
export const matchPropertyPath = (change, propertyRef, options = {}) => {
    if (!isPlainObject(change)) {
        return buildRejection(change, propertyRef, "INVALID_CHANGE");
    }
    if (!isPlainObject(propertyRef)) {
        return buildRejection(change, propertyRef, "INVALID_PROPERTY_REF");
    }

    const maxPropertyPathDepth = resolvePositiveLimit(
        options.maxPropertyPathDepth,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH,
        "maxPropertyPathDepth"
    );

    // 1. Strict direction isolation: response property references only match RESPONSE changes
    if (change.direction !== "RESPONSE") {
        return buildRejection(change, propertyRef, "DIRECTION_MISMATCH", {
            confidenceReasons: [
                `Change direction '${change.direction || "UNKNOWN"}' is not RESPONSE; response property references are never matched against request, parameter, or endpoint changes`
            ]
        });
    }

    // 2. Provenance verification
    const provenance = propertyRef.rootProvenance;
    if (provenance === "FETCH_RESPONSE") {
        return buildRejection(change, propertyRef, "NON_BODY_PROVENANCE", {
            confidenceReasons: ["Fetch Response envelope object is not parsed response body data"]
        });
    }

    const isExplicitRoot = provenance === "EXPLICIT_ROOT";
    if (!VERIFIED_RESPONSE_PROVENANCE.has(provenance) && !isExplicitRoot) {
        return buildRejection(change, propertyRef, "UNVERIFIED_PROVENANCE", {
            confidenceReasons: [`Property reference lacks verified API-response provenance ('${provenance || "NONE"}')`]
        });
    }

    // 3. Reject Axios envelope metadata fields
    const refSegments = Array.isArray(propertyRef.segments) ? propertyRef.segments : [];
    if (
        provenance === "AXIOS_RESPONSE" ||
        (refSegments.length > 0 &&
            refSegments[0].kind === "PROPERTY" &&
            propertyRef.accessKind !== "REST_DESTRUCTURING" &&
            AXIOS_ENVELOPE_METADATA.has(refSegments[0].name) &&
            propertyRef.rootProvenance === "AXIOS_RESPONSE")
    ) {
        return buildRejection(change, propertyRef, "AXIOS_ENVELOPE_METADATA", {
            confidenceReasons: ["Axios response envelope metadata properties are excluded from response-body matching"]
        });
    }

    // 4. Status code filtering (2xx only unless explicitly opted in)
    const includeNon2xxStatuses = Boolean(options.includeNon2xxStatuses);
    const is2xx = is2xxStatusCode(change.statusCode);
    if (!is2xx && !includeNon2xxStatuses) {
        return buildRejection(change, propertyRef, "NON_2XX_STATUS", {
            confidenceReasons: [
                `Response change is scoped to non-2xx status '${change.statusCode}'; excluded by default`
            ]
        });
    }

    // 5. Content-type check against JSON response reads
    const isJson = isJsonContentType(change.contentType);
    const contentTypeMismatch = !isJson && provenance === "FETCH_JSON";
    if (contentTypeMismatch && options.allowContentTypeMismatch !== true) {
        return buildRejection(change, propertyRef, "CONTENT_TYPE_MISMATCH", {
            confidenceReasons: [
                `Change content type '${change.contentType}' does not match JSON response parsing (res.json())`
            ]
        });
    }

    const changeSegments = normalizeChangePropertySegments(change);
    if (changeSegments.length === 0) {
        return buildRejection(change, propertyRef, "EMPTY_CHANGE_PROPERTY_PATH", {
            confidenceReasons: ["Change does not specify a property path to compare"]
        });
    }
    if (refSegments.length === 0) {
        return buildRejection(change, propertyRef, "EMPTY_REF_PROPERTY_PATH", {
            confidenceReasons: ["Property reference contains no path segments"]
        });
    }

    const changePropertyPath = formatSegments(changeSegments);
    const refNormalizedPath = propertyRef.normalizedPath || formatSegments(refSegments);

    // 6. Segment-by-segment alignment (never match by leaf name alone)
    let isArrayWildcard = false;
    let matchKind = null;
    const minLen = Math.min(changeSegments.length, refSegments.length);

    for (let i = 0; i < minLen; i += 1) {
        const cSeg = changeSegments[i];
        const rSeg = refSegments[i];

        if (rSeg.kind === "DYNAMIC_KEY") {
            matchKind = "DYNAMIC_KEY_PREFIX";
            break;
        }

        if (rSeg.kind === "REST") {
            matchKind = "REST_DESTRUCTURING";
            break;
        }

        if (cSeg.kind === "ARRAY_ELEMENT" && rSeg.kind === "ARRAY_ELEMENT") {
            if (rSeg.index !== null && rSeg.index !== undefined) {
                isArrayWildcard = true;
            } else if (cSeg.index === null || cSeg.index === undefined) {
                if (rSeg.access === "CALLBACK_ELEMENT") {
                    isArrayWildcard = true;
                }
            }
            continue;
        }

        if (cSeg.kind === "ARRAY_ELEMENT" || rSeg.kind === "ARRAY_ELEMENT") {
            return buildRejection(change, propertyRef, "ARRAY_SHAPE_MISMATCH", {
                changePropertyPath,
                refNormalizedPath,
                confidenceReasons: [
                    `Structural mismatch at segment ${i}: OpenAPI expects ${cSeg.kind} while code accesses ${rSeg.kind}`
                ]
            });
        }

        if (cSeg.kind === "PROPERTY" && rSeg.kind === "PROPERTY") {
            if (cSeg.name !== rSeg.name) {
                return buildRejection(change, propertyRef, "PROPERTY_PATH_MISMATCH", {
                    changePropertyPath,
                    refNormalizedPath,
                    confidenceReasons: [
                        `Property path mismatch at segment ${i}: '${cSeg.name}' !== '${rSeg.name}'`
                    ]
                });
            }
            continue;
        }

        return buildRejection(change, propertyRef, "PROPERTY_PATH_MISMATCH", {
            changePropertyPath,
            refNormalizedPath
        });
    }

    let isTruncatedPathSuspected = false;
    if (matchKind === null) {
        if (changeSegments.length === refSegments.length) {
            matchKind = "EXACT_PROPERTY_MATCH";
        } else if (changeSegments.length < refSegments.length) {
            // Change is on an ancestor (e.g. `details` removed while code reads `details.price`)
            if (!isBreakingParentChange(change)) {
                return buildRejection(change, propertyRef, "NON_BREAKING_PARENT_CHANGE", {
                    changePropertyPath,
                    refNormalizedPath,
                    confidenceReasons: [
                        `Change '${change.type}' on parent '${changePropertyPath}' does not break child access '${refNormalizedPath}'`
                    ]
                });
            }
            matchKind = "PARENT_PREFIX_MATCH";
        } else {
            // Reference is shorter than change path — only match if depth ceiling implies possible truncation
            if (refSegments.length >= maxPropertyPathDepth) {
                isTruncatedPathSuspected = true;
                matchKind = "POSSIBLE_TRUNCATED_PREFIX";
            } else {
                return buildRejection(change, propertyRef, "PROPERTY_PATH_MISMATCH", {
                    changePropertyPath,
                    refNormalizedPath,
                    confidenceReasons: [
                        `Code path '${refNormalizedPath}' is a shorter non-truncated prefix of '${changePropertyPath}'`
                    ]
                });
            }
        }
    }

    // 7. Usage distinction (READ vs WRITE)
    const isWrite = propertyRef.usage === "WRITE";
    const impactUsage = isWrite ? "WRITE_ONLY" : "READ";
    const isReadImpact = !isWrite;

    // 8. Confidence & ambiguity aggregation (weakest-link rule)
    const factors = [];
    const confidenceReasons = [];
    const ambiguityReasons = [];
    let isAmbiguous = false;

    if (propertyRef.confidence) {
        factors.push(propertyRef.confidence);
    }

    if (isExplicitRoot) {
        factors.push("LOW");
        isAmbiguous = true;
        ambiguityReasons.push("Matched via caller-supplied explicitRoots without verified in-file API call provenance");
        confidenceReasons.push("Explicit root provenance lacks verified in-file API call");
    } else {
        confidenceReasons.push(`Verified API response provenance (${provenance})`);
    }

    if (matchKind === "EXACT_PROPERTY_MATCH") {
        confidenceReasons.push(`Exact response property path match ('${changePropertyPath}')`);
    } else if (matchKind === "PARENT_PREFIX_MATCH") {
        factors.push("MEDIUM");
        confidenceReasons.push(
            `Parent property '${changePropertyPath}' changed incompatibly, affecting child access '${refNormalizedPath}'`
        );
    } else if (matchKind === "DYNAMIC_KEY_PREFIX") {
        factors.push("LOW");
        isAmbiguous = true;
        ambiguityReasons.push("Dynamic property key prevents proving exact affected property");
        confidenceReasons.push(`Dynamic key access under matching prefix of '${changePropertyPath}'`);
    } else if (matchKind === "REST_DESTRUCTURING") {
        factors.push("LOW");
        isAmbiguous = true;
        ambiguityReasons.push("Rest destructuring obscures exact consumed properties");
        confidenceReasons.push(`Rest destructuring under matching prefix of '${changePropertyPath}'`);
    } else if (matchKind === "POSSIBLE_TRUNCATED_PREFIX") {
        factors.push("LOW");
        isAmbiguous = true;
        ambiguityReasons.push(
            `Reference reached MAX_PROPERTY_PATH_DEPTH (${maxPropertyPathDepth}); full path may be truncated`
        );
        confidenceReasons.push(
            `Suspected truncated reference path '${refNormalizedPath}' matches prefix of '${changePropertyPath}'`
        );
    }

    if (isArrayWildcard) {
        factors.push("MEDIUM");
        confidenceReasons.push("Matched OpenAPI array item schema via numeric index or collection callback");
    }

    const compositionContext = change.compositionContext ? { ...change.compositionContext } : null;
    if (compositionContext) {
        factors.push("MEDIUM");
        isAmbiguous = true;
        ambiguityReasons.push(
            `Change is scoped to ${compositionContext.kind} branch ${compositionContext.branchIndex}; static access cannot prove runtime variant`
        );
        confidenceReasons.push(`Composition branch context (${compositionContext.kind} #${compositionContext.branchIndex})`);
    }

    const statusCodeUnverified = !is2xx;
    if (statusCodeUnverified) {
        factors.push("LOW");
        isAmbiguous = true;
        ambiguityReasons.push(`Non-2xx status code '${change.statusCode}' matched via opt-in`);
        confidenceReasons.push(`Opt-in match against non-2xx status '${change.statusCode}'`);
    }

    if (contentTypeMismatch) {
        factors.push("LOW");
        isAmbiguous = true;
        ambiguityReasons.push(`Content type '${change.contentType}' differs from JSON parsing`);
    }

    if (isWrite) {
        confidenceReasons.push("Write-only property access; not counted as a response read breakage");
    } else {
        confidenceReasons.push("Response read access");
    }

    if (propertyRef.hasOptionalChaining) {
        confidenceReasons.push("Optional chaining present (mitigation hint; may reduce runtime crash risk)");
    }
    if (propertyRef.hasDefaultValue) {
        confidenceReasons.push("Default value present (mitigation hint; may mask missing property)");
    }

    const confidence = minConfidence(...factors);

    return {
        matched: true,
        matchKind,
        direction: "RESPONSE",
        impactUsage,
        isReadImpact,
        changePropertyPath,
        refNormalizedPath,
        hasOptionalChaining: Boolean(propertyRef.hasOptionalChaining),
        hasDefaultValue: Boolean(propertyRef.hasDefaultValue),
        isArrayWildcard,
        isTruncatedPathSuspected,
        statusCodeUnverified,
        compositionContext,
        provenance,
        isAmbiguous,
        ambiguityReasons,
        rejectionReason: null,
        confidence,
        confidenceReasons
    };
};
