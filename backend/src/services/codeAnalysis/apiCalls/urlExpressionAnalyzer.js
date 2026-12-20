import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import {
    getBoundedNodeText,
    isAbsoluteHttpUrl,
    isValidHttpMethod,
    unwrapExpression
} from "./astExpressionUtils.js";

const buildPlaceholder = (expressionNode, index) => {
    const expr = unwrapExpression(expressionNode);
    if (ts.isIdentifier(expr) && expr.text.length > 0) {
        return `{${expr.text}}`;
    }
    return `{param${index}}`;
};

const flattenPlusExpression = (node, parts = [], depth = 0) => {
    if (!node || depth > 32) {
        return null;
    }

    const expr = unwrapExpression(node);
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        flattenPlusExpression(expr.left, parts, depth + 1);
        flattenPlusExpression(expr.right, parts, depth + 1);
        return parts;
    }

    parts.push(expr);
    return parts;
};

const appendStaticSegment = (segments, text) => {
    if (!text) {
        return;
    }

    if (segments.length > 0 && segments[segments.length - 1].kind === "STATIC") {
        segments[segments.length - 1].value += text;
    } else {
        segments.push({ kind: "STATIC", value: text });
    }
};

const analyzeIntoSegments = (node, resolveStringConst, segments, interpolations, maxInterpolations, depth = 0) => {
    if (!node || depth > 16) {
        return false;
    }

    const expr = unwrapExpression(node);

    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        appendStaticSegment(segments, expr.text);
        return true;
    }

    if (ts.isIdentifier(expr)) {
        const constValue = typeof resolveStringConst === "function"
            ? resolveStringConst(expr)
            : null;
        if (typeof constValue === "string") {
            appendStaticSegment(segments, constValue);
            return true;
        }
        return false;
    }

    if (ts.isTemplateExpression(expr)) {
        appendStaticSegment(segments, expr.head.text);

        for (const span of expr.templateSpans) {
            const inner = unwrapExpression(span.expression);
            const innerSegments = [];
            const innerInterpolations = [];

            const resolvedStaticOnly =
                (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner))
                    ? (appendStaticSegment(segments, inner.text), true)
                    : ts.isIdentifier(inner) && typeof resolveStringConst?.(inner) === "string"
                        ? (appendStaticSegment(segments, resolveStringConst(inner)), true)
                        : false;

            if (!resolvedStaticOnly) {
                const subOk =
                    ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken
                        ? analyzeIntoSegments(
                              inner,
                              resolveStringConst,
                              innerSegments,
                              innerInterpolations,
                              maxInterpolations - interpolations.length,
                              depth + 1
                          )
                        : false;

                if (subOk && innerInterpolations.length === 0) {
                    for (const seg of innerSegments) {
                        appendStaticSegment(segments, seg.value);
                    }
                } else {
                    const index = interpolations.length;
                    const placeholder = buildPlaceholder(inner, index);
                    segments.push({ kind: "INTERPOLATION", placeholder });
                    if (interpolations.length < maxInterpolations) {
                        interpolations.push({
                            index,
                            placeholder,
                            expressionNode: inner
                        });
                    }
                }
            }

            appendStaticSegment(segments, span.literal.text);
        }

        return true;
    }

    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const parts = flattenPlusExpression(expr);
        if (!parts || parts.length === 0) {
            return false;
        }

        let hasAnyStatic = false;
        for (const part of parts) {
            const partSegments = [];
            const partInterpolations = [];
            const resolved = analyzeIntoSegments(
                part,
                resolveStringConst,
                partSegments,
                partInterpolations,
                maxInterpolations - interpolations.length,
                depth + 1
            );

            if (resolved) {
                hasAnyStatic = true;
                for (const seg of partSegments) {
                    if (seg.kind === "STATIC") {
                        appendStaticSegment(segments, seg.value);
                    } else {
                        segments.push(seg);
                    }
                }
                for (const interp of partInterpolations) {
                    if (interpolations.length < maxInterpolations) {
                        interpolations.push(interp);
                    }
                }
            } else {
                const index = interpolations.length;
                const placeholder = buildPlaceholder(part, index);
                segments.push({ kind: "INTERPOLATION", placeholder });
                if (interpolations.length < maxInterpolations) {
                    interpolations.push({
                        index,
                        placeholder,
                        expressionNode: part
                    });
                }
            }
        }

        return hasAnyStatic;
    }

    return false;
};

export const joinBaseAndUrl = (baseUrl, relativeOrAbsoluteUrl) => {
    if (typeof relativeOrAbsoluteUrl !== "string" || relativeOrAbsoluteUrl.length === 0) {
        return null;
    }

    if (isAbsoluteHttpUrl(relativeOrAbsoluteUrl)) {
        return relativeOrAbsoluteUrl;
    }

    if (typeof baseUrl !== "string" || baseUrl.length === 0) {
        return relativeOrAbsoluteUrl;
    }

    const trimmedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
    const trimmedPath = relativeOrAbsoluteUrl.startsWith("/")
        ? relativeOrAbsoluteUrl.slice(1)
        : relativeOrAbsoluteUrl;

    if (!trimmedPath) {
        return trimmedBase || "/";
    }

    return `${trimmedBase}/${trimmedPath}`;
};

export const analyzeUrlExpression = (node, sourceFile, options = {}) => {
    const maxExprLen = options.maxUrlExpressionLength ?? CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH;
    const maxInterpolations = options.maxInterpolations ?? CODE_ANALYSIS_LIMITS.MAX_INTERPOLATIONS_PER_URL;
    const resolveStringConst = options.resolveStringConst;
    const baseUrl = typeof options.baseUrl === "string" ? options.baseUrl : null;
    const isBaseUrlDynamic = Boolean(options.isBaseUrlDynamic);

    if (!node) {
        return {
            urlExpression: "",
            staticUrl: null,
            urlTemplate: null,
            urlKind: "MISSING",
            isUrlDynamic: true,
            interpolations: [],
            baseUrl,
            resolvedUrl: null
        };
    }

    const urlExpression = getBoundedNodeText(node, sourceFile, maxExprLen);
    const segments = [];
    const rawInterpolations = [];

    const analyzed = analyzeIntoSegments(
        node,
        resolveStringConst,
        segments,
        rawInterpolations,
        maxInterpolations
    );

    if (!analyzed) {
        return {
            urlExpression,
            staticUrl: null,
            urlTemplate: null,
            urlKind: "DYNAMIC",
            isUrlDynamic: true,
            interpolations: [],
            baseUrl,
            resolvedUrl: null
        };
    }

    const hasInterpolation = segments.some((seg) => seg.kind === "INTERPOLATION");
    const combined = segments
        .map((seg) => (seg.kind === "STATIC" ? seg.value : seg.placeholder))
        .join("");

    if (!hasInterpolation) {
        const isAbs = isAbsoluteHttpUrl(combined);
        const resolvedUrl = isAbs
            ? combined
            : isBaseUrlDynamic
                ? null
                : baseUrl
                    ? joinBaseAndUrl(baseUrl, combined)
                    : combined;

        return {
            urlExpression,
            staticUrl: combined,
            urlTemplate: null,
            urlKind: "STATIC",
            isUrlDynamic: false,
            interpolations: [],
            baseUrl,
            resolvedUrl
        };
    }

    const interpolations = rawInterpolations.map((item) => ({
        expression: getBoundedNodeText(item.expressionNode, sourceFile, maxExprLen),
        index: item.index,
        placeholder: item.placeholder
    }));

    const isAbs = isAbsoluteHttpUrl(combined);
    const resolvedUrl = isAbs
        ? combined
        : isBaseUrlDynamic
            ? null
            : baseUrl
                ? joinBaseAndUrl(baseUrl, combined)
                : combined;

    return {
        urlExpression,
        staticUrl: null,
        urlTemplate: combined,
        urlKind: "TEMPLATE_INTERPOLATED",
        isUrlDynamic: true,
        interpolations,
        baseUrl,
        resolvedUrl
    };
};

export const computeConfidence = ({
    urlKind,
    isMethodDynamic,
    httpMethod,
    isBaseUrlDynamic = false
}) => {
    const reasons = [];
    const hasKnownMethod = !isMethodDynamic && isValidHttpMethod(httpMethod);

    if (urlKind === "STATIC" && hasKnownMethod && !isBaseUrlDynamic) {
        reasons.push("Recognized HTTP client binding");
        reasons.push("Static endpoint URL");
        reasons.push("Statically determined HTTP method");
        return { confidence: "HIGH", confidenceReasons: reasons };
    }

    if (urlKind === "STATIC" && isBaseUrlDynamic) {
        reasons.push("Recognized HTTP client binding");
        reasons.push("Static relative URL but baseURL is dynamic");
        if (hasKnownMethod) {
            reasons.push("Statically determined HTTP method");
        } else {
            reasons.push("HTTP method is dynamic or unknown");
        }
        return { confidence: "MEDIUM", confidenceReasons: reasons };
    }

    if (urlKind === "TEMPLATE_INTERPOLATED") {
        reasons.push("Recognized HTTP client binding");
        reasons.push("Template or concatenated URL with static path segments");
        if (hasKnownMethod) {
            reasons.push("Statically determined HTTP method");
        } else {
            reasons.push("HTTP method is dynamic or unknown");
        }
        return { confidence: "MEDIUM", confidenceReasons: reasons };
    }

    if (urlKind === "STATIC" && !hasKnownMethod) {
        reasons.push("Recognized HTTP client binding");
        reasons.push("Static endpoint URL");
        reasons.push("HTTP method is dynamic or could be overridden by options/spread");
        return { confidence: "MEDIUM", confidenceReasons: reasons };
    }

    reasons.push("Recognized HTTP client binding");
    reasons.push(
        urlKind === "MISSING"
            ? "Endpoint URL is missing from call configuration"
            : "Endpoint URL is dynamic and cannot be statically resolved"
    );
    if (!hasKnownMethod) {
        reasons.push("HTTP method is dynamic or unknown");
    }

    return { confidence: "LOW", confidenceReasons: reasons };
};
