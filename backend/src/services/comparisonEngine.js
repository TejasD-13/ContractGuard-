import crypto from "node:crypto";

import { CODE_ANALYSIS_LIMITS } from "../config/codeAnalysisConfig.js";
import {
    ARRAY_ELEMENT_SEGMENT,
    createSchemaResolver
} from "./codeAnalysis/correlation/schemaResolver.js";

// Supported HTTP methods
const HTTP_METHODS = Object.freeze([
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "options",
    "head",
    "trace"
]);

const HTTP_METHOD_SET = new Set(HTTP_METHODS);
const MAX_OBJECT_REF_CHAIN = 16;

const isPlainObject = (value) => {
    return value !== null && typeof value === "object" && !Array.isArray(value);
};

const validateSpecification = (specification) => {
    if (!isPlainObject(specification)) {
        throw new Error("Invalid OpenAPI specification");
    }

    if (specification.paths !== undefined && !isPlainObject(specification.paths)) {
        throw new Error("Invalid OpenAPI specification: paths must be an object");
    }
};

const normalizePathString = (rawPath) => {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        return "/";
    }

    const withLeading = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const segments = withLeading.split("/").filter((segment) => segment.length > 0);
    return segments.length === 0 ? "/" : `/${segments.join("/")}`;
};

const canonicalizeTemplatePath = (normalizedPath) => {
    if (normalizedPath === "/") {
        return { canonicalPath: "/", paramNames: [] };
    }

    const paramNames = [];
    const canonicalSegments = normalizedPath
        .split("/")
        .filter((segment) => segment.length > 0)
        .map((segment) => {
            if (segment.startsWith("{") && segment.endsWith("}") && segment.length > 2) {
                paramNames.push(segment.slice(1, -1));
                return "{}";
            }
            return segment;
        });

    return {
        canonicalPath: `/${canonicalSegments.join("/")}`,
        paramNames
    };
};

const buildChangeId = ({
    type,
    direction = "",
    path = "",
    method = "",
    statusCode = "",
    contentType = "",
    normalizedPropertyPath = "",
    parameter = "",
    location = "",
    compositionContext = null,
    oldPath = "",
    newPath = ""
}) => {
    const compositionKey = compositionContext
        ? `${compositionContext.kind}:${compositionContext.branchIndex}:${compositionContext.ref || ""}`
        : "";

    const fingerprint = JSON.stringify([
        type,
        direction || "",
        path || "",
        method || "",
        statusCode || "",
        contentType || "",
        normalizedPropertyPath || "",
        parameter || "",
        location || "",
        compositionKey,
        oldPath || "",
        newPath || ""
    ]);

    const digest = crypto.createHash("sha256").update(fingerprint).digest("hex").slice(0, 16);
    return `chg_${digest}`;
};

const attachChangeId = (change) => ({
    changeId: buildChangeId(change),
    ...change
});

const formatPropertyPath = (segments) => {
    if (!Array.isArray(segments) || segments.length === 0) {
        return "";
    }

    let result = "";
    for (const seg of segments) {
        if (seg.kind === "ARRAY_ELEMENT") {
            result += "[]";
        } else if (seg.kind === "PROPERTY") {
            result = result ? `${result}.${seg.name}` : seg.name;
        }
    }
    return result;
};

const getParentPropertyPath = (segments) => {
    if (!Array.isArray(segments) || segments.length <= 1) {
        return "";
    }
    return formatPropertyPath(segments.slice(0, -1));
};

const cloneSegments = (segments) => {
    if (!Array.isArray(segments)) {
        return [];
    }
    return segments.map((seg) => ({ ...seg }));
};

const formatTypeLabel = (types) => {
    if (!Array.isArray(types) || types.length === 0) {
        return null;
    }
    const sorted = [...types].sort();
    return sorted.length === 1 ? sorted[0] : sorted.join("|");
};

const areTypeSetsEqual = (typesA, typesB) => {
    const sortedA = [...new Set(typesA)].sort();
    const sortedB = [...new Set(typesB)].sort();
    if (sortedA.length !== sortedB.length) {
        return false;
    }
    for (let i = 0; i < sortedA.length; i += 1) {
        if (sortedA[i] !== sortedB[i]) {
            return false;
        }
    }
    return true;
};

const areTypesCompatible = (typesA = [], typesB = []) => {
    if (typesA.length === 0 || typesB.length === 0) {
        return true;
    }
    const setA = new Set(typesA);
    return typesB.some((t) => setA.has(t));
};

const buildSchemaValueSnapshot = (norm, required = null) => {
    if (!norm) {
        return null;
    }
    const snapshot = {
        types: [...norm.types],
        nullable: Boolean(norm.nullable)
    };
    if (required !== null) {
        snapshot.required = Boolean(required);
    }
    return snapshot;
};

const resolveObjectWithRef = (obj, resolver, warnings, context = {}) => {
    let current = obj;
    const activeRefs = new Set();
    let hops = 0;

    while (isPlainObject(current) && typeof current.$ref === "string") {
        const ref = current.$ref;
        if (activeRefs.has(ref)) {
            warnings.push({
                code: "CIRCULAR_SCHEMA_REFERENCE",
                side: context.side,
                path: context.path,
                method: context.method ?? null,
                ref,
                message: `Circular local reference '${ref}' detected while resolving ${context.target || "object"}`
            });
            return null;
        }

        if (hops >= MAX_OBJECT_REF_CHAIN) {
            warnings.push({
                code: "MAX_SCHEMA_DEPTH_EXCEEDED",
                side: context.side,
                path: context.path,
                method: context.method ?? null,
                ref,
                message: `Exceeded local reference chain limit of ${MAX_OBJECT_REF_CHAIN} while resolving ${context.target || "object"}`
            });
            return null;
        }

        const resolved = resolver.resolveRef(ref);
        if (!resolved.ok) {
            warnings.push({
                code: resolved.code,
                side: context.side,
                path: context.path,
                method: context.method ?? null,
                ref,
                message: resolved.message
            });
            return null;
        }

        activeRefs.add(ref);
        current = resolved.target;
        hops += 1;
    }

    return isPlainObject(current) ? current : null;
};

const extractMethods = (pathItem) => {
    if (!isPlainObject(pathItem)) {
        return [];
    }

    const methods = [];
    for (const key of Object.keys(pathItem)) {
        if (!Object.hasOwn(pathItem, key)) {
            continue;
        }
        const lower = key.toLowerCase();
        if (HTTP_METHOD_SET.has(lower) && isPlainObject(pathItem[key])) {
            methods.push(lower);
        }
    }
    return methods;
};

/**
 * Builds a normalized endpoint index keyed by canonical positional template path.
 * Preserves raw path strings, flags duplicate/ambiguous normalized paths, and enforces
 * CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX.
 */
const buildPathIndex = (specification, warnings, side) => {
    validateSpecification(specification);

    const pathsObj = specification.paths || {};
    const maxPaths = CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX;
    const byCanonical = new Map();
    const ambiguousCanonical = new Set();

    let count = 0;
    for (const rawPath of Object.keys(pathsObj)) {
        if (!Object.hasOwn(pathsObj, rawPath)) {
            continue;
        }

        const pathItem = pathsObj[rawPath];
        if (!isPlainObject(pathItem)) {
            continue;
        }

        if (count >= maxPaths) {
            warnings.push({
                code: "MAX_PATHS_INDEX_EXCEEDED",
                side,
                path: rawPath,
                method: null,
                message: `Exceeded maximum indexed OpenAPI paths limit of ${maxPaths}`
            });
            break;
        }

        count += 1;
        const normalizedPath = normalizePathString(rawPath);
        const { canonicalPath, paramNames } = canonicalizeTemplatePath(normalizedPath);
        const entry = {
            rawPath,
            normalizedPath,
            canonicalPath,
            paramNames,
            pathItem,
            methods: extractMethods(pathItem)
        };

        if (!byCanonical.has(canonicalPath)) {
            byCanonical.set(canonicalPath, [entry]);
        } else {
            const bucket = byCanonical.get(canonicalPath);
            bucket.push(entry);
            ambiguousCanonical.add(canonicalPath);
            warnings.push({
                code: "AMBIGUOUS_NORMALIZED_PATH",
                side,
                canonicalPath,
                paths: bucket.map((item) => item.rawPath),
                message: `Duplicate normalized path '${canonicalPath}' found in ${side} specification`
            });
        }
    }

    return {
        byCanonical,
        ambiguousCanonical,
        pathCount: count
    };
};

const matchEndpointEntries = (oldIndex, newIndex) => {
    const matchedPairs = [];
    const removedEntries = [];
    const addedEntries = [];

    const visitedNewRaw = new Set();

    for (const [canonicalPath, oldBucket] of oldIndex.byCanonical.entries()) {
        const newBucket = newIndex.byCanonical.get(canonicalPath) || [];

        if (newBucket.length === 0) {
            for (const oldEntry of oldBucket) {
                removedEntries.push(oldEntry);
            }
            continue;
        }

        // First match identical raw paths (safe even when canonical path has duplicates)
        const unmatchedOld = [];
        const remainingNew = [...newBucket];

        for (const oldEntry of oldBucket) {
            const exactIdx = remainingNew.findIndex((n) => n.rawPath === oldEntry.rawPath);
            if (exactIdx !== -1) {
                const [newEntry] = remainingNew.splice(exactIdx, 1);
                visitedNewRaw.add(newEntry.rawPath);
                matchedPairs.push({ oldEntry, newEntry, canonicalPath });
            } else {
                unmatchedOld.push(oldEntry);
            }
        }

        // Next match unambiguous normalized singletons (e.g. /users/{id} <-> /users/{userId})
        if (
            unmatchedOld.length === 1 &&
            remainingNew.length === 1 &&
            !oldIndex.ambiguousCanonical.has(canonicalPath) &&
            !newIndex.ambiguousCanonical.has(canonicalPath)
        ) {
            const oldEntry = unmatchedOld[0];
            const newEntry = remainingNew[0];
            visitedNewRaw.add(newEntry.rawPath);
            matchedPairs.push({ oldEntry, newEntry, canonicalPath });
            continue;
        }

        // Ambiguous or unpaired entries are reported without guessing
        for (const oldEntry of unmatchedOld) {
            removedEntries.push(oldEntry);
        }
        for (const newEntry of remainingNew) {
            if (!visitedNewRaw.has(newEntry.rawPath)) {
                addedEntries.push(newEntry);
                visitedNewRaw.add(newEntry.rawPath);
            }
        }
    }

    for (const [canonicalPath, newBucket] of newIndex.byCanonical.entries()) {
        if (oldIndex.byCanonical.has(canonicalPath)) {
            continue;
        }
        for (const newEntry of newBucket) {
            if (!visitedNewRaw.has(newEntry.rawPath)) {
                addedEntries.push(newEntry);
                visitedNewRaw.add(newEntry.rawPath);
            }
        }
    }

    return { matchedPairs, removedEntries, addedEntries };
};

const emitSchemaWarnings = (normResult, warnings, ctx) => {
    if (!normResult || !Array.isArray(normResult.warnings)) {
        return;
    }
    for (const w of normResult.warnings) {
        warnings.push({
            ...w,
            side: ctx.side,
            endpoint: ctx.path,
            method: ctx.method,
            statusCode: ctx.statusCode ?? null,
            contentType: ctx.contentType ?? null
        });
    }
};

// Compare two OpenAPI specifications at endpoint & method level
export const compareEndpoints = (oldSpec, newSpec) => {
    const warnings = [];
    const oldIndex = buildPathIndex(oldSpec, warnings, "old");
    const newIndex = buildPathIndex(newSpec, warnings, "new");

    const { matchedPairs, removedEntries, addedEntries } = matchEndpointEntries(oldIndex, newIndex);
    const changes = [];

    // 1. Removed endpoints
    for (const oldEntry of removedEntries) {
        changes.push(attachChangeId({
            type: "ENDPOINT_REMOVED",
            severity: "BREAKING",
            direction: "ENDPOINT",
            path: oldEntry.rawPath,
            method: null,
            message: `Endpoint ${oldEntry.rawPath} was removed`
        }));
    }

    // 2. Added endpoints
    for (const newEntry of addedEntries) {
        changes.push(attachChangeId({
            type: "ENDPOINT_ADDED",
            severity: "NON_BREAKING",
            direction: "ENDPOINT",
            path: newEntry.rawPath,
            method: null,
            message: `Endpoint ${newEntry.rawPath} was added`
        }));
    }

    // 3. Matched endpoints: detect param-name renames and compare HTTP methods
    for (const { oldEntry, newEntry } of matchedPairs) {
        const endpointPath = newEntry.rawPath;

        if (
            oldEntry.normalizedPath !== newEntry.normalizedPath &&
            oldEntry.canonicalPath === newEntry.canonicalPath
        ) {
            changes.push(attachChangeId({
                type: "PATH_TEMPLATE_PARAMETER_RENAMED",
                severity: "NON_BREAKING",
                direction: "ENDPOINT",
                path: endpointPath,
                method: null,
                oldPath: oldEntry.rawPath,
                newPath: newEntry.rawPath,
                oldValue: { path: oldEntry.rawPath, parameters: [...oldEntry.paramNames] },
                newValue: { path: newEntry.rawPath, parameters: [...newEntry.paramNames] },
                message: `Path template parameters changed from '${oldEntry.rawPath}' to '${newEntry.rawPath}'`
            }));
        }

        const oldMethods = oldEntry.methods;
        const newMethods = newEntry.methods;

        for (const method of oldMethods) {
            if (!newMethods.includes(method)) {
                changes.push(attachChangeId({
                    type: "METHOD_REMOVED",
                    severity: "BREAKING",
                    direction: "ENDPOINT",
                    path: endpointPath,
                    method: method.toUpperCase(),
                    message: `${method.toUpperCase()} method was removed from ${endpointPath}`
                }));
            }
        }

        for (const method of newMethods) {
            if (!oldMethods.includes(method)) {
                changes.push(attachChangeId({
                    type: "METHOD_ADDED",
                    severity: "NON_BREAKING",
                    direction: "ENDPOINT",
                    path: endpointPath,
                    method: method.toUpperCase(),
                    message: `${method.toUpperCase()} method was added to ${endpointPath}`
                }));
            }
        }
    }

    return {
        totalChanges: changes.length,
        changes,
        warnings,
        metadata: {
            oldPathCount: oldIndex.pathCount,
            newPathCount: newIndex.pathCount,
            ambiguousPathCount: oldIndex.ambiguousCanonical.size + newIndex.ambiguousCanonical.size,
            maxPathsPerIndex: CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX
        }
    };
};

const buildCompositionLabel = (compositionContext) => {
    if (!compositionContext) {
        return "";
    }
    return ` in ${compositionContext.kind} branch ${compositionContext.branchIndex}`;
};

const matchCompositionBranches = (oldBranches, newBranches) => {
    const matched = [];
    const removed = [];
    const added = [];

    const usedNew = new Set();

    // First match branches with identical non-null $ref
    const unmatchedOld = [];
    for (const oldBranch of oldBranches) {
        if (oldBranch.ref) {
            const newIdx = newBranches.findIndex(
                (nb, i) => !usedNew.has(i) && nb.ref === oldBranch.ref
            );
            if (newIdx !== -1) {
                usedNew.add(newIdx);
                matched.push({ oldBranch, newBranch: newBranches[newIdx] });
                continue;
            }
        }
        unmatchedOld.push(oldBranch);
    }

    const unmatchedNew = newBranches.filter((_, i) => !usedNew.has(i));

    // If remaining counts match, pair positionally; otherwise report structural additions/removals
    if (unmatchedOld.length === unmatchedNew.length) {
        for (let i = 0; i < unmatchedOld.length; i += 1) {
            matched.push({ oldBranch: unmatchedOld[i], newBranch: unmatchedNew[i] });
        }
    } else {
        for (const oldBranch of unmatchedOld) {
            removed.push(oldBranch);
        }
        for (const newBranch of unmatchedNew) {
            added.push(newBranch);
        }
    }

    return { matched, removed, added };
};

const emitPropertyChange = (changes, base, extra = {}) => {
    const change = {
        ...base,
        ...extra
    };
    if (base.compositionContext) {
        change.compositionContext = { ...base.compositionContext };
    }
    changes.push(attachChangeId(change));
};

/**
 * Direction-aware recursive diff over normalized OpenAPI schemas produced by schemaResolver.js.
 * Preserves endpoint `path` untouched, retains `method` / `statusCode` / `contentType` / `direction`,
 * handles implicit objects, arrays (`ARRAY_ELEMENT`), `oneOf`/`anyOf` branches without flattening,
 * type sets, nullability, and required flips, and skips false removals on circular/truncated nodes.
 */
const diffNormalizedSchemas = (oldNorm, newNorm, ctx, changes) => {
    if (!oldNorm || !newNorm) {
        return;
    }

    // Never emit false removals/additions when either subtree was truncated or circular
    if (
        oldNorm.isCircular ||
        newNorm.isCircular ||
        oldNorm.isTruncated ||
        newNorm.isTruncated
    ) {
        return;
    }

    const isRequest = ctx.direction === "REQUEST";
    const prefix = isRequest ? "REQUEST" : "RESPONSE";
    const dirLabel = isRequest ? "Request" : "Response";
    const methodUpper = ctx.method.toUpperCase();
    const compLabel = buildCompositionLabel(ctx.compositionContext);
    const propertyPath = formatPropertyPath(ctx.propertySegments);
    const hasPropertyPath = propertyPath.length > 0;
    const leafName = ctx.propertySegments.length > 0
        ? ctx.propertySegments[ctx.propertySegments.length - 1].name
        : null;

    const statusLabel = !isRequest && ctx.statusCode ? ` (${ctx.statusCode})` : "";

    const commonBase = {
        direction: ctx.direction,
        path: ctx.path,
        method: methodUpper,
        statusCode: isRequest ? null : ctx.statusCode,
        contentType: ctx.contentType,
        property: leafName,
        propertyPath,
        normalizedPropertyPath: propertyPath,
        propertySegments: cloneSegments(ctx.propertySegments),
        compositionContext: ctx.compositionContext || null
    };

    // 1. Type-set and nullability comparison (skip root-empty-vs-empty)
    if (
        oldNorm.types.length > 0 &&
        newNorm.types.length > 0 &&
        !areTypeSetsEqual(oldNorm.types, newNorm.types)
    ) {
        const oldType = formatTypeLabel(oldNorm.types);
        const newType = formatTypeLabel(newNorm.types);
        emitPropertyChange(changes, commonBase, {
            type: `${prefix}_PROPERTY_TYPE_CHANGED`,
            severity: "POTENTIALLY_BREAKING",
            oldType,
            newType,
            oldValue: buildSchemaValueSnapshot(oldNorm),
            newValue: buildSchemaValueSnapshot(newNorm),
            message: hasPropertyPath
                ? `${dirLabel} property '${propertyPath}' changed type from ${oldType} to ${newType}${compLabel}${statusLabel}`
                : `${dirLabel} schema changed type from ${oldType} to ${newType}${compLabel}${statusLabel}`
        });
    } else if (oldNorm.nullable !== newNorm.nullable && (oldNorm.types.length > 0 || newNorm.types.length > 0)) {
        const becameNullable = !oldNorm.nullable && newNorm.nullable;
        const severity = isRequest
            ? (becameNullable ? "NON_BREAKING" : "BREAKING")
            : (becameNullable ? "POTENTIALLY_BREAKING" : "NON_BREAKING");

        emitPropertyChange(changes, commonBase, {
            type: `${prefix}_PROPERTY_NULLABILITY_CHANGED`,
            severity,
            oldValue: buildSchemaValueSnapshot(oldNorm),
            newValue: buildSchemaValueSnapshot(newNorm),
            message: hasPropertyPath
                ? `${dirLabel} property '${propertyPath}' nullability changed from ${oldNorm.nullable} to ${newNorm.nullable}${compLabel}${statusLabel}`
                : `${dirLabel} schema nullability changed from ${oldNorm.nullable} to ${newNorm.nullable}${compLabel}${statusLabel}`
        });
    }

    // 2. Object properties (uses Object.hasOwn for prototype safety)
    const oldProps = oldNorm.properties || {};
    const newProps = newNorm.properties || {};
    const oldRequiredSet = new Set(Array.isArray(oldNorm.required) ? oldNorm.required : []);
    const newRequiredSet = new Set(Array.isArray(newNorm.required) ? newNorm.required : []);

    // Added properties
    for (const property of Object.keys(newProps)) {
        if (!Object.hasOwn(newProps, property) || Object.hasOwn(oldProps, property)) {
            continue;
        }
        const newProp = newProps[property];
        const isRequired = newRequiredSet.has(property);
        const childSegments = [
            ...ctx.propertySegments,
            { kind: "PROPERTY", name: property, placeholder: null }
        ];
        const childPath = formatPropertyPath(childSegments);

        const severity = isRequest
            ? (isRequired ? "BREAKING" : "NON_BREAKING")
            : "NON_BREAKING";

        const message = isRequest
            ? (isRequired
                ? `Required request property '${childPath}' was added${compLabel}`
                : `Optional request property '${childPath}' was added${compLabel}`)
            : `Response property '${childPath}' was added${compLabel}${statusLabel}`;

        emitPropertyChange(
            changes,
            {
                ...commonBase,
                property,
                propertyPath: childPath,
                normalizedPropertyPath: childPath,
                propertySegments: childSegments
            },
            {
                type: `${prefix}_PROPERTY_ADDED`,
                severity,
                oldValue: null,
                newValue: buildSchemaValueSnapshot(newProp, isRequired),
                message
            }
        );
    }

    // Removed properties
    for (const property of Object.keys(oldProps)) {
        if (!Object.hasOwn(oldProps, property) || Object.hasOwn(newProps, property)) {
            continue;
        }
        const oldProp = oldProps[property];
        const wasRequired = oldRequiredSet.has(property);
        const childSegments = [
            ...ctx.propertySegments,
            { kind: "PROPERTY", name: property, placeholder: null }
        ];
        const childPath = formatPropertyPath(childSegments);

        const severity = isRequest
            ? "NON_BREAKING"
            : (wasRequired ? "BREAKING" : "POTENTIALLY_BREAKING");

        emitPropertyChange(
            changes,
            {
                ...commonBase,
                property,
                propertyPath: childPath,
                normalizedPropertyPath: childPath,
                propertySegments: childSegments
            },
            {
                type: `${prefix}_PROPERTY_REMOVED`,
                severity,
                oldValue: buildSchemaValueSnapshot(oldProp, wasRequired),
                newValue: null,
                message: `${dirLabel} property '${childPath}' was removed${compLabel}${statusLabel}`
            }
        );
    }

    // Common properties
    for (const property of Object.keys(oldProps)) {
        if (!Object.hasOwn(oldProps, property) || !Object.hasOwn(newProps, property)) {
            continue;
        }

        const oldProp = oldProps[property];
        const newProp = newProps[property];
        const wasRequired = oldRequiredSet.has(property);
        const isRequired = newRequiredSet.has(property);
        const childSegments = [
            ...ctx.propertySegments,
            { kind: "PROPERTY", name: property, placeholder: null }
        ];
        const childPath = formatPropertyPath(childSegments);

        const childBase = {
            ...commonBase,
            property,
            propertyPath: childPath,
            normalizedPropertyPath: childPath,
            propertySegments: childSegments
        };

        if (!wasRequired && isRequired) {
            emitPropertyChange(changes, childBase, {
                type: `${prefix}_PROPERTY_REQUIRED`,
                severity: isRequest ? "BREAKING" : "NON_BREAKING",
                oldValue: buildSchemaValueSnapshot(oldProp, false),
                newValue: buildSchemaValueSnapshot(newProp, true),
                message: `${dirLabel} property '${childPath}' is now required${compLabel}${statusLabel}`
            });
        } else if (wasRequired && !isRequired) {
            emitPropertyChange(changes, childBase, {
                type: `${prefix}_PROPERTY_OPTIONAL`,
                severity: isRequest ? "NON_BREAKING" : "POTENTIALLY_BREAKING",
                oldValue: buildSchemaValueSnapshot(oldProp, true),
                newValue: buildSchemaValueSnapshot(newProp, false),
                message: `${dirLabel} property '${childPath}' is now optional${compLabel}${statusLabel}`
            });
        }

        diffNormalizedSchemas(
            oldProp,
            newProp,
            {
                ...ctx,
                propertySegments: childSegments
            },
            changes
        );
    }

    // 3. Array items traversal (uses consistent ARRAY_ELEMENT segment)
    if (oldNorm.items && newNorm.items) {
        diffNormalizedSchemas(
            oldNorm.items,
            newNorm.items,
            {
                ...ctx,
                propertySegments: [...ctx.propertySegments, { ...ARRAY_ELEMENT_SEGMENT }]
            },
            changes
        );
    }

    // 4. oneOf / anyOf branch comparison (never flattened)
    for (const kind of ["oneOf", "anyOf"]) {
        const oldBranches = Array.isArray(oldNorm[kind]) ? oldNorm[kind] : [];
        const newBranches = Array.isArray(newNorm[kind]) ? newNorm[kind] : [];

        if (oldBranches.length === 0 && newBranches.length === 0) {
            continue;
        }

        const { matched, removed, added } = matchCompositionBranches(oldBranches, newBranches);

        for (const pair of matched) {
            const branchCtx = {
                kind,
                branchIndex: pair.oldBranch.branchIndex,
                ref: pair.oldBranch.ref || pair.newBranch.ref || null
            };
            diffNormalizedSchemas(
                pair.oldBranch.schema,
                pair.newBranch.schema,
                {
                    ...ctx,
                    compositionContext: branchCtx
                },
                changes
            );
        }

        for (const oldBranch of removed) {
            const branchCtx = {
                kind,
                branchIndex: oldBranch.branchIndex,
                ref: oldBranch.ref || null
            };
            emitPropertyChange(
                changes,
                {
                    ...commonBase,
                    compositionContext: branchCtx
                },
                {
                    type: `${prefix}_COMPOSITION_CHANGED`,
                    severity: isRequest ? "BREAKING" : "POTENTIALLY_BREAKING",
                    oldValue: { kind, branchIndex: oldBranch.branchIndex, ref: oldBranch.ref || null },
                    newValue: null,
                    message: `${dirLabel} ${kind} branch ${oldBranch.branchIndex} was removed${statusLabel}`
                }
            );
        }

        for (const newBranch of added) {
            const branchCtx = {
                kind,
                branchIndex: newBranch.branchIndex,
                ref: newBranch.ref || null
            };
            emitPropertyChange(
                changes,
                {
                    ...commonBase,
                    compositionContext: branchCtx
                },
                {
                    type: `${prefix}_COMPOSITION_CHANGED`,
                    severity: isRequest ? "NON_BREAKING" : "POTENTIALLY_BREAKING",
                    oldValue: null,
                    newValue: { kind, branchIndex: newBranch.branchIndex, ref: newBranch.ref || null },
                    message: `${dirLabel} ${kind} branch ${newBranch.branchIndex} was added${statusLabel}`
                }
            );
        }
    }
};

const splitIdentifierTokens = (name) => {
    if (typeof name !== "string" || name.length === 0) {
        return [];
    }
    const spaced = name
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[_\-.]+/g, " ")
        .toLowerCase();
    return spaced.split(" ").filter((token) => token.length > 0);
};

const scoreRenameSimilarity = (oldName, newName) => {
    if (!oldName || !newName || oldName === newName) {
        return null;
    }

    const oldClean = oldName.toLowerCase().replace(/[_\-.]+/g, "");
    const newClean = newName.toLowerCase().replace(/[_\-.]+/g, "");

    if (oldClean.length === 0 || newClean.length === 0) {
        return null;
    }

    if (oldClean === newClean) {
        return {
            score: 1.0,
            confidence: "HIGH",
            reason: `Normalized name match ('${oldName}' and '${newName}')`
        };
    }

    const oldTokens = splitIdentifierTokens(oldName);
    const newTokens = splitIdentifierTokens(newName);
    const oldSet = new Set(oldTokens);
    const newSet = new Set(newTokens);

    let overlap = 0;
    for (const token of oldSet) {
        if (newSet.has(token)) {
            overlap += 1;
        }
    }

    const unionSize = new Set([...oldTokens, ...newTokens]).size;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;

    if (overlap > 0 && jaccard >= 0.5) {
        return {
            score: 0.75 + jaccard * 0.2,
            confidence: "MEDIUM",
            reason: `Shared identifier tokens between '${oldName}' and '${newName}'`
        };
    }

    const shorter = oldClean.length <= newClean.length ? oldClean : newClean;
    const longer = oldClean.length <= newClean.length ? newClean : oldClean;
    if (shorter.length >= 3 && longer.includes(shorter)) {
        return {
            score: 0.65,
            confidence: "MEDIUM",
            reason: `Normalized token containment ('${shorter}' in '${longer}')`
        };
    }

    return null;
};

const buildRenameScopeKey = (change) => {
    const parentPath = getParentPropertyPath(change.propertySegments);
    const compKey = change.compositionContext
        ? `${change.compositionContext.kind}:${change.compositionContext.branchIndex}:${change.compositionContext.ref || ""}`
        : "";
    return JSON.stringify([
        change.direction || "",
        change.path || "",
        change.method || "",
        change.statusCode || "",
        change.contentType || "",
        parentPath,
        compKey
    ]);
};

/**
 * Conservatively annotates `*_PROPERTY_REMOVED` changes with heuristic `renameCandidate`
 * metadata when a compatible `*_PROPERTY_ADDED` change exists in the exact same scope.
 * Never removes or replaces original addition/removal changes.
 */
const annotateRenameCandidates = (changes) => {
    const removedByScope = new Map();
    const addedByScope = new Map();

    for (const change of changes) {
        const isRemoved =
            change.type === "RESPONSE_PROPERTY_REMOVED" ||
            change.type === "REQUEST_PROPERTY_REMOVED";
        const isAdded =
            change.type === "RESPONSE_PROPERTY_ADDED" ||
            change.type === "REQUEST_PROPERTY_ADDED";

        if (!isRemoved && !isAdded) {
            continue;
        }
        if (!change.property) {
            continue;
        }

        const key = buildRenameScopeKey(change);
        const targetMap = isRemoved ? removedByScope : addedByScope;
        if (!targetMap.has(key)) {
            targetMap.set(key, []);
        }
        targetMap.get(key).push(change);
    }

    for (const [scopeKey, removedList] of removedByScope.entries()) {
        const addedList = addedByScope.get(scopeKey);
        if (!addedList || addedList.length === 0) {
            continue;
        }

        for (const removed of removedList) {
            const oldTypes = removed.oldValue?.types || [];
            const candidates = [];

            for (const added of addedList) {
                const newTypes = added.newValue?.types || [];
                if (!areTypesCompatible(oldTypes, newTypes)) {
                    continue;
                }

                const sim = scoreRenameSimilarity(removed.property, added.property);
                if (!sim) {
                    continue;
                }

                candidates.push({
                    added,
                    score: sim.score,
                    confidence: sim.confidence,
                    reason: sim.reason
                });
            }

            if (candidates.length === 0) {
                continue;
            }

            candidates.sort((a, b) => b.score - a.score);
            const best = candidates[0];
            const isTied = candidates.length > 1 && Math.abs(candidates[1].score - best.score) < 0.05;

            const reasons = [
                "Same endpoint, HTTP method, status code, content type, direction, and parent path",
                oldTypes.length > 0 && (best.added.newValue?.types || []).length > 0
                    ? `Compatible schema types (${formatTypeLabel(oldTypes)} / ${formatTypeLabel(best.added.newValue.types)})`
                    : "Schema types are compatible or unspecified",
                best.reason,
                "Heuristic rename candidate; verify semantic equivalence"
            ];

            if (isTied) {
                reasons.push("Multiple equally ranked added properties exist in this scope");
            }

            removed.renameCandidate = {
                property: best.added.property,
                propertyPath: best.added.propertyPath,
                isHeuristic: true,
                confidence: isTied ? "LOW" : best.confidence,
                reasons
            };
        }
    }
};

// Merge path-item-level and operation-level parameters (operation overrides path on in:name)
const collectMergedParameters = (pathItem, operation, resolver, warnings, ctx) => {
    const merged = new Map();

    const addFromList = (list) => {
        if (!Array.isArray(list)) {
            return;
        }
        for (const rawParam of list) {
            const param = resolveObjectWithRef(rawParam, resolver, warnings, {
                ...ctx,
                target: "parameter"
            });
            if (!param || typeof param.in !== "string" || typeof param.name !== "string") {
                continue;
            }
            const key = `${param.in}:${param.name}`;
            merged.set(key, param);
        }
    };

    addFromList(pathItem?.parameters);
    addFromList(operation?.parameters);

    return merged;
};

// Compare path, query, header, and cookie parameters
const compareParameters = (
    oldPathItem,
    newPathItem,
    oldOperation,
    newOperation,
    oldResolver,
    newResolver,
    endpointPath,
    method,
    changes,
    warnings,
    stats
) => {
    const methodUpper = method.toUpperCase();
    const oldMap = collectMergedParameters(oldPathItem, oldOperation, oldResolver, warnings, {
        side: "old",
        path: endpointPath,
        method: methodUpper
    });
    const newMap = collectMergedParameters(newPathItem, newOperation, newResolver, warnings, {
        side: "new",
        path: endpointPath,
        method: methodUpper
    });

    // Added / modified parameters
    for (const [key, parameter] of newMap) {
        if (!oldMap.has(key)) {
            changes.push(attachChangeId({
                type: "REQUEST_PARAMETER_ADDED",
                severity: parameter.required ? "BREAKING" : "NON_BREAKING",
                direction: "PARAMETER",
                path: endpointPath,
                method: methodUpper,
                parameter: parameter.name,
                location: parameter.in,
                oldValue: null,
                newValue: { required: Boolean(parameter.required), in: parameter.in },
                message: parameter.required
                    ? `Required ${parameter.in} parameter '${parameter.name}' was added`
                    : `Optional ${parameter.in} parameter '${parameter.name}' was added`
            }));
            continue;
        }

        const oldParameter = oldMap.get(key);

        if (!oldParameter.required && parameter.required) {
            changes.push(attachChangeId({
                type: "REQUEST_PARAMETER_REQUIRED",
                severity: "BREAKING",
                direction: "PARAMETER",
                path: endpointPath,
                method: methodUpper,
                parameter: parameter.name,
                location: parameter.in,
                oldValue: { required: false },
                newValue: { required: true },
                message: `Parameter '${parameter.name}' is now required`
            }));
        }

        const oldSchemaRes = isPlainObject(oldParameter.schema)
            ? oldResolver.normalize(oldParameter.schema)
            : null;
        const newSchemaRes = isPlainObject(parameter.schema)
            ? newResolver.normalize(parameter.schema)
            : null;

        if (oldSchemaRes) {
            stats.maxDepthReached = Math.max(stats.maxDepthReached, oldSchemaRes.metadata.maxDepthReached);
            emitSchemaWarnings(oldSchemaRes, warnings, {
                side: "old",
                path: endpointPath,
                method: methodUpper
            });
        }
        if (newSchemaRes) {
            stats.maxDepthReached = Math.max(stats.maxDepthReached, newSchemaRes.metadata.maxDepthReached);
            emitSchemaWarnings(newSchemaRes, warnings, {
                side: "new",
                path: endpointPath,
                method: methodUpper
            });
        }

        const oldTypes = oldSchemaRes?.schema?.types || [];
        const newTypes = newSchemaRes?.schema?.types || [];
        if (oldTypes.length > 0 && newTypes.length > 0 && !areTypeSetsEqual(oldTypes, newTypes)) {
            const oldType = formatTypeLabel(oldTypes);
            const newType = formatTypeLabel(newTypes);
            changes.push(attachChangeId({
                type: "REQUEST_PARAMETER_TYPE_CHANGED",
                severity: "POTENTIALLY_BREAKING",
                direction: "PARAMETER",
                path: endpointPath,
                method: methodUpper,
                parameter: parameter.name,
                location: parameter.in,
                oldType,
                newType,
                oldValue: buildSchemaValueSnapshot(oldSchemaRes.schema),
                newValue: buildSchemaValueSnapshot(newSchemaRes.schema),
                message: `Parameter '${parameter.name}' changed type from ${oldType} to ${newType}`
            }));
        }
    }

    // Removed parameters
    for (const [key, parameter] of oldMap) {
        if (!newMap.has(key)) {
            changes.push(attachChangeId({
                type: "REQUEST_PARAMETER_REMOVED",
                severity: parameter.required ? "POTENTIALLY_BREAKING" : "NON_BREAKING",
                direction: "PARAMETER",
                path: endpointPath,
                method: methodUpper,
                parameter: parameter.name,
                location: parameter.in,
                oldValue: { required: Boolean(parameter.required), in: parameter.in },
                newValue: null,
                message: `Request parameter '${parameter.name}' was removed`
            }));
        }
    }
};

// Compare request body schemas
const compareRequestBody = (
    oldOperation,
    newOperation,
    oldResolver,
    newResolver,
    endpointPath,
    method,
    changes,
    warnings,
    stats
) => {
    const methodUpper = method.toUpperCase();
    const oldReqBody = resolveObjectWithRef(oldOperation?.requestBody, oldResolver, warnings, {
        side: "old",
        path: endpointPath,
        method: methodUpper,
        target: "requestBody"
    });
    const newReqBody = resolveObjectWithRef(newOperation?.requestBody, newResolver, warnings, {
        side: "new",
        path: endpointPath,
        method: methodUpper,
        target: "requestBody"
    });

    const oldContent = isPlainObject(oldReqBody?.content) ? oldReqBody.content : {};
    const newContent = isPlainObject(newReqBody?.content) ? newReqBody.content : {};

    const contentTypes = new Set([
        ...Object.keys(oldContent),
        ...Object.keys(newContent)
    ]);

    for (const contentType of contentTypes) {
        const oldSchema = Object.hasOwn(oldContent, contentType)
            ? oldContent[contentType]?.schema
            : undefined;
        const newSchema = Object.hasOwn(newContent, contentType)
            ? newContent[contentType]?.schema
            : undefined;

        if (!oldSchema && newSchema) {
            changes.push(attachChangeId({
                type: "REQUEST_BODY_ADDED",
                severity: newReqBody?.required ? "BREAKING" : "NON_BREAKING",
                direction: "REQUEST",
                path: endpointPath,
                method: methodUpper,
                contentType,
                message: `Request body content ${contentType} was added`
            }));
            continue;
        }

        if (oldSchema && !newSchema) {
            changes.push(attachChangeId({
                type: "REQUEST_BODY_REMOVED",
                severity: "POTENTIALLY_BREAKING",
                direction: "REQUEST",
                path: endpointPath,
                method: methodUpper,
                contentType,
                message: `Request body content ${contentType} was removed`
            }));
            continue;
        }

        if (oldSchema && newSchema) {
            const oldNorm = oldResolver.normalize(oldSchema);
            const newNorm = newResolver.normalize(newSchema);
            stats.maxDepthReached = Math.max(
                stats.maxDepthReached,
                oldNorm.metadata.maxDepthReached,
                newNorm.metadata.maxDepthReached
            );
            emitSchemaWarnings(oldNorm, warnings, {
                side: "old",
                path: endpointPath,
                method: methodUpper,
                contentType
            });
            emitSchemaWarnings(newNorm, warnings, {
                side: "new",
                path: endpointPath,
                method: methodUpper,
                contentType
            });

            diffNormalizedSchemas(
                oldNorm.schema,
                newNorm.schema,
                {
                    path: endpointPath,
                    method: methodUpper,
                    direction: "REQUEST",
                    statusCode: null,
                    contentType,
                    propertySegments: [],
                    compositionContext: null
                },
                changes
            );
        }
    }

    if (!oldReqBody?.required && newReqBody?.required) {
        changes.push(attachChangeId({
            type: "REQUEST_BODY_REQUIRED",
            severity: "BREAKING",
            direction: "REQUEST",
            path: endpointPath,
            method: methodUpper,
            oldValue: { required: false },
            newValue: { required: true },
            message: "Request body is now required"
        }));
    }
};

// Compare request compatibility between two specifications
export const compareRequestCompatibility = (oldSpec, newSpec) => {
    const warnings = [];
    const stats = { maxDepthReached: 0 };
    const oldIndex = buildPathIndex(oldSpec, warnings, "old");
    const newIndex = buildPathIndex(newSpec, warnings, "new");
    const oldResolver = createSchemaResolver(oldSpec);
    const newResolver = createSchemaResolver(newSpec);

    const { matchedPairs } = matchEndpointEntries(oldIndex, newIndex);
    const changes = [];

    for (const { oldEntry, newEntry } of matchedPairs) {
        const endpointPath = newEntry.rawPath;
        for (const method of oldEntry.methods) {
            if (!newEntry.methods.includes(method)) {
                continue;
            }

            const oldOperation = oldEntry.pathItem[method];
            const newOperation = newEntry.pathItem[method];

            compareParameters(
                oldEntry.pathItem,
                newEntry.pathItem,
                oldOperation,
                newOperation,
                oldResolver,
                newResolver,
                endpointPath,
                method,
                changes,
                warnings,
                stats
            );

            compareRequestBody(
                oldOperation,
                newOperation,
                oldResolver,
                newResolver,
                endpointPath,
                method,
                changes,
                warnings,
                stats
            );
        }
    }

    annotateRenameCandidates(changes);

    return {
        totalChanges: changes.length,
        changes,
        warnings,
        metadata: {
            maxDepthReached: stats.maxDepthReached,
            schemaWarningCount: warnings.length
        }
    };
};

// Compare responses for an API operation
const compareResponses = (
    oldOperation,
    newOperation,
    oldResolver,
    newResolver,
    endpointPath,
    method,
    changes,
    warnings,
    stats
) => {
    const methodUpper = method.toUpperCase();
    const oldResponses = isPlainObject(oldOperation?.responses) ? oldOperation.responses : {};
    const newResponses = isPlainObject(newOperation?.responses) ? newOperation.responses : {};

    // Removed status codes
    for (const statusCode of Object.keys(oldResponses)) {
        if (!Object.hasOwn(oldResponses, statusCode)) {
            continue;
        }
        if (!Object.hasOwn(newResponses, statusCode)) {
            changes.push(attachChangeId({
                type: "RESPONSE_STATUS_REMOVED",
                severity: "BREAKING",
                direction: "RESPONSE",
                path: endpointPath,
                method: methodUpper,
                statusCode,
                message: `Response status ${statusCode} was removed`
            }));
        }
    }

    // Added / common status codes
    for (const statusCode of Object.keys(newResponses)) {
        if (!Object.hasOwn(newResponses, statusCode)) {
            continue;
        }
        if (!Object.hasOwn(oldResponses, statusCode)) {
            changes.push(attachChangeId({
                type: "RESPONSE_STATUS_ADDED",
                severity: "NON_BREAKING",
                direction: "RESPONSE",
                path: endpointPath,
                method: methodUpper,
                statusCode,
                message: `Response status ${statusCode} was added`
            }));
            continue;
        }

        const oldResponse = resolveObjectWithRef(oldResponses[statusCode], oldResolver, warnings, {
            side: "old",
            path: endpointPath,
            method: methodUpper,
            target: `response ${statusCode}`
        });
        const newResponse = resolveObjectWithRef(newResponses[statusCode], newResolver, warnings, {
            side: "new",
            path: endpointPath,
            method: methodUpper,
            target: `response ${statusCode}`
        });

        const oldContent = isPlainObject(oldResponse?.content) ? oldResponse.content : {};
        const newContent = isPlainObject(newResponse?.content) ? newResponse.content : {};

        const contentTypes = new Set([
            ...Object.keys(oldContent),
            ...Object.keys(newContent)
        ]);

        for (const contentType of contentTypes) {
            const oldSchema = Object.hasOwn(oldContent, contentType)
                ? oldContent[contentType]?.schema
                : undefined;
            const newSchema = Object.hasOwn(newContent, contentType)
                ? newContent[contentType]?.schema
                : undefined;

            if (!oldSchema && newSchema) {
                changes.push(attachChangeId({
                    type: "RESPONSE_CONTENT_ADDED",
                    severity: "NON_BREAKING",
                    direction: "RESPONSE",
                    path: endpointPath,
                    method: methodUpper,
                    statusCode,
                    contentType,
                    message: `Response content type ${contentType} was added`
                }));
                continue;
            }

            if (oldSchema && !newSchema) {
                changes.push(attachChangeId({
                    type: "RESPONSE_CONTENT_REMOVED",
                    severity: "POTENTIALLY_BREAKING",
                    direction: "RESPONSE",
                    path: endpointPath,
                    method: methodUpper,
                    statusCode,
                    contentType,
                    message: `Response content type ${contentType} was removed`
                }));
                continue;
            }

            if (oldSchema && newSchema) {
                const oldNorm = oldResolver.normalize(oldSchema);
                const newNorm = newResolver.normalize(newSchema);
                stats.maxDepthReached = Math.max(
                    stats.maxDepthReached,
                    oldNorm.metadata.maxDepthReached,
                    newNorm.metadata.maxDepthReached
                );
                emitSchemaWarnings(oldNorm, warnings, {
                    side: "old",
                    path: endpointPath,
                    method: methodUpper,
                    statusCode,
                    contentType
                });
                emitSchemaWarnings(newNorm, warnings, {
                    side: "new",
                    path: endpointPath,
                    method: methodUpper,
                    statusCode,
                    contentType
                });

                diffNormalizedSchemas(
                    oldNorm.schema,
                    newNorm.schema,
                    {
                        path: endpointPath,
                        method: methodUpper,
                        direction: "RESPONSE",
                        statusCode,
                        contentType,
                        propertySegments: [],
                        compositionContext: null
                    },
                    changes
                );
            }
        }
    }
};

// Compare response compatibility between two specifications
export const compareResponseCompatibility = (oldSpec, newSpec) => {
    const warnings = [];
    const stats = { maxDepthReached: 0 };
    const oldIndex = buildPathIndex(oldSpec, warnings, "old");
    const newIndex = buildPathIndex(newSpec, warnings, "new");
    const oldResolver = createSchemaResolver(oldSpec);
    const newResolver = createSchemaResolver(newSpec);

    const { matchedPairs } = matchEndpointEntries(oldIndex, newIndex);
    const changes = [];

    for (const { oldEntry, newEntry } of matchedPairs) {
        const endpointPath = newEntry.rawPath;
        for (const method of oldEntry.methods) {
            if (!newEntry.methods.includes(method)) {
                continue;
            }

            const oldOperation = oldEntry.pathItem[method];
            const newOperation = newEntry.pathItem[method];

            compareResponses(
                oldOperation,
                newOperation,
                oldResolver,
                newResolver,
                endpointPath,
                method,
                changes,
                warnings,
                stats
            );
        }
    }

    annotateRenameCandidates(changes);

    return {
        totalChanges: changes.length,
        changes,
        warnings,
        metadata: {
            maxDepthReached: stats.maxDepthReached,
            schemaWarningCount: warnings.length
        }
    };
};

// Compare two complete OpenAPI specifications
export const compareSpecifications = (oldSpec, newSpec) => {
    const endpointResult = compareEndpoints(oldSpec, newSpec);
    const requestResult = compareRequestCompatibility(oldSpec, newSpec);
    const responseResult = compareResponseCompatibility(oldSpec, newSpec);

    const changes = [
        ...endpointResult.changes,
        ...requestResult.changes,
        ...responseResult.changes
    ];

    const warningDedup = new Set();
    const warnings = [];
    for (const w of [
        ...endpointResult.warnings,
        ...requestResult.warnings,
        ...responseResult.warnings
    ]) {
        const key = JSON.stringify(w);
        if (!warningDedup.has(key)) {
            warningDedup.add(key);
            warnings.push(w);
        }
    }

    const summary = {
        breaking: changes.filter((change) => change.severity === "BREAKING").length,
        nonBreaking: changes.filter((change) => change.severity === "NON_BREAKING").length,
        potentiallyBreaking: changes.filter((change) => change.severity === "POTENTIALLY_BREAKING").length
    };

    let compatibility = "BACKWARD_COMPATIBLE";
    if (summary.breaking > 0) {
        compatibility = "BREAKING";
    } else if (summary.potentiallyBreaking > 0) {
        compatibility = "POTENTIALLY_BREAKING";
    }

    return {
        totalChanges: changes.length,
        compatibility,
        summary,
        changes,
        warnings,
        metadata: {
            oldPathCount: endpointResult.metadata.oldPathCount,
            newPathCount: endpointResult.metadata.newPathCount,
            ambiguousPathCount: endpointResult.metadata.ambiguousPathCount,
            schemaWarningCount: warnings.length,
            maxDepthReached: Math.max(
                requestResult.metadata.maxDepthReached,
                responseResult.metadata.maxDepthReached
            ),
            maxPathsPerIndex: CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX
        }
    };
};
