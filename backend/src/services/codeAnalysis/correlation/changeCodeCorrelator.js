import crypto from "node:crypto";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { resolvePositiveLimit } from "../apiCalls/astExpressionUtils.js";
import {
    CodeAnalysisError,
    sanitizeRelativeFilePathForError
} from "../astParserError.js";
import { normalizeRelativeSourcePath } from "../sourceFileClassifier.js";
import {
    buildEndpointMatchIndex,
    extractServerBasePaths,
    matchEndpoint
} from "./endpointMatcher.js";
import { matchPropertyPath } from "./propertyPathMatcher.js";

const CONFIDENCE_RANK = Object.freeze({
    LOW: 1,
    MEDIUM: 2,
    HIGH: 3
});

const SEVERITY_RANK = Object.freeze({
    BREAKING: 3,
    POTENTIALLY_BREAKING: 2,
    NON_BREAKING: 1
});

const isPlainObject = (value) => {
    return value !== null && typeof value === "object" && !Array.isArray(value);
};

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

const uniqueStrings = (items) => {
    const seen = new Set();
    const result = [];
    for (const item of items) {
        if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
            seen.add(item);
            result.push(item);
        }
    }
    return result;
};

const isValidLocation = (loc) => {
    return Boolean(
        isPlainObject(loc) &&
        typeof loc.filePath === "string" &&
        loc.filePath.length > 0 &&
        Number.isInteger(loc.startLine) &&
        loc.startLine >= 1 &&
        Number.isInteger(loc.startColumn) &&
        loc.startColumn >= 1 &&
        Number.isInteger(loc.endLine) &&
        loc.endLine >= 1 &&
        Number.isInteger(loc.endColumn) &&
        loc.endColumn >= 1
    );
};

const cloneLocation = (loc) => {
    if (!isValidLocation(loc)) {
        return null;
    }
    return {
        filePath: loc.filePath,
        startLine: loc.startLine,
        startColumn: loc.startColumn,
        endLine: loc.endLine,
        endColumn: loc.endColumn
    };
};

const cloneSourceRange = (range) => {
    if (
        !isPlainObject(range) ||
        !Number.isInteger(range.start) ||
        !Number.isInteger(range.end)
    ) {
        return null;
    }
    return {
        start: range.start,
        end: range.end
    };
};

/**
 * Builds a globally unique, cross-file join key for an extracted API call location.
 * Format: `filePath:startLine:startColumn:endLine:endColumn`.
 */
export const buildApiCallLocationKey = (location) => {
    if (!isValidLocation(location)) {
        return null;
    }
    return `${location.filePath}:${location.startLine}:${location.startColumn}:${location.endLine}:${location.endColumn}`;
};

const buildCorrelationId = (dedupKey) => {
    const digest = crypto.createHash("sha256").update(dedupKey).digest("hex").slice(0, 16);
    return `corr_${digest}`;
};

const buildFallbackChangeId = (change) => {
    const fingerprint = JSON.stringify([
        change.type || "",
        change.direction || "",
        change.path || "",
        change.method || "",
        change.statusCode || "",
        change.contentType || "",
        change.normalizedPropertyPath || change.propertyPath || change.property || ""
    ]);
    const digest = crypto.createHash("sha256").update(fingerprint).digest("hex").slice(0, 16);
    return `chg_${digest}`;
};

const hasPropertyPathInfo = (change) => {
    return Boolean(
        (Array.isArray(change.propertySegments) && change.propertySegments.length > 0) ||
        (typeof change.normalizedPropertyPath === "string" && change.normalizedPropertyPath.length > 0) ||
        (typeof change.propertyPath === "string" && change.propertyPath.length > 0) ||
        (typeof change.property === "string" && change.property.length > 0)
    );
};

const classifyImpact = ({
    severity,
    matchScope,
    impactUsage,
    isReadImpact,
    confidence,
    isAmbiguous
}) => {
    if (severity === "NON_BREAKING") {
        return "NON_BREAKING_INFO";
    }

    // Endpoint-only findings are never classified as confirmed property impacts
    if (matchScope === "ENDPOINT_ONLY") {
        return "ENDPOINT_CALLSITE_IMPACT";
    }

    // Write-only accesses must not be classified as response read impacts
    if (impactUsage === "WRITE_ONLY" || !isReadImpact) {
        return "WRITE_ONLY_REFERENCE";
    }

    if (isAmbiguous || confidence === "LOW") {
        return "AMBIGUOUS_CANDIDATE";
    }

    if (severity === "BREAKING" && confidence === "HIGH") {
        return "CONFIRMED_BREAKING_READ";
    }

    if (severity === "BREAKING" && confidence === "MEDIUM") {
        return "LIKELY_BREAKING_READ";
    }

    if (severity === "POTENTIALLY_BREAKING") {
        return "POTENTIALLY_BREAKING_READ";
    }

    return "AMBIGUOUS_CANDIDATE";
};

const resolveLimits = (options = {}) => ({
    maxCorrelations: resolvePositiveLimit(
        options.maxCorrelations,
        CODE_ANALYSIS_LIMITS.MAX_CORRELATIONS_PER_RUN,
        CODE_ANALYSIS_LIMITS.MAX_CORRELATIONS_PER_RUN,
        "maxCorrelations"
    ),
    maxFiles: resolvePositiveLimit(
        options.maxFiles,
        CODE_ANALYSIS_LIMITS.MAX_FILES_PER_ANALYSIS,
        CODE_ANALYSIS_LIMITS.MAX_FILES_PER_ANALYSIS,
        "maxFiles"
    ),
    maxPaths: resolvePositiveLimit(
        options.maxPaths,
        CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX,
        CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX,
        "maxPaths"
    ),
    maxPropertyPathDepth: resolvePositiveLimit(
        options.maxPropertyPathDepth,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH,
        "maxPropertyPathDepth"
    ),
    maxUrlExpressionLength: resolvePositiveLimit(
        options.maxUrlExpressionLength,
        CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH,
        CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH,
        "maxUrlExpressionLength"
    )
});

const extractNormalizedBasePaths = (oldSpec, newSpec, optionBasePaths) => {
    const specs = [];
    if (isPlainObject(oldSpec)) {
        specs.push(oldSpec);
    }
    if (isPlainObject(newSpec)) {
        specs.push(newSpec);
    }

    const fromSpecs = extractServerBasePaths(specs);
    const fromOptions = Array.isArray(optionBasePaths)
        ? extractServerBasePaths([{ servers: optionBasePaths.filter((u) => typeof u === "string").map((url) => ({ url })) }])
        : [];

    const unique = new Set([...fromSpecs, ...fromOptions]);
    const list = Array.from(unique);
    list.sort((a, b) => b.length - a.length);
    return list;
};

const buildCompleteOpenApiPaths = (oldSpec, newSpec, indexPaths, optionAllPaths, maxPaths, warnings) => {
    const pathSet = new Set();
    let hasSpecInventory = false;
    let truncated = false;

    const addPath = (rawPath) => {
        if (typeof rawPath !== "string" || rawPath.length === 0) {
            return;
        }
        if (pathSet.has(rawPath)) {
            return;
        }
        if (pathSet.size >= maxPaths) {
            truncated = true;
            return;
        }
        pathSet.add(rawPath);
    };

    for (const spec of [oldSpec, newSpec]) {
        if (isPlainObject(spec) && isPlainObject(spec.paths)) {
            hasSpecInventory = true;
            for (const key of Object.keys(spec.paths)) {
                if (Object.hasOwn(spec.paths, key)) {
                    addPath(key);
                }
            }
        }
    }

    if (!hasSpecInventory && Array.isArray(optionAllPaths) && optionAllPaths.length > 0) {
        hasSpecInventory = true;
        for (const p of optionAllPaths) {
            addPath(p);
        }
    }

    if (!hasSpecInventory) {
        warnings.push({
            code: "INCOMPLETE_OPENAPI_PATH_INVENTORY",
            message: "Complete OpenAPI specification paths were not supplied; static-versus-parameterized route precedence is limited to changed endpoints only"
        });
    }

    if (truncated) {
        warnings.push({
            code: "MAX_PATHS_INDEX_EXCEEDED",
            message: `Complete OpenAPI path inventory exceeded MAX_PATHS_PER_MATCH_INDEX (${maxPaths})`
        });
    }

    for (const p of indexPaths) {
        addPath(p);
    }

    return {
        allOpenApiPaths: Array.from(pathSet),
        hasCompletePathInventory: hasSpecInventory && !truncated,
        pathInventoryTruncated: truncated
    };
};

const normalizeFileAnalysisEntry = (entry, index, warnings) => {
    if (!isPlainObject(entry)) {
        warnings.push({
            code: "MALFORMED_FILE_ANALYSIS",
            index,
            message: `Skipped non-object fileAnalyses entry at index ${index}`
        });
        return null;
    }

    const rawFilePath =
        entry.filePath ??
        entry.apiCallsResult?.filePath ??
        entry.propertyRefsResult?.filePath;

    let filePath;
    try {
        filePath = normalizeRelativeSourcePath(rawFilePath);
    } catch {
        warnings.push({
            code: "INVALID_SOURCE_PATH",
            index,
            filePath: sanitizeRelativeFilePathForError(typeof rawFilePath === "string" ? rawFilePath : null),
            message: `Skipped fileAnalyses entry at index ${index} due to invalid or non-relative file path`
        });
        return null;
    }

    const rawCalls = Array.isArray(entry.calls)
        ? entry.calls
        : Array.isArray(entry.apiCallsResult?.calls)
            ? entry.apiCallsResult.calls
            : [];

    const rawRefs = Array.isArray(entry.references)
        ? entry.references
        : Array.isArray(entry.propertyRefsResult?.references)
            ? entry.propertyRefsResult.references
            : [];

    return {
        filePath,
        rawCalls,
        rawRefs
    };
};

const summarizeApiCall = (apiCall) => ({
    clientType: apiCall.clientType ?? null,
    httpMethod: apiCall.httpMethod ? String(apiCall.httpMethod).toUpperCase() : "UNKNOWN",
    urlKind: apiCall.urlKind ?? null,
    rawUrl: apiCall.resolvedUrl ?? apiCall.staticUrl ?? apiCall.urlTemplate ?? apiCall.urlExpression ?? null,
    staticUrl: apiCall.staticUrl ?? null,
    urlTemplate: apiCall.urlTemplate ?? null,
    resolvedUrl: apiCall.resolvedUrl ?? null,
    baseUrl: apiCall.baseUrl ?? null,
    hasRequestBody: apiCall.hasRequestBody ?? null,
    callConfidence: apiCall.confidence ?? null
});

const summarizePropertyRef = (ref) => ({
    rootName: ref.rootName ?? null,
    rootProvenance: ref.rootProvenance ?? null,
    accessKind: ref.accessKind ?? null,
    usage: ref.usage ?? "READ",
    propertyPath: ref.propertyPath ?? null,
    normalizedPath: ref.normalizedPath ?? null,
    leafProperty: ref.leafProperty ?? null,
    localAlias: ref.localAlias ?? null,
    hasOptionalChaining: Boolean(ref.hasOptionalChaining),
    hasDefaultValue: Boolean(ref.hasDefaultValue),
    isDynamicKey: Boolean(ref.isDynamicKey),
    isArrayElement: Boolean(ref.isArrayElement),
    refConfidence: ref.confidence ?? null
});

const cloneRenameCandidate = (renameCandidate) => {
    if (!isPlainObject(renameCandidate)) {
        return null;
    }
    return {
        property: renameCandidate.property ?? null,
        propertyPath: renameCandidate.propertyPath ?? null,
        isHeuristic: true,
        confidence: renameCandidate.confidence ?? "LOW",
        reasons: Array.isArray(renameCandidate.reasons) ? [...renameCandidate.reasons] : []
    };
};

const compareStrings = (a, b) => {
    const strA = String(a || "");
    const strB = String(b || "");
    if (strA < strB) {
        return -1;
    }
    if (strA > strB) {
        return 1;
    }
    return 0;
};

const sortByLocationAndId = (a, b) => {
    const rankDiff = (CONFIDENCE_RANK[b.confidence] || 0) - (CONFIDENCE_RANK[a.confidence] || 0);
    if (rankDiff !== 0) {
        return rankDiff;
    }
    const sevDiff = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
    if (sevDiff !== 0) {
        return sevDiff;
    }
    const fileCmp = compareStrings(a.filePath, b.filePath);
    if (fileCmp !== 0) {
        return fileCmp;
    }
    const lineA = a.refLocation?.startLine ?? a.callLocation?.startLine ?? 0;
    const lineB = b.refLocation?.startLine ?? b.callLocation?.startLine ?? 0;
    if (lineA !== lineB) {
        return lineA - lineB;
    }
    const colA = a.refLocation?.startColumn ?? a.callLocation?.startColumn ?? 0;
    const colB = b.refLocation?.startColumn ?? b.callLocation?.startColumn ?? 0;
    if (colA !== colB) {
        return colA - colB;
    }
    return compareStrings(a.correlationId, b.correlationId);
};

const checkAbort = (signal) => {
    if (signal?.aborted) {
        throw new CodeAnalysisError(
            "ANALYSIS_ABORTED",
            "Change-to-code correlation was aborted",
            { statusCode: 408 }
        );
    }
};

/**
 * Orchestrates correlation between enriched OpenAPI comparison changes and multi-file
 * JS/TS API-call + response-property-reference extraction outputs.
 *
 * Strictly JSON-safe, deterministic, non-mutating, and free of timestamps, raw AST nodes,
 * and absolute filesystem paths.
 */
export const correlateChangesWithCode = ({
    changes,
    comparison,
    fileAnalyses,
    oldSpec = null,
    newSpec = null,
    options = {}
} = {}) => {
    const rawChanges = Array.isArray(changes)
        ? changes
        : isPlainObject(comparison) && Array.isArray(comparison.changes)
            ? comparison.changes
            : null;

    if (!rawChanges) {
        throw new CodeAnalysisError(
            "INVALID_CORRELATION_INPUT",
            "Correlation requires either a changes array or a comparison object containing a changes array"
        );
    }

    if (!Array.isArray(fileAnalyses)) {
        throw new CodeAnalysisError(
            "INVALID_CORRELATION_INPUT",
            "Correlation requires fileAnalyses to be an array"
        );
    }

    if (!isPlainObject(options)) {
        throw new CodeAnalysisError(
            "INVALID_CORRELATION_INPUT",
            "Correlation options must be an object when provided"
        );
    }

    const limits = resolveLimits(options);
    const signal = options.signal;
    const includeNonBreaking = Boolean(options.includeNonBreaking);
    const includeNon2xxStatuses = Boolean(options.includeNon2xxStatuses);
    const allowUndeclaredApiPrefix = options.allowUndeclaredApiPrefix !== false;
    const allowContentTypeMismatch = Boolean(options.allowContentTypeMismatch);

    checkAbort(signal);

    const warnings = [];
    const outOfScopeChanges = [];
    const eligibleChanges = [];

    let skippedNonBreakingCount = 0;
    let skippedOutOfScopeCount = 0;
    let skippedMalformedChangeCount = 0;

    // 1. Validate & partition changes
    for (let i = 0; i < rawChanges.length; i += 1) {
        const change = rawChanges[i];
        if (!isPlainObject(change) || typeof change.path !== "string" || change.path.length === 0) {
            skippedMalformedChangeCount += 1;
            warnings.push({
                code: "MALFORMED_CHANGE_RECORD",
                index: i,
                message: `Skipped malformed change record at index ${i}`
            });
            continue;
        }

        const changeId =
            typeof change.changeId === "string" && change.changeId.length > 0
                ? change.changeId
                : buildFallbackChangeId(change);

        if (change.severity === "NON_BREAKING" && !includeNonBreaking) {
            skippedNonBreakingCount += 1;
            continue;
        }

        // Request-body & parameter matching are explicitly out of scope for Batch 3.4.4
        if (change.direction === "REQUEST" || change.direction === "PARAMETER") {
            skippedOutOfScopeCount += 1;
            outOfScopeChanges.push({
                changeId,
                type: change.type ?? null,
                severity: change.severity ?? null,
                direction: change.direction,
                path: change.path,
                method: change.method ?? null,
                reason: `${change.direction} matching is out of scope for response-only correlation`
            });
            continue;
        }

        eligibleChanges.push({
            change,
            changeId,
            hasPropertyPath: hasPropertyPathInfo(change)
        });
    }

    // 2. Build endpoint match index & complete OpenAPI path inventory
    const endpointIndex = buildEndpointMatchIndex(
        eligibleChanges.map((item) => item.change),
        { maxPaths: limits.maxPaths }
    );

    const declaredBasePaths = extractNormalizedBasePaths(oldSpec, newSpec, options.basePaths);
    const pathInventory = buildCompleteOpenApiPaths(
        oldSpec,
        newSpec,
        endpointIndex.allOpenApiPaths,
        options.allOpenApiPaths,
        limits.maxPaths,
        warnings
    );

    if (endpointIndex.truncated) {
        warnings.push({
            code: "MAX_PATHS_INDEX_EXCEEDED",
            message: `Endpoint match index truncated at MAX_PATHS_PER_MATCH_INDEX (${limits.maxPaths})`
        });
    }

    // 3. Normalize multi-file extraction results & build globally unique call-join indexes
    const fileLimitCount = Math.min(fileAnalyses.length, limits.maxFiles);
    const filesTruncated = fileAnalyses.length > limits.maxFiles;
    if (filesTruncated) {
        warnings.push({
            code: "MAX_FILES_EXCEEDED",
            message: `Truncated fileAnalyses at MAX_FILES_PER_ANALYSIS (${limits.maxFiles})`
        });
    }

    const callsByKey = new Map();
    const refsByCallKey = new Map();
    const processedFileSet = new Set();
    const explicitRootByKey = new Map();
    const unresolvedByKey = new Map();
    const normalizedFiles = [];

    let skippedNoCallRefCount = 0;

    // Pass 1: normalize entries and collect ALL valid API calls across all files
    for (let i = 0; i < fileLimitCount; i += 1) {
        checkAbort(signal);

        const normalized = normalizeFileAnalysisEntry(fileAnalyses[i], i, warnings);
        if (!normalized) {
            continue;
        }

        const { filePath, rawCalls } = normalized;
        processedFileSet.add(filePath);
        normalizedFiles.push(normalized);

        for (let cIdx = 0; cIdx < rawCalls.length; cIdx += 1) {
            const call = rawCalls[cIdx];
            if (!isPlainObject(call) || !isValidLocation(call.location)) {
                warnings.push({
                    code: "MALFORMED_API_CALL",
                    filePath,
                    index: cIdx,
                    message: `Skipped malformed API call at index ${cIdx} in '${filePath}'`
                });
                continue;
            }

            // Ensure location filePath matches normalized filePath for globally unique keying
            const callKey = buildApiCallLocationKey({ ...call.location, filePath });
            if (!callKey) {
                continue;
            }

            if (!callsByKey.has(callKey)) {
                callsByKey.set(callKey, {
                    filePath,
                    callKey,
                    call
                });
            }
        }
    }

    // Pass 2: resolve ALL property references strictly against the completed call index
    for (let i = 0; i < normalizedFiles.length; i += 1) {
        checkAbort(signal);

        const { filePath, rawRefs } = normalizedFiles[i];

        for (let rIdx = 0; rIdx < rawRefs.length; rIdx += 1) {
            const ref = rawRefs[rIdx];
            if (!isPlainObject(ref) || !isValidLocation(ref.location)) {
                warnings.push({
                    code: "MALFORMED_PROPERTY_REF",
                    filePath,
                    index: rIdx,
                    message: `Skipped malformed property reference at index ${rIdx} in '${filePath}'`
                });
                continue;
            }

            const refLoc = { ...ref.location, filePath };
            const refLocKey = buildApiCallLocationKey(refLoc);

            // Explicit-root references have no apiCallRef and stay isolated from confirmed matches
            if (!ref.apiCallRef) {
                if (ref.rootProvenance === "EXPLICIT_ROOT") {
                    if (refLocKey && !explicitRootByKey.has(refLocKey)) {
                        explicitRootByKey.set(refLocKey, {
                            filePath,
                            refLocation: cloneLocation(refLoc),
                            sourceRange: cloneSourceRange(ref.sourceRange),
                            callJoinStatus: "EXPLICIT_ROOT_NO_CALL",
                            endpointMatched: false,
                            confidence: "LOW",
                            isAmbiguous: true,
                            ambiguityReasons: [
                                "Explicit-root property reference has no verified originating API call"
                            ],
                            propertyRef: summarizePropertyRef(ref)
                        });
                    }
                } else {
                    skippedNoCallRefCount += 1;
                }
                continue;
            }

            // Never allow cross-file joins: force lookup key under this reference's normalized filePath
            // and reject mismatched apiCallRef.location.filePath when explicitly populated.
            const refCallRawLoc = isValidLocation(ref.apiCallRef.location)
                ? ref.apiCallRef.location
                : null;
            const crossFileMismatch = Boolean(
                refCallRawLoc && refCallRawLoc.filePath !== filePath
            );
            const refCallLoc = refCallRawLoc && !crossFileMismatch
                ? { ...refCallRawLoc, filePath }
                : null;
            const callKey = buildApiCallLocationKey(refCallLoc);
            const matchedCallEntry = callKey ? callsByKey.get(callKey) : null;

            if (!matchedCallEntry || matchedCallEntry.filePath !== filePath) {
                const unresolvedKey = `${refLocKey || rIdx}:${callKey || "NONE"}`;
                if (!unresolvedByKey.has(unresolvedKey)) {
                    unresolvedByKey.set(unresolvedKey, {
                        filePath,
                        refLocation: cloneLocation(refLoc),
                        sourceRange: cloneSourceRange(ref.sourceRange),
                        expectedCallLocation: refCallRawLoc
                            ? cloneLocation({
                                  ...refCallRawLoc,
                                  filePath: sanitizeRelativeFilePathForError(refCallRawLoc.filePath)
                              })
                            : null,
                        callJoinStatus: "UNRESOLVED_API_CALL_REF",
                        reason: crossFileMismatch
                            ? "Property reference apiCallRef belongs to a different file; cross-file joins are disallowed"
                            : "Property reference apiCallRef location did not match any extracted API call in this file",
                        propertyRef: summarizePropertyRef(ref)
                    });
                }
                continue;
            }

            if (!refsByCallKey.has(callKey)) {
                refsByCallKey.set(callKey, []);
            }
            refsByCallKey.get(callKey).push({
                ref,
                refLocation: refLoc,
                refLocKey
            });
        }
    }

    // 4. Correlate eligible changes against full API calls and their strictly joined property refs
    const correlationByDedupKey = new Map();
    const matchedChangeIds = new Set();
    let correlationsTruncated = false;

    const recordCorrelation = (dedupKey, finding) => {
        if (correlationByDedupKey.has(dedupKey)) {
            const existing = correlationByDedupKey.get(dedupKey);
            existing.confidenceReasons = uniqueStrings([
                ...existing.confidenceReasons,
                ...finding.confidenceReasons
            ]);
            existing.ambiguityReasons = uniqueStrings([
                ...existing.ambiguityReasons,
                ...finding.ambiguityReasons
            ]);
            existing.isAmbiguous = Boolean(existing.isAmbiguous || finding.isAmbiguous);
            existing.confidence = minConfidence(existing.confidence, finding.confidence);
            existing.impactClassification = classifyImpact({
                severity: existing.severity,
                matchScope: existing.matchScope,
                impactUsage: existing.impactUsage,
                isReadImpact: existing.isReadImpact,
                confidence: existing.confidence,
                isAmbiguous: existing.isAmbiguous
            });
            return true;
        }

        if (correlationByDedupKey.size >= limits.maxCorrelations) {
            correlationsTruncated = true;
            return false;
        }

        correlationByDedupKey.set(dedupKey, finding);
        return true;
    };

    const endpointMatchOptions = {
        basePaths: declaredBasePaths,
        allowUndeclaredApiPrefix,
        allOpenApiPaths: pathInventory.allOpenApiPaths,
        maxUrlExpressionLength: limits.maxUrlExpressionLength
    };

    const propertyMatchOptions = {
        maxPropertyPathDepth: limits.maxPropertyPathDepth,
        includeNon2xxStatuses,
        allowContentTypeMismatch
    };

    // Sort iteration inputs deterministically so correlation cap truncation is independent of input order
    const sortedChanges = [...eligibleChanges].sort((a, b) => compareStrings(a.changeId, b.changeId));
    const callEntries = Array.from(callsByKey.values()).sort((a, b) => compareStrings(a.callKey, b.callKey));

    for (let cIdx = 0; cIdx < sortedChanges.length; cIdx += 1) {
        checkAbort(signal);
        if (correlationsTruncated) {
            break;
        }

        const { change, changeId, hasPropertyPath } = sortedChanges[cIdx];
        const canMatchProperties = change.direction === "RESPONSE" && hasPropertyPath;
        const renameCandidate = cloneRenameCandidate(change.renameCandidate);

        for (let k = 0; k < callEntries.length; k += 1) {
            if (correlationsTruncated) {
                break;
            }

            const { filePath, callKey, call } = callEntries[k];
            const endpointMatch = matchEndpoint(change, call, endpointMatchOptions);
            if (!endpointMatch.matched) {
                continue;
            }

            const callLocation = cloneLocation({ ...call.location, filePath });
            const matchedApiCall = summarizeApiCall(call);

            if (canMatchProperties) {
                const joinedRefs = [...(refsByCallKey.get(callKey) || [])]
                    .sort((a, b) => compareStrings(a.refLocKey, b.refLocKey));
                let matchedAnyProp = false;

                for (let rIdx = 0; rIdx < joinedRefs.length; rIdx += 1) {
                    const { ref, refLocation, refLocKey } = joinedRefs[rIdx];
                    const propertyMatch = matchPropertyPath(change, ref, propertyMatchOptions);
                    if (!propertyMatch.matched) {
                        continue;
                    }

                    matchedAnyProp = true;

                    const confidence = minConfidence(endpointMatch.confidence, propertyMatch.confidence);
                    const isAmbiguous = Boolean(endpointMatch.isAmbiguous || propertyMatch.isAmbiguous);
                    const ambiguityReasons = uniqueStrings([
                        ...endpointMatch.ambiguityReasons,
                        ...propertyMatch.ambiguityReasons
                    ]);
                    const confidenceReasons = uniqueStrings([
                        ...endpointMatch.confidenceReasons,
                        ...propertyMatch.confidenceReasons
                    ]);
                    const impactClassification = classifyImpact({
                        severity: change.severity,
                        matchScope: "ENDPOINT_AND_PROPERTY",
                        impactUsage: propertyMatch.impactUsage,
                        isReadImpact: propertyMatch.isReadImpact,
                        confidence,
                        isAmbiguous
                    });

                    const dedupKey = JSON.stringify([
                        changeId,
                        "ENDPOINT_AND_PROPERTY",
                        filePath,
                        callKey,
                        refLocKey || "",
                        propertyMatch.impactUsage || ""
                    ]);

                    const kept = recordCorrelation(dedupKey, {
                        correlationId: buildCorrelationId(dedupKey),
                        changeId,
                        changeType: change.type ?? null,
                        severity: change.severity ?? null,
                        direction: change.direction ?? null,
                        matchScope: "ENDPOINT_AND_PROPERTY",
                        propertyMatchStatus: "MATCHED",
                        impactClassification,
                        endpoint: change.path,
                        method: endpointMatch.changeMethod,
                        statusCode: change.statusCode ?? null,
                        contentType: change.contentType ?? null,
                        propertyPath: propertyMatch.changePropertyPath,
                        renameCandidate,
                        filePath,
                        callLocation,
                        refLocation: cloneLocation(refLocation),
                        sourceRange: cloneSourceRange(ref.sourceRange),
                        callJoinStatus: "JOINED_FULL_CALL",
                        impactUsage: propertyMatch.impactUsage,
                        isReadImpact: propertyMatch.isReadImpact,
                        hasOptionalChaining: propertyMatch.hasOptionalChaining,
                        hasDefaultValue: propertyMatch.hasDefaultValue,
                        compositionContext: propertyMatch.compositionContext,
                        endpointMatch,
                        propertyMatch,
                        matchedApiCall,
                        matchedPropertyRef: summarizePropertyRef(ref),
                        confidence,
                        confidenceReasons,
                        isAmbiguous,
                        ambiguityReasons
                    });

                    if (!kept) {
                        break;
                    }
                    matchedChangeIds.add(changeId);
                }

                if (matchedAnyProp || correlationsTruncated) {
                    continue;
                }
            }

            // Endpoint matched without any matching response property ref (or endpoint-level change)
            const confidence = endpointMatch.confidence;
            const isAmbiguous = Boolean(endpointMatch.isAmbiguous);
            const impactClassification = classifyImpact({
                severity: change.severity,
                matchScope: "ENDPOINT_ONLY",
                impactUsage: null,
                isReadImpact: false,
                confidence,
                isAmbiguous
            });

            const dedupKey = JSON.stringify([
                changeId,
                "ENDPOINT_ONLY",
                filePath,
                callKey,
                "",
                ""
            ]);

            const keptEndpointOnly = recordCorrelation(dedupKey, {
                correlationId: buildCorrelationId(dedupKey),
                changeId,
                changeType: change.type ?? null,
                severity: change.severity ?? null,
                direction: change.direction ?? null,
                matchScope: "ENDPOINT_ONLY",
                propertyMatchStatus: canMatchProperties ? "NO_MATCHING_PROPERTY_REF" : "NOT_APPLICABLE",
                impactClassification,
                endpoint: change.path,
                method: endpointMatch.changeMethod,
                statusCode: change.statusCode ?? null,
                contentType: change.contentType ?? null,
                propertyPath: hasPropertyPath
                    ? (change.normalizedPropertyPath || change.propertyPath || change.property || null)
                    : null,
                renameCandidate,
                filePath,
                callLocation,
                refLocation: null,
                sourceRange: null,
                callJoinStatus: "JOINED_FULL_CALL",
                impactUsage: null,
                isReadImpact: false,
                hasOptionalChaining: false,
                hasDefaultValue: false,
                compositionContext: change.compositionContext ? { ...change.compositionContext } : null,
                endpointMatch,
                propertyMatch: null,
                matchedApiCall,
                matchedPropertyRef: null,
                confidence,
                confidenceReasons: uniqueStrings([...endpointMatch.confidenceReasons]),
                isAmbiguous,
                ambiguityReasons: uniqueStrings([...endpointMatch.ambiguityReasons])
            });

            if (keptEndpointOnly) {
                matchedChangeIds.add(changeId);
            }
        }
    }

    if (correlationsTruncated) {
        warnings.push({
            code: "MAX_CORRELATIONS_EXCEEDED",
            message: `Correlation results capped at MAX_CORRELATIONS_PER_RUN (${limits.maxCorrelations})`
        });
    }

    const correlations = Array.from(correlationByDedupKey.values()).sort(sortByLocationAndId);

    const affectedFiles = Array.from(new Set(correlations.map((item) => item.filePath))).sort();

    const unmatchedChanges = eligibleChanges
        .filter((item) => !matchedChangeIds.has(item.changeId))
        .map((item) => ({
            changeId: item.changeId,
            type: item.change.type ?? null,
            severity: item.change.severity ?? null,
            direction: item.change.direction ?? null,
            path: item.change.path,
            method: item.change.method ?? null,
            statusCode: item.change.statusCode ?? null,
            propertyPath: item.change.normalizedPropertyPath || item.change.propertyPath || item.change.property || null
        }))
        .sort((a, b) => a.changeId.localeCompare(b.changeId));

    const explicitRootCandidates = Array.from(explicitRootByKey.values()).sort((a, b) => {
        const cmp = a.filePath.localeCompare(b.filePath);
        if (cmp !== 0) {
            return cmp;
        }
        return (a.refLocation?.startLine || 0) - (b.refLocation?.startLine || 0);
    });

    const unresolvedReferences = Array.from(unresolvedByKey.values()).sort((a, b) => {
        const cmp = a.filePath.localeCompare(b.filePath);
        if (cmp !== 0) {
            return cmp;
        }
        return (a.refLocation?.startLine || 0) - (b.refLocation?.startLine || 0);
    });

    const byClassification = {};
    const byConfidence = { HIGH: 0, MEDIUM: 0, LOW: 0 };
    const bySeverity = { BREAKING: 0, POTENTIALLY_BREAKING: 0, NON_BREAKING: 0 };

    let confirmedReadImpacts = 0;
    let ambiguousCount = 0;
    let writeOnlyCount = 0;
    let endpointOnlyCount = 0;

    for (const item of correlations) {
        byClassification[item.impactClassification] = (byClassification[item.impactClassification] || 0) + 1;
        if (item.confidence && Object.hasOwn(byConfidence, item.confidence)) {
            byConfidence[item.confidence] += 1;
        }
        if (item.severity && Object.hasOwn(bySeverity, item.severity)) {
            bySeverity[item.severity] += 1;
        }
        if (item.impactClassification === "CONFIRMED_BREAKING_READ") {
            confirmedReadImpacts += 1;
        }
        if (item.isAmbiguous) {
            ambiguousCount += 1;
        }
        if (item.impactClassification === "WRITE_ONLY_REFERENCE") {
            writeOnlyCount += 1;
        }
        if (item.matchScope === "ENDPOINT_ONLY") {
            endpointOnlyCount += 1;
        }
    }

    return {
        correlations,
        affectedFiles,
        unmatchedChanges,
        outOfScopeChanges,
        explicitRootCandidates,
        unresolvedReferences,
        warnings,
        summary: {
            totalChangesEvaluated: eligibleChanges.length,
            totalFilesProcessed: processedFileSet.size,
            totalCorrelations: correlations.length,
            totalAffectedFiles: affectedFiles.length,
            confirmedReadImpacts,
            ambiguousCount,
            writeOnlyCount,
            endpointOnlyCount,
            byClassification,
            byConfidence,
            bySeverity
        },
        metadata: {
            declaredBasePaths,
            openApiPathCount: pathInventory.allOpenApiPaths.length,
            hasCompletePathInventory: pathInventory.hasCompletePathInventory,
            pathInventoryTruncated: pathInventory.pathInventoryTruncated,
            maxCorrelations: limits.maxCorrelations,
            maxFiles: limits.maxFiles,
            maxPaths: limits.maxPaths,
            filesTruncated,
            correlationsTruncated,
            indexTruncated: endpointIndex.truncated,
            skippedOutOfScopeCount,
            skippedNonBreakingCount,
            skippedMalformedChangeCount,
            skippedNoCallRefCount
        }
    };
};
