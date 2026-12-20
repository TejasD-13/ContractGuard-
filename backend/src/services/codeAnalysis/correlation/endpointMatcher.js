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

const VALID_METHODS = new Set([
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
    "TRACE"
]);

const UNDECLARED_FALLBACK_PREFIX = "/api";

const isPlainObject = (value) => {
    return value !== null && typeof value === "object" && !Array.isArray(value);
};

const normalizePathSegments = (rawPath) => {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        return [];
    }
    return rawPath
        .split("/")
        .filter((seg) => seg.length > 0);
};

const formatNormalizedPath = (segments) => {
    return segments.length === 0 ? "/" : `/${segments.join("/")}`;
};

const parseSegmentToken = (segment) => {
    if (
        typeof segment === "string" &&
        segment.startsWith("{") &&
        segment.endsWith("}") &&
        segment.length > 2
    ) {
        const name = segment.slice(1, -1);
        const isGeneric = /^param\d+$/.test(name) || name === "*";
        return { kind: "PARAM", name, isGeneric };
    }
    return { kind: "LITERAL", name: segment, isGeneric: false };
};

const stripQueryAndHash = (rawUrl) => {
    let end = rawUrl.length;
    const qIdx = rawUrl.indexOf("?");
    const hIdx = rawUrl.indexOf("#");
    if (qIdx !== -1 && qIdx < end) {
        end = qIdx;
    }
    if (hIdx !== -1 && hIdx < end) {
        end = hIdx;
    }
    return rawUrl.slice(0, end);
};

const hasExplicitScheme = (rawUrl) => {
    const colonIdx = rawUrl.indexOf(":");
    if (colonIdx <= 0) {
        return false;
    }
    const slashIdx = rawUrl.indexOf("/");
    const qIdx = rawUrl.indexOf("?");
    const hIdx = rawUrl.indexOf("#");
    const firstSep = [slashIdx, qIdx, hIdx]
        .filter((idx) => idx !== -1)
        .reduce((min, idx) => Math.min(min, idx), rawUrl.length);
    if (colonIdx > firstSep) {
        return false;
    }
    const scheme = rawUrl.slice(0, colonIdx).toLowerCase();
    return /^[a-z][a-z0-9+\-.]*$/.test(scheme);
};

const extractNormalizedBasePathFromServerUrl = (serverUrl) => {
    if (typeof serverUrl !== "string" || serverUrl.trim().length === 0) {
        return null;
    }
    const trimmed = serverUrl.trim();

    if (hasExplicitScheme(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                return null;
            }
            const segs = normalizePathSegments(parsed.pathname);
            return segs.length > 0 ? formatNormalizedPath(segs) : null;
        } catch {
            return null;
        }
    }

    if (trimmed.startsWith("//")) {
        return null;
    }

    // Relative server URL (e.g. "/api/v1")
    const pathOnly = stripQueryAndHash(trimmed);
    const segs = normalizePathSegments(pathOnly);
    return segs.length > 0 ? formatNormalizedPath(segs) : null;
};

/**
 * Extracts normalized unique base path prefixes declared in OpenAPI `servers[].url`.
 * Accepts a single spec or an array of specs without mutating them.
 */
export const extractServerBasePaths = (specs) => {
    const specList = Array.isArray(specs) ? specs : specs ? [specs] : [];
    const seen = new Set();
    const basePaths = [];

    for (const spec of specList) {
        if (!isPlainObject(spec) || !Array.isArray(spec.servers)) {
            continue;
        }
        for (const server of spec.servers) {
            if (!isPlainObject(server) || typeof server.url !== "string") {
                continue;
            }
            // Skip templated server URLs containing unresolved variables in path/host
            if (server.url.includes("{") || server.url.includes("}")) {
                continue;
            }
            const normalized = extractNormalizedBasePathFromServerUrl(server.url);
            if (normalized && !seen.has(normalized)) {
                seen.add(normalized);
                basePaths.push(normalized);
            }
        }
    }

    // Prefer longest declared prefix first when stripping
    basePaths.sort((a, b) => b.length - a.length);
    return basePaths;
};

/**
 * Normalizes an extracted API call URL without executing code or using backtracking regexes.
 */
export const normalizeCallUrl = (apiCall, options = {}) => {
    if (!isPlainObject(apiCall)) {
        return {
            ok: false,
            rejectionReason: "INVALID_API_CALL",
            urlKind: "MISSING",
            rawUrl: null,
            normalizedPath: null,
            segments: [],
            hasDynamicBaseUrl: false,
            isAbsolute: false
        };
    }

    const urlKind =
        typeof apiCall.urlKind === "string"
            ? apiCall.urlKind
            : apiCall.resolvedUrl || apiCall.staticUrl
                ? "STATIC"
                : apiCall.urlTemplate
                    ? "TEMPLATE_INTERPOLATED"
                    : "MISSING";

    const hasDynamicBaseUrl = Boolean(
        apiCall.isBaseUrlDynamic === true ||
        (apiCall.resolvedUrl === null &&
            typeof apiCall.staticUrl === "string" &&
            apiCall.staticUrl.length > 0 &&
            !hasExplicitScheme(apiCall.staticUrl)) ||
        (apiCall.resolvedUrl === null &&
            typeof apiCall.urlTemplate === "string" &&
            apiCall.urlTemplate.length > 0 &&
            !hasExplicitScheme(apiCall.urlTemplate))
    );

    if (urlKind === "DYNAMIC" || urlKind === "MISSING") {
        return {
            ok: false,
            rejectionReason: urlKind === "MISSING" ? "MISSING_URL" : "DYNAMIC_URL",
            urlKind,
            rawUrl: apiCall.urlExpression || null,
            normalizedPath: null,
            segments: [],
            hasDynamicBaseUrl,
            isAbsolute: false
        };
    }

    const maxUrlLen = resolvePositiveLimit(
        options.maxUrlExpressionLength,
        CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH,
        CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH,
        "maxUrlExpressionLength"
    );

    const candidateRaw =
        typeof apiCall.resolvedUrl === "string" && apiCall.resolvedUrl.length > 0
            ? apiCall.resolvedUrl
            : typeof apiCall.staticUrl === "string" && apiCall.staticUrl.length > 0
                ? apiCall.staticUrl
                : typeof apiCall.urlTemplate === "string" && apiCall.urlTemplate.length > 0
                    ? apiCall.urlTemplate
                    : null;

    if (!candidateRaw) {
        return {
            ok: false,
            rejectionReason: "MISSING_URL",
            urlKind,
            rawUrl: null,
            normalizedPath: null,
            segments: [],
            hasDynamicBaseUrl,
            isAbsolute: false
        };
    }

    const trimmed = candidateRaw.trim();
    if (trimmed.length === 0) {
        return {
            ok: false,
            rejectionReason: "MISSING_URL",
            urlKind,
            rawUrl: candidateRaw,
            normalizedPath: null,
            segments: [],
            hasDynamicBaseUrl,
            isAbsolute: false
        };
    }

    if (trimmed.length > maxUrlLen) {
        return {
            ok: false,
            rejectionReason: "URL_LENGTH_EXCEEDED",
            urlKind,
            rawUrl: trimmed.slice(0, maxUrlLen),
            normalizedPath: null,
            segments: [],
            hasDynamicBaseUrl,
            isAbsolute: false
        };
    }

    let pathPart = "";
    let isAbsolute = false;

    if (trimmed.startsWith("//")) {
        try {
            const parsed = new URL(`https:${trimmed}`);
            pathPart = parsed.pathname;
            isAbsolute = true;
        } catch {
            return {
                ok: false,
                rejectionReason: "INVALID_URL",
                urlKind,
                rawUrl: trimmed,
                normalizedPath: null,
                segments: [],
                hasDynamicBaseUrl,
                isAbsolute: false
            };
        }
    } else if (hasExplicitScheme(trimmed)) {
        let parsed;
        try {
            parsed = new URL(trimmed);
        } catch {
            return {
                ok: false,
                rejectionReason: "INVALID_URL",
                urlKind,
                rawUrl: trimmed,
                normalizedPath: null,
                segments: [],
                hasDynamicBaseUrl,
                isAbsolute: false
            };
        }

        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return {
                ok: false,
                rejectionReason: "UNSUPPORTED_URL_SCHEME",
                urlKind,
                rawUrl: trimmed,
                normalizedPath: null,
                segments: [],
                hasDynamicBaseUrl,
                isAbsolute: true
            };
        }

        // URL() percent-encodes `{` / `}` in pathnames; restore template placeholders safely
        pathPart = parsed.pathname
            .replace(/%7B/gi, "{")
            .replace(/%7D/gi, "}");
        isAbsolute = true;
    } else {
        pathPart = stripQueryAndHash(trimmed);
    }

    const segments = normalizePathSegments(pathPart);
    return {
        ok: true,
        rejectionReason: null,
        urlKind,
        rawUrl: trimmed,
        normalizedPath: formatNormalizedPath(segments),
        segments,
        hasDynamicBaseUrl,
        isAbsolute
    };
};

const buildRejection = (change, apiCall, normalizedUrl, rejectionReason, extra = {}) => ({
    matched: false,
    matchKind: extra.matchKind || (rejectionReason === "DYNAMIC_URL" || rejectionReason === "MISSING_URL"
        ? "DYNAMIC_UNMATCHED"
        : "UNMATCHED"),
    methodMatch: extra.methodMatch || null,
    endpointPath: change?.path ?? null,
    changeMethod: change?.method ? String(change.method).toUpperCase() : null,
    callMethod: apiCall?.httpMethod ? String(apiCall.httpMethod).toUpperCase() : null,
    normalizedCallPath: normalizedUrl?.normalizedPath ?? null,
    strippedBasePath: extra.strippedBasePath ?? null,
    hasDynamicBaseUrl: Boolean(normalizedUrl?.hasDynamicBaseUrl),
    urlKind: normalizedUrl?.urlKind ?? "MISSING",
    matchedParams: [],
    isAmbiguous: Boolean(extra.isAmbiguous),
    ambiguityReasons: Array.isArray(extra.ambiguityReasons) ? extra.ambiguityReasons : [],
    rejectionReason,
    confidence: null,
    confidenceReasons: Array.isArray(extra.confidenceReasons)
        ? extra.confidenceReasons
        : [`Endpoint match rejected: ${rejectionReason}`]
});

const scoreSingleOpenApiPath = (callSegments, openApiPath) => {
    const targetSegments = normalizePathSegments(openApiPath);
    if (callSegments.length !== targetSegments.length) {
        return { matched: false, rejectionReason: "SEGMENT_COUNT_MISMATCH" };
    }

    let exactLiterals = 0;
    let concreteParamMatches = 0;
    let templateParamMatches = 0;
    let uncertainTemplateParams = 0;
    const matchedParams = [];

    for (let i = 0; i < targetSegments.length; i += 1) {
        const callTok = parseSegmentToken(callSegments[i]);
        const targetTok = parseSegmentToken(targetSegments[i]);

        if (targetTok.kind === "LITERAL") {
            if (callTok.kind === "LITERAL" && callTok.name === targetTok.name) {
                exactLiterals += 1;
                continue;
            }
            return { matched: false, rejectionReason: "LITERAL_MISMATCH" };
        }

        // OpenAPI path parameter segment
        if (callTok.kind === "LITERAL") {
            concreteParamMatches += 1;
            matchedParams.push({
                openApiParam: targetTok.name,
                callValue: callTok.name,
                kind: "CONCRETE_VALUE"
            });
        } else {
            templateParamMatches += 1;
            const exactName = !callTok.isGeneric && callTok.name === targetTok.name;
            if (!exactName) {
                uncertainTemplateParams += 1;
            }
            matchedParams.push({
                openApiParam: targetTok.name,
                callPlaceholder: callTok.name,
                kind: exactName ? "TEMPLATE_EXACT_NAME" : "TEMPLATE_UNCERTAIN_NAME"
            });
        }
    }

    let pathMatchKind = "EXACT";
    if (templateParamMatches > 0) {
        pathMatchKind = "TEMPLATE_PARAM_MATCH";
    } else if (concreteParamMatches > 0) {
        pathMatchKind = "PARAM_VALUE_MATCH";
    }

    // Higher score wins: literal segments outrank concrete param matches, which outrank template matches
    const rankScore = exactLiterals * 100 + concreteParamMatches * 10 + templateParamMatches * 2 - uncertainTemplateParams;

    return {
        matched: true,
        openApiPath: formatNormalizedPath(targetSegments),
        rawOpenApiPath: openApiPath,
        pathMatchKind,
        rankScore,
        exactLiterals,
        concreteParamMatches,
        templateParamMatches,
        uncertainTemplateParams,
        matchedParams
    };
};

const evaluateMethodMatch = (change, apiCall) => {
    const rawChangeMethod = change?.method;
    const changeMethod = typeof rawChangeMethod === "string" && rawChangeMethod.length > 0
        ? rawChangeMethod.toUpperCase()
        : null;

    const rawCallMethod = apiCall?.httpMethod;
    const callMethod = typeof rawCallMethod === "string" && rawCallMethod.length > 0
        ? rawCallMethod.toUpperCase()
        : "UNKNOWN";

    const isCallMethodDynamic =
        Boolean(apiCall?.isMethodDynamic) ||
        callMethod === "UNKNOWN" ||
        !VALID_METHODS.has(callMethod);

    // Method-independent endpoint-level changes (e.g. ENDPOINT_REMOVED)
    if (changeMethod === null) {
        if (change?.direction === "ENDPOINT") {
            return {
                matched: true,
                methodMatch: "ANY_METHOD",
                changeMethod: null,
                callMethod,
                confidence: isCallMethodDynamic ? "MEDIUM" : "HIGH",
                isAmbiguous: false,
                reason: "Endpoint-level change applies regardless of HTTP method"
            };
        }

        // Legacy property/parameter change missing HTTP method must be conservative
        return {
            matched: true,
            methodMatch: "MISSING_IN_CHANGE",
            changeMethod: null,
            callMethod,
            confidence: "LOW",
            isAmbiguous: true,
            reason: "Change record lacks HTTP method; cannot distinguish GET from POST"
        };
    }

    if (isCallMethodDynamic) {
        return {
            matched: true,
            methodMatch: "UNKNOWN_IN_CALL",
            changeMethod,
            callMethod: "UNKNOWN",
            confidence: "LOW",
            isAmbiguous: true,
            reason: `API call HTTP method is dynamic or unknown; cannot confirm ${changeMethod}`
        };
    }

    if (changeMethod === callMethod) {
        return {
            matched: true,
            methodMatch: "EXACT",
            changeMethod,
            callMethod,
            confidence: "HIGH",
            isAmbiguous: false,
            reason: `Exact HTTP method match (${changeMethod})`
        };
    }

    return {
        matched: false,
        methodMatch: "MISMATCH",
        changeMethod,
        callMethod,
        confidence: null,
        isAmbiguous: false,
        reason: `HTTP method mismatch: change requires ${changeMethod}, call uses ${callMethod}`
    };
};

const collectDeclaredBasePaths = (options = {}) => {
    const seen = new Set();
    const result = [];

    if (Array.isArray(options.basePaths)) {
        for (const bp of options.basePaths) {
            const norm = extractNormalizedBasePathFromServerUrl(bp);
            if (norm && !seen.has(norm)) {
                seen.add(norm);
                result.push(norm);
            }
        }
    }

    result.sort((a, b) => b.length - a.length);
    return result;
};

const buildCandidateCallPaths = (callSegments, declaredBasePaths, allowUndeclaredApiPrefix) => {
    const candidates = [
        { segments: callSegments, strippedBasePath: null, prefixKind: "NONE" }
    ];

    // Declared OpenAPI server / caller-configured base paths
    for (const basePath of declaredBasePaths) {
        const baseSegs = normalizePathSegments(basePath);
        if (baseSegs.length === 0 || baseSegs.length > callSegments.length) {
            continue;
        }
        let matchesPrefix = true;
        for (let i = 0; i < baseSegs.length; i += 1) {
            if (callSegments[i] !== baseSegs[i]) {
                matchesPrefix = false;
                break;
            }
        }
        if (matchesPrefix) {
            candidates.push({
                segments: callSegments.slice(baseSegs.length),
                strippedBasePath: basePath,
                prefixKind: "DECLARED_BASE_STRIPPED"
            });
        }
    }

    // Approved fallback: strip ONLY leading "/api" when not already declared
    const apiAlreadyDeclared = declaredBasePaths.includes(UNDECLARED_FALLBACK_PREFIX);
    if (
        allowUndeclaredApiPrefix &&
        !apiAlreadyDeclared &&
        callSegments.length >= 2 &&
        callSegments[0] === "api"
    ) {
        candidates.push({
            segments: callSegments.slice(1),
            strippedBasePath: UNDECLARED_FALLBACK_PREFIX,
            prefixKind: "UNDECLARED_PREFIX_STRIPPED"
        });
    }

    return candidates;
};

const pickBestPathMatch = (candidatePaths, targetPaths) => {
    let best = null;

    for (const candidate of candidatePaths) {
        for (const targetPath of targetPaths) {
            const score = scoreSingleOpenApiPath(candidate.segments, targetPath);
            if (!score.matched) {
                continue;
            }

            // Prefer exact unstripped match > declared base stripped > undeclared /api fallback
            const prefixBonus =
                candidate.prefixKind === "NONE"
                    ? 1000
                    : candidate.prefixKind === "DECLARED_BASE_STRIPPED"
                        ? 500
                        : 100;
            const totalScore = prefixBonus + score.rankScore;

            if (!best || totalScore > best.totalScore) {
                best = {
                    ...score,
                    totalScore,
                    strippedBasePath: candidate.strippedBasePath,
                    prefixKind: candidate.prefixKind,
                    normalizedCallPath: formatNormalizedPath(candidate.segments),
                    callSegments: candidate.segments
                };
            }
        }
    }

    return best;
};

/**
 * Matches a single enriched OpenAPI comparison change against one Batch 3.2 API call.
 * Pure, deterministic, non-mutating, and strictly JSON-safe.
 */
export const matchEndpoint = (change, apiCall, options = {}) => {
    if (!isPlainObject(change) || typeof change.path !== "string" || change.path.length === 0) {
        return buildRejection(change, apiCall, null, "INVALID_CHANGE");
    }

    const normalizedUrl = normalizeCallUrl(apiCall, options);
    if (!normalizedUrl.ok) {
        return buildRejection(change, apiCall, normalizedUrl, normalizedUrl.rejectionReason);
    }

    const methodResult = evaluateMethodMatch(change, apiCall);
    if (!methodResult.matched) {
        return buildRejection(change, apiCall, normalizedUrl, "METHOD_MISMATCH", {
            methodMatch: "MISMATCH",
            confidenceReasons: [methodResult.reason]
        });
    }

    const declaredBasePaths = collectDeclaredBasePaths(options);
    const allowUndeclaredApiPrefix = options.allowUndeclaredApiPrefix !== false;
    const candidatePaths = buildCandidateCallPaths(
        normalizedUrl.segments,
        declaredBasePaths,
        allowUndeclaredApiPrefix
    );

    const targetPaths = [change.path];
    if (
        typeof change.oldPath === "string" &&
        change.oldPath.length > 0 &&
        change.oldPath !== change.path
    ) {
        targetPaths.push(change.oldPath);
    }

    const bestTarget = pickBestPathMatch(candidatePaths, targetPaths);
    if (!bestTarget) {
        return buildRejection(change, apiCall, normalizedUrl, "PATH_MISMATCH", {
            methodMatch: methodResult.methodMatch,
            confidenceReasons: [
                `Normalized call path '${normalizedUrl.normalizedPath}' does not match OpenAPI path '${change.path}'`
            ]
        });
    }

    const ambiguityReasons = [];
    let isAmbiguous = methodResult.isAmbiguous;
    if (methodResult.isAmbiguous) {
        ambiguityReasons.push(methodResult.reason);
    }

    // Precedence & ambiguity check against all known OpenAPI paths in the spec
    if (Array.isArray(options.allOpenApiPaths) && options.allOpenApiPaths.length > 0) {
        let highestScore = bestTarget.totalScore;
        let betterStaticPath = null;
        const tiedPaths = new Set([bestTarget.rawOpenApiPath]);

        const candidateForAll = {
            segments: bestTarget.callSegments,
            prefixKind: bestTarget.prefixKind,
            strippedBasePath: bestTarget.strippedBasePath
        };
        const prefixBonus =
            candidateForAll.prefixKind === "NONE"
                ? 1000
                : candidateForAll.prefixKind === "DECLARED_BASE_STRIPPED"
                    ? 500
                    : 100;

        for (const otherPath of options.allOpenApiPaths) {
            if (typeof otherPath !== "string" || otherPath.length === 0) {
                continue;
            }
            if (targetPaths.includes(otherPath)) {
                continue;
            }
            const otherScore = scoreSingleOpenApiPath(candidateForAll.segments, otherPath);
            if (!otherScore.matched) {
                continue;
            }
            const otherTotal = prefixBonus + otherScore.rankScore;
            if (otherTotal > highestScore) {
                highestScore = otherTotal;
                betterStaticPath = otherPath;
            } else if (otherTotal === bestTarget.totalScore) {
                tiedPaths.add(otherPath);
            }
        }

        if (betterStaticPath) {
            return buildRejection(change, apiCall, normalizedUrl, "BETTER_STATIC_PATH_EXISTS", {
                methodMatch: methodResult.methodMatch,
                strippedBasePath: bestTarget.strippedBasePath,
                confidenceReasons: [
                    `Call path '${bestTarget.normalizedCallPath}' matches more specific OpenAPI path '${betterStaticPath}' than '${change.path}'`
                ]
            });
        }

        if (tiedPaths.size > 1) {
            isAmbiguous = true;
            ambiguityReasons.push(
                `Multiple equally ranked OpenAPI paths match call URL: ${Array.from(tiedPaths).sort().join(", ")}`
            );
        }
    }

    const matchKind =
        bestTarget.prefixKind === "UNDECLARED_PREFIX_STRIPPED"
            ? "UNDECLARED_PREFIX_STRIPPED"
            : bestTarget.prefixKind === "DECLARED_BASE_STRIPPED" && bestTarget.pathMatchKind === "EXACT"
                ? "DECLARED_BASE_STRIPPED"
                : bestTarget.pathMatchKind;

    const confidenceReasons = [];
    const factors = [methodResult.confidence];

    if (apiCall?.confidence) {
        factors.push(apiCall.confidence);
    }

    if (bestTarget.prefixKind === "DECLARED_BASE_STRIPPED") {
        confidenceReasons.push(
            `Matched OpenAPI path '${change.path}' after stripping declared base path '${bestTarget.strippedBasePath}'`
        );
    } else if (bestTarget.prefixKind === "UNDECLARED_PREFIX_STRIPPED") {
        factors.push("MEDIUM");
        confidenceReasons.push(
            `Matched OpenAPI path '${change.path}' after stripping undeclared '/api' fallback prefix`
        );
    } else {
        confidenceReasons.push(`Matched normalized OpenAPI path '${change.path}'`);
    }

    if (bestTarget.pathMatchKind === "PARAM_VALUE_MATCH") {
        factors.push("MEDIUM");
        confidenceReasons.push("Concrete URL segment matched OpenAPI path parameter");
    } else if (bestTarget.pathMatchKind === "TEMPLATE_PARAM_MATCH") {
        factors.push("MEDIUM");
        if (bestTarget.uncertainTemplateParams > 0) {
            confidenceReasons.push("Template URL placeholder matched OpenAPI path parameter with uncertain parameter name");
        } else {
            confidenceReasons.push("Template URL placeholder matched OpenAPI path parameter");
        }
    }

    if (normalizedUrl.hasDynamicBaseUrl) {
        factors.push("MEDIUM");
        confidenceReasons.push("Relative static URL uses a dynamic Axios baseURL");
    }

    confidenceReasons.push(methodResult.reason);

    if (isAmbiguous && ambiguityReasons.some((r) => r.startsWith("Multiple equally ranked"))) {
        factors.push("LOW");
    }

    const confidence = minConfidence(...factors);

    return {
        matched: true,
        matchKind,
        methodMatch: methodResult.methodMatch,
        endpointPath: change.path,
        changeMethod: methodResult.changeMethod,
        callMethod: methodResult.callMethod,
        normalizedCallPath: bestTarget.normalizedCallPath,
        strippedBasePath: bestTarget.strippedBasePath,
        hasDynamicBaseUrl: normalizedUrl.hasDynamicBaseUrl,
        urlKind: normalizedUrl.urlKind,
        matchedParams: bestTarget.matchedParams,
        isAmbiguous,
        ambiguityReasons,
        rejectionReason: null,
        confidence,
        confidenceReasons
    };
};

/**
 * Matches a single OpenAPI change against a list of extracted API calls,
 * returning all matched results sorted deterministically by confidence then location.
 */
export const matchEndpointsForChange = (change, apiCalls, options = {}) => {
    if (!Array.isArray(apiCalls)) {
        return [];
    }

    const matches = [];
    for (const apiCall of apiCalls) {
        const result = matchEndpoint(change, apiCall, options);
        if (result.matched) {
            matches.push({
                apiCall,
                match: result
            });
        }
    }

    matches.sort((a, b) => {
        const rankDiff = CONFIDENCE_RANK[b.match.confidence] - CONFIDENCE_RANK[a.match.confidence];
        if (rankDiff !== 0) {
            return rankDiff;
        }
        const locA = a.apiCall?.location || {};
        const locB = b.apiCall?.location || {};
        const pathCmp = String(locA.filePath || "").localeCompare(String(locB.filePath || ""));
        if (pathCmp !== 0) {
            return pathCmp;
        }
        return (locA.startLine || 0) - (locB.startLine || 0);
    });

    return matches;
};

/**
 * Builds a bounded segment-count index of OpenAPI comparison changes for near-linear endpoint lookup.
 * Respects CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX via resolvePositiveLimit().
 */
export const buildEndpointMatchIndex = (changes, options = {}) => {
    const maxPaths = resolvePositiveLimit(
        options.maxPaths,
        CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX,
        CODE_ANALYSIS_LIMITS.MAX_PATHS_PER_MATCH_INDEX,
        "maxPaths"
    );

    const bySegmentCount = new Map();
    const uniquePaths = new Set();
    let truncated = false;

    if (Array.isArray(changes)) {
        for (const change of changes) {
            if (!isPlainObject(change) || typeof change.path !== "string" || change.path.length === 0) {
                continue;
            }

            if (!uniquePaths.has(change.path)) {
                if (uniquePaths.size >= maxPaths) {
                    truncated = true;
                    continue;
                }
                uniquePaths.add(change.path);
            }

            const segCount = normalizePathSegments(change.path).length;
            if (!bySegmentCount.has(segCount)) {
                bySegmentCount.set(segCount, []);
            }
            bySegmentCount.get(segCount).push(change);
        }
    }

    return {
        bySegmentCount,
        allOpenApiPaths: Array.from(uniquePaths),
        pathCount: uniquePaths.size,
        maxPaths,
        truncated
    };
};
