import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { resolvePositiveLimit } from "../apiCalls/astExpressionUtils.js";
import { CodeAnalysisError } from "../astParserError.js";

export const ARRAY_ELEMENT_SEGMENT = Object.freeze({
    kind: "ARRAY_ELEMENT",
    name: null,
    placeholder: "[]"
});

const EXTERNAL_SCHEME_PREFIXES = Object.freeze([
    "http://",
    "https://",
    "file://",
    "ftp://",
    "data:",
    "//"
]);

const isPlainObject = (value) => {
    return value !== null && typeof value === "object" && !Array.isArray(value);
};

const setSafeProperty = (target, key, value) => {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
    });
};

const createPropertySegment = (name) => ({
    kind: "PROPERTY",
    name,
    placeholder: null
});

const formatPathString = (segments) => {
    if (!Array.isArray(segments) || segments.length === 0) {
        return "$";
    }

    let result = "";
    for (const seg of segments) {
        if (seg.kind === "ARRAY_ELEMENT") {
            result += "[]";
        } else if (seg.kind === "PROPERTY") {
            result = result ? `${result}.${seg.name}` : seg.name;
        }
    }
    return result || "$";
};

const formatRefPath = (ref) => {
    return typeof ref === "string" ? ref : null;
};

/**
 * Classifies and decodes a local RFC 6901 JSON Pointer (`#` or `#/...`).
 * Strictly rejects HTTP(S), file, relative external, and malformed pointers.
 */
export const decodeJsonPointer = (ref) => {
    if (typeof ref !== "string" || ref.trim().length === 0) {
        return {
            ok: false,
            code: "INVALID_JSON_POINTER",
            message: "JSON reference must be a non-empty string",
            ref: formatRefPath(ref)
        };
    }

    const lower = ref.toLowerCase();
    for (const prefix of EXTERNAL_SCHEME_PREFIXES) {
        if (lower.startsWith(prefix)) {
            return {
                ok: false,
                code: "EXTERNAL_REF_REJECTED",
                message: `External reference '${ref}' is not allowed`,
                ref
            };
        }
    }

    if (!ref.startsWith("#")) {
        return {
            ok: false,
            code: "EXTERNAL_REF_REJECTED",
            message: `External or non-local reference '${ref}' is not allowed`,
            ref
        };
    }

    if (ref === "#") {
        return { ok: true, ref, segments: [] };
    }

    if (!ref.startsWith("#/")) {
        return {
            ok: false,
            code: "INVALID_JSON_POINTER",
            message: `Malformed local JSON Pointer '${ref}'`,
            ref
        };
    }

    const rawSegments = ref.slice(2).split("/");
    const segments = [];

    for (const rawSegment of rawSegments) {
        let percentDecoded;
        try {
            percentDecoded = decodeURIComponent(rawSegment);
        } catch {
            return {
                ok: false,
                code: "INVALID_JSON_POINTER",
                message: `Malformed percent-encoding in JSON Pointer '${ref}'`,
                ref
            };
        }

        // RFC 6901 order: decode '~1' -> '/' before '~0' -> '~'
        const decoded = percentDecoded.replace(/~1/g, "/").replace(/~0/g, "~");
        segments.push(decoded);
    }

    return { ok: true, ref, segments };
};

/**
 * Resolves a local JSON Pointer reference against an OpenAPI specification document.
 * Uses Object.hasOwn() at every step to prevent prototype traversal and never mutates spec.
 */
export const resolveLocalRef = (spec, ref) => {
    const decoded = decodeJsonPointer(ref);
    if (!decoded.ok) {
        return decoded;
    }

    if (!isPlainObject(spec)) {
        return {
            ok: false,
            code: "MISSING_REF_TARGET",
            message: `Cannot resolve reference '${ref}' because root specification is not an object`,
            ref
        };
    }

    let current = spec;
    for (const segment of decoded.segments) {
        if (current === null || typeof current !== "object") {
            return {
                ok: false,
                code: "MISSING_REF_TARGET",
                message: `Reference '${ref}' target not found at segment '${segment}'`,
                ref
            };
        }

        if (Array.isArray(current)) {
            if (!/^(0|[1-9]\d*)$/.test(segment)) {
                return {
                    ok: false,
                    code: "MISSING_REF_TARGET",
                    message: `Reference '${ref}' uses invalid array index '${segment}'`,
                    ref
                };
            }
            const index = Number(segment);
            if (index < 0 || index >= current.length) {
                return {
                    ok: false,
                    code: "MISSING_REF_TARGET",
                    message: `Reference '${ref}' array index ${segment} is out of bounds`,
                    ref
                };
            }
            current = current[index];
            continue;
        }

        if (!Object.hasOwn(current, segment)) {
            return {
                ok: false,
                code: "MISSING_REF_TARGET",
                message: `Reference '${ref}' target not found at segment '${segment}'`,
                ref
            };
        }

        current = current[segment];
    }

    if (current === undefined) {
        return {
            ok: false,
            code: "MISSING_REF_TARGET",
            message: `Reference '${ref}' resolved to undefined`,
            ref
        };
    }

    return {
        ok: true,
        ref,
        segments: decoded.segments,
        target: current
    };
};

/**
 * Normalizes OpenAPI 3.0 `type`/`nullable` and OpenAPI 3.1 `type` arrays without mutating input.
 */
export const normalizeSchemaType = (schema) => {
    if (!isPlainObject(schema)) {
        return {
            types: [],
            primaryType: null,
            nullable: false,
            inferredObject: false
        };
    }

    const typeSet = new Set();
    let nullable = schema.nullable === true;
    let hasExplicitType = false;

    if (typeof schema.type === "string" && schema.type.length > 0) {
        hasExplicitType = true;
        if (schema.type === "null") {
            nullable = true;
        } else {
            typeSet.add(schema.type);
        }
    } else if (Array.isArray(schema.type)) {
        hasExplicitType = true;
        for (const entry of schema.type) {
            if (typeof entry !== "string" || entry.length === 0) {
                continue;
            }
            if (entry === "null") {
                nullable = true;
            } else {
                typeSet.add(entry);
            }
        }
    }

    let inferredObject = false;
    if (!hasExplicitType && isPlainObject(schema.properties)) {
        typeSet.add("object");
        inferredObject = true;
    }

    const types = Array.from(typeSet);
    return {
        types,
        primaryType: types.length === 1 ? types[0] : null,
        nullable,
        inferredObject
    };
};

const resolveLimits = (options = {}) => ({
    maxDepth: resolvePositiveLimit(
        options.maxDepth,
        CODE_ANALYSIS_LIMITS.MAX_OPENAPI_SCHEMA_DEPTH,
        CODE_ANALYSIS_LIMITS.MAX_OPENAPI_SCHEMA_DEPTH,
        "maxDepth"
    ),
    maxRefExpansions: resolvePositiveLimit(
        options.maxRefExpansions,
        CODE_ANALYSIS_LIMITS.MAX_OPENAPI_REF_EXPANSIONS,
        CODE_ANALYSIS_LIMITS.MAX_OPENAPI_REF_EXPANSIONS,
        "maxRefExpansions"
    )
});

const buildEmptyNormalizedSchema = ({ pathSegments, ref = null, flags = {} }) => ({
    ref,
    path: formatPathString(pathSegments),
    pathSegments: pathSegments.map((seg) => ({ ...seg })),
    types: [],
    primaryType: null,
    nullable: false,
    inferredObject: false,
    properties: {},
    required: [],
    items: null,
    oneOf: [],
    anyOf: [],
    mergedFromAllOf: false,
    isCircular: Boolean(flags.isCircular),
    isTruncated: Boolean(flags.isTruncated),
    hasUnsupportedPrefixItems: Boolean(flags.hasUnsupportedPrefixItems)
});

const mergeTypesIntoSet = (targetSet, types) => {
    for (const typeName of types) {
        targetSet.add(typeName);
    }
};

const unionRequired = (targetSet, requiredList) => {
    if (!Array.isArray(requiredList)) {
        return;
    }
    for (const key of requiredList) {
        if (typeof key === "string" && key.length > 0) {
            targetSet.add(key);
        }
    }
};

/**
 * Normalizes and resolves an OpenAPI schema (local `$ref`, cycles, implicit objects,
 * arrays via `ARRAY_ELEMENT`, `allOf` merging, separate `oneOf`/`anyOf` branches,
 * and OpenAPI 3.0/3.1 nullability). Never mutates the input specification and returns
 * strictly JSON-safe output.
 */
export const normalizeSchema = (schema, options = {}) => {
    const limits = resolveLimits(options);
    const spec = options.spec ?? null;
    const signal = options.signal;
    const startDepth = Number.isInteger(options.startDepth) && options.startDepth >= 0
        ? options.startDepth
        : 0;
    const initialPathSegments = Array.isArray(options.pathSegments)
        ? options.pathSegments.map((seg) => ({ ...seg }))
        : [];

    const warnings = [];
    const refCache = new Map();
    const activeRefs = new Set();
    const activeObjects = new Set();

    let refExpansions = 0;
    let maxDepthReached = startDepth;
    let circularRefCount = 0;
    let depthLimitExceeded = false;
    let refLimitExceeded = false;
    let externalRefRejectedCount = 0;
    let missingRefCount = 0;

    const checkAbort = () => {
        if (signal?.aborted) {
            throw new CodeAnalysisError(
                "ANALYSIS_ABORTED",
                "OpenAPI schema normalization was aborted",
                { statusCode: 408 }
            );
        }
    };

    const addWarning = (code, message, pathSegments, extra = {}) => {
        const warning = {
            code,
            message,
            path: formatPathString(pathSegments)
        };
        if (extra.ref !== undefined) {
            warning.ref = extra.ref;
        }
        if (extra.branchIndex !== undefined) {
            warning.branchIndex = extra.branchIndex;
        }
        if (extra.property !== undefined) {
            warning.property = extra.property;
        }
        warnings.push(warning);
    };

    const lookupRef = (ref) => {
        if (refCache.has(ref)) {
            return refCache.get(ref);
        }
        const resolved = resolveLocalRef(spec, ref);
        refCache.set(ref, resolved);
        return resolved;
    };

    const mergeNormalizedObjectInto = (
        targetPropsMap,
        targetRequiredSet,
        targetTypesSet,
        sourceNormalized,
        pathSegments
    ) => {
        // Check conflicting scalar types across allOf members
        if (
            targetTypesSet.size > 0 &&
            sourceNormalized.types.length > 0
        ) {
            const existingTypes = Array.from(targetTypesSet);
            const hasOverlap = sourceNormalized.types.some((t) => targetTypesSet.has(t));
            if (!hasOverlap) {
                addWarning(
                    "ALL_OF_TYPE_CONFLICT",
                    `Conflicting schema types in allOf: [${existingTypes.join(", ")}] vs [${sourceNormalized.types.join(", ")}]`,
                    pathSegments
                );
            }
        }

        mergeTypesIntoSet(targetTypesSet, sourceNormalized.types);
        unionRequired(targetRequiredSet, sourceNormalized.required);

        for (const key of Object.keys(sourceNormalized.properties)) {
            if (!Object.hasOwn(sourceNormalized.properties, key)) {
                continue;
            }
            const incomingProp = sourceNormalized.properties[key];
            if (!targetPropsMap.has(key)) {
                targetPropsMap.set(key, incomingProp);
                continue;
            }

            const existingProp = targetPropsMap.get(key);
            const combinedTypesSet = new Set(existingProp.types);
            if (
                combinedTypesSet.size > 0 &&
                incomingProp.types.length > 0 &&
                !incomingProp.types.some((t) => combinedTypesSet.has(t))
            ) {
                addWarning(
                    "ALL_OF_PROPERTY_TYPE_CONFLICT",
                    `Conflicting property types in allOf for '${key}': [${existingProp.types.join(", ")}] vs [${incomingProp.types.join(", ")}]`,
                    [...pathSegments, createPropertySegment(key)],
                    { property: key }
                );
            }

            const mergedPropMap = new Map();
            for (const subKey of Object.keys(existingProp.properties)) {
                if (Object.hasOwn(existingProp.properties, subKey)) {
                    mergedPropMap.set(subKey, existingProp.properties[subKey]);
                }
            }
            for (const subKey of Object.keys(incomingProp.properties)) {
                if (Object.hasOwn(incomingProp.properties, subKey)) {
                    mergedPropMap.set(subKey, incomingProp.properties[subKey]);
                }
            }

            const mergedReqSet = new Set([
                ...existingProp.required,
                ...incomingProp.required
            ]);

            mergeTypesIntoSet(combinedTypesSet, incomingProp.types);
            const mergedTypes = Array.from(combinedTypesSet);
            const mergedPropsObj = {};
            for (const [subKey, subVal] of mergedPropMap.entries()) {
                setSafeProperty(mergedPropsObj, subKey, subVal);
            }

            targetPropsMap.set(key, {
                ...existingProp,
                ...incomingProp,
                types: mergedTypes,
                primaryType: mergedTypes.length === 1 ? mergedTypes[0] : null,
                nullable: existingProp.nullable || incomingProp.nullable,
                inferredObject: existingProp.inferredObject || incomingProp.inferredObject,
                properties: mergedPropsObj,
                required: Array.from(mergedReqSet),
                items: incomingProp.items ?? existingProp.items,
                oneOf: incomingProp.oneOf.length > 0 ? incomingProp.oneOf : existingProp.oneOf,
                anyOf: incomingProp.anyOf.length > 0 ? incomingProp.anyOf : existingProp.anyOf,
                mergedFromAllOf: true,
                isCircular: existingProp.isCircular || incomingProp.isCircular,
                isTruncated: existingProp.isTruncated || incomingProp.isTruncated,
                hasUnsupportedPrefixItems:
                    existingProp.hasUnsupportedPrefixItems || incomingProp.hasUnsupportedPrefixItems
            });
        }
    };

    const normalizeNode = (currentSchema, pathSegments, depth, sourceRef = null) => {
        checkAbort();

        if (depth > maxDepthReached) {
            maxDepthReached = depth;
        }

        if (depth > limits.maxDepth) {
            depthLimitExceeded = true;
            addWarning(
                "MAX_SCHEMA_DEPTH_EXCEEDED",
                `Schema exceeded maximum resolution depth of ${limits.maxDepth}`,
                pathSegments,
                { ref: sourceRef }
            );
            return buildEmptyNormalizedSchema({
                pathSegments,
                ref: sourceRef,
                flags: { isTruncated: true }
            });
        }

        if (!isPlainObject(currentSchema)) {
            return buildEmptyNormalizedSchema({ pathSegments, ref: sourceRef });
        }

        // Detect circular JS object references (e.g., pre-dereferenced OpenAPI documents)
        if (activeObjects.has(currentSchema)) {
            circularRefCount += 1;
            addWarning(
                "CIRCULAR_SCHEMA_REFERENCE",
                "Circular schema object reference detected; stopped recursion",
                pathSegments,
                { ref: sourceRef }
            );
            return buildEmptyNormalizedSchema({
                pathSegments,
                ref: sourceRef,
                flags: { isCircular: true }
            });
        }

        // Handle $ref before inspecting sibling keywords (preserves OpenAPI 3.1 siblings if any)
        const hasRef = typeof currentSchema.$ref === "string";
        if (hasRef) {
            const ref = currentSchema.$ref;

            if (activeRefs.has(ref)) {
                circularRefCount += 1;
                addWarning(
                    "CIRCULAR_SCHEMA_REFERENCE",
                    `Circular reference '${ref}' detected; stopped recursion`,
                    pathSegments,
                    { ref }
                );
                return buildEmptyNormalizedSchema({
                    pathSegments,
                    ref,
                    flags: { isCircular: true }
                });
            }

            if (refExpansions >= limits.maxRefExpansions) {
                refLimitExceeded = true;
                addWarning(
                    "REF_EXPANSION_LIMIT_EXCEEDED",
                    `Exceeded maximum local $ref expansion limit of ${limits.maxRefExpansions}`,
                    pathSegments,
                    { ref }
                );
                return buildEmptyNormalizedSchema({
                    pathSegments,
                    ref,
                    flags: { isTruncated: true }
                });
            }

            const resolved = lookupRef(ref);
            if (!resolved.ok) {
                if (resolved.code === "EXTERNAL_REF_REJECTED") {
                    externalRefRejectedCount += 1;
                } else {
                    missingRefCount += 1;
                }
                addWarning(resolved.code, resolved.message, pathSegments, { ref });
                return buildEmptyNormalizedSchema({
                    pathSegments,
                    ref,
                    flags: { isTruncated: true }
                });
            }

            refExpansions += 1;
            activeRefs.add(ref);
            activeObjects.add(currentSchema);
            try {
                const targetNormalized = normalizeNode(
                    resolved.target,
                    pathSegments,
                    depth + 1,
                    ref
                );
                // Preserve sibling OpenAPI 3.0/3.1 nullable annotations when present
                if (currentSchema.nullable === true && !targetNormalized.nullable) {
                    return {
                        ...targetNormalized,
                        nullable: true,
                        ref
                    };
                }
                return {
                    ...targetNormalized,
                    ref
                };
            } finally {
                activeRefs.delete(ref);
                activeObjects.delete(currentSchema);
            }
        }

        activeObjects.add(currentSchema);
        try {
            const typeInfo = normalizeSchemaType(currentSchema);
            const typesSet = new Set(typeInfo.types);
            const propsMap = new Map();
            const requiredSet = new Set();
            let nullable = typeInfo.nullable;
            let inferredObject = typeInfo.inferredObject;
            let mergedFromAllOf = false;
            let hasUnsupportedPrefixItems = false;

            unionRequired(requiredSet, currentSchema.required);

            // Own properties (works even when type: "object" is omitted)
            if (isPlainObject(currentSchema.properties)) {
                if (typesSet.size === 0) {
                    typesSet.add("object");
                    inferredObject = true;
                }

                for (const propName of Object.keys(currentSchema.properties)) {
                    if (!Object.hasOwn(currentSchema.properties, propName)) {
                        continue;
                    }
                    const propSchema = currentSchema.properties[propName];
                    const propPath = [...pathSegments, createPropertySegment(propName)];
                    propsMap.set(propName, normalizeNode(propSchema, propPath, depth + 1, null));
                }
            }

            // Initialize composition & array holders before allOf so nested oneOf/anyOf/items are preserved
            let normalizedItems = null;
            const oneOfBranches = [];
            const anyOfBranches = [];

            // allOf: merge compatible object properties and union required arrays
            if (Array.isArray(currentSchema.allOf) && currentSchema.allOf.length > 0) {
                mergedFromAllOf = true;
                for (let i = 0; i < currentSchema.allOf.length; i += 1) {
                    const sub = normalizeNode(currentSchema.allOf[i], pathSegments, depth + 1, null);
                    if (sub.nullable) {
                        nullable = true;
                    }
                    if (sub.hasUnsupportedPrefixItems) {
                        hasUnsupportedPrefixItems = true;
                    }
                    if (sub.items && !normalizedItems) {
                        normalizedItems = sub.items;
                    }
                    if (Array.isArray(sub.oneOf) && sub.oneOf.length > 0) {
                        for (const branch of sub.oneOf) {
                            oneOfBranches.push({
                                ...branch,
                                branchIndex: oneOfBranches.length
                            });
                        }
                    }
                    if (Array.isArray(sub.anyOf) && sub.anyOf.length > 0) {
                        for (const branch of sub.anyOf) {
                            anyOfBranches.push({
                                ...branch,
                                branchIndex: anyOfBranches.length
                            });
                        }
                    }
                    mergeNormalizedObjectInto(propsMap, requiredSet, typesSet, sub, pathSegments);
                }
            }

            // Arrays: items + warning for unsupported prefixItems tuple schemas
            if (Array.isArray(currentSchema.prefixItems)) {
                hasUnsupportedPrefixItems = true;
                addWarning(
                    "UNSUPPORTED_PREFIX_ITEMS",
                    "Tuple schemas using 'prefixItems' are not flattened; handle conservatively",
                    pathSegments,
                    { ref: sourceRef }
                );
            }

            if (isPlainObject(currentSchema.items)) {
                if (typesSet.size === 0) {
                    typesSet.add("array");
                }
                const itemPath = [...pathSegments, { ...ARRAY_ELEMENT_SEGMENT }];
                normalizedItems = normalizeNode(currentSchema.items, itemPath, depth + 1, null);
            }

            // oneOf: retain individual branches (do not flatten)
            if (Array.isArray(currentSchema.oneOf)) {
                for (let i = 0; i < currentSchema.oneOf.length; i += 1) {
                    const rawBranch = currentSchema.oneOf[i];
                    const branchRef = isPlainObject(rawBranch) && typeof rawBranch.$ref === "string"
                        ? rawBranch.$ref
                        : null;
                    const branchSchema = normalizeNode(rawBranch, pathSegments, depth + 1, null);
                    oneOfBranches.push({
                        branchIndex: oneOfBranches.length,
                        ref: branchRef ?? branchSchema.ref,
                        schema: branchSchema
                    });
                }
            }

            // anyOf: retain individual branches (do not flatten)
            if (Array.isArray(currentSchema.anyOf)) {
                for (let i = 0; i < currentSchema.anyOf.length; i += 1) {
                    const rawBranch = currentSchema.anyOf[i];
                    const branchRef = isPlainObject(rawBranch) && typeof rawBranch.$ref === "string"
                        ? rawBranch.$ref
                        : null;
                    const branchSchema = normalizeNode(rawBranch, pathSegments, depth + 1, null);
                    anyOfBranches.push({
                        branchIndex: anyOfBranches.length,
                        ref: branchRef ?? branchSchema.ref,
                        schema: branchSchema
                    });
                }
            }

            const properties = {};
            for (const [key, value] of propsMap.entries()) {
                setSafeProperty(properties, key, value);
            }

            const types = Array.from(typesSet);
            return {
                ref: sourceRef,
                path: formatPathString(pathSegments),
                pathSegments: pathSegments.map((seg) => ({ ...seg })),
                types,
                primaryType: types.length === 1 ? types[0] : null,
                nullable,
                inferredObject,
                properties,
                required: Array.from(requiredSet),
                items: normalizedItems,
                oneOf: oneOfBranches,
                anyOf: anyOfBranches,
                mergedFromAllOf,
                isCircular: false,
                isTruncated: false,
                hasUnsupportedPrefixItems
            };
        } finally {
            activeObjects.delete(currentSchema);
        }
    };

    const normalized = normalizeNode(schema, initialPathSegments, startDepth, null);

    return {
        schema: normalized,
        warnings,
        metadata: {
            maxDepth: limits.maxDepth,
            maxRefExpansions: limits.maxRefExpansions,
            maxDepthReached,
            refExpansions,
            circularRefCount,
            depthLimitExceeded,
            refLimitExceeded,
            externalRefRejectedCount,
            missingRefCount,
            warningCount: warnings.length
        }
    };
};

/**
 * Convenience helper to bind a spec document and default limits into a reusable resolver.
 */
export const createSchemaResolver = (spec, defaultOptions = {}) => {
    const validatedLimits = resolveLimits(defaultOptions);
    return {
        resolveRef: (ref) => resolveLocalRef(spec, ref),
        normalize: (schema, overrides = {}) => normalizeSchema(schema, {
            ...defaultOptions,
            maxDepth: overrides.maxDepth ?? validatedLimits.maxDepth,
            maxRefExpansions: overrides.maxRefExpansions ?? validatedLimits.maxRefExpansions,
            ...overrides,
            spec
        })
    };
};
