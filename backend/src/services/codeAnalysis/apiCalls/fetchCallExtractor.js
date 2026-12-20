import ts from "typescript";

import { getNodeLocation } from "../astParser.js";
import {
    getBoundedNodeText,
    getObjectLiteralPropertyInfo,
    getStaticStringValue,
    isGlobalObjectName,
    normalizeHttpMethod,
    unwrapExpression
} from "./astExpressionUtils.js";
import {
    analyzeUrlExpression,
    computeConfidence
} from "./urlExpressionAnalyzer.js";

const resolveFetchBinding = (calleeExpr, bindingContext, callNode) => {
    const callee = unwrapExpression(calleeExpr);

    if (ts.isIdentifier(callee)) {
        const existing = bindingContext.resolveBindingAtNode(callNode, callee.text);
        if (existing?.kind === "FETCH") {
            return { origin: existing.origin || "FETCH_ALIAS" };
        }
        if (callee.text === "fetch" && !existing) {
            return { origin: "GLOBAL_FETCH" };
        }
        return null;
    }

    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "fetch") {
        const receiver = unwrapExpression(callee.expression);
        if (ts.isIdentifier(receiver) && isGlobalObjectName(receiver.text)) {
            const existing = bindingContext.resolveBindingAtNode(callNode, receiver.text);
            if (!existing) {
                return { origin: "GLOBAL_FETCH" };
            }
        }
    }

    return null;
};

const extractFetchMethod = (optionsArg, resolveStringConst) => {
    if (!optionsArg) {
        return {
            httpMethod: "GET",
            methodSource: "DEFAULT_GET",
            isMethodDynamic: false,
            hasRequestBody: false
        };
    }

    const expr = unwrapExpression(optionsArg);
    if (!ts.isObjectLiteralExpression(expr)) {
        return {
            httpMethod: "UNKNOWN",
            methodSource: "DYNAMIC",
            isMethodDynamic: true,
            hasRequestBody: null
        };
    }

    const bodyInfo = getObjectLiteralPropertyInfo(expr, "body");
    const hasRequestBody =
        bodyInfo.status === "FOUND"
            ? true
            : bodyInfo.status === "SPREAD_MAY_OVERRIDE"
                ? null
                : false;

    const methodInfo = getObjectLiteralPropertyInfo(expr, "method");

    if (methodInfo.status === "MISSING") {
        return {
            httpMethod: "GET",
            methodSource: "DEFAULT_GET",
            isMethodDynamic: false,
            hasRequestBody
        };
    }

    if (methodInfo.status === "SPREAD_MAY_OVERRIDE") {
        return {
            httpMethod: "UNKNOWN",
            methodSource: "DYNAMIC",
            isMethodDynamic: true,
            hasRequestBody
        };
    }

    const staticMethod = getStaticStringValue(methodInfo.node, resolveStringConst);
    const normalized = normalizeHttpMethod(staticMethod);

    if (normalized) {
        return {
            httpMethod: normalized,
            methodSource: "CONFIG_LITERAL",
            isMethodDynamic: false,
            hasRequestBody
        };
    }

    return {
        httpMethod: "UNKNOWN",
        methodSource: "DYNAMIC",
        isMethodDynamic: true,
        hasRequestBody
    };
};

export const extractFetchCall = ({
    callNode,
    sourceFile,
    filePath,
    bindingContext,
    limits
}) => {
    const fetchMatch = resolveFetchBinding(callNode.expression, bindingContext, callNode);
    if (!fetchMatch) {
        return null;
    }

    const resolveStringConst = bindingContext.makeConstResolverAtNode(callNode);
    const urlArg = callNode.arguments[0] || null;
    const optionsArg = callNode.arguments[1] || null;

    const urlInfo = analyzeUrlExpression(urlArg, sourceFile, {
        maxUrlExpressionLength: limits.maxUrlExpressionLength,
        maxInterpolations: limits.maxInterpolations,
        resolveStringConst
    });

    const methodInfo = extractFetchMethod(optionsArg, resolveStringConst);
    const confidenceInfo = computeConfidence({
        urlKind: urlInfo.urlKind,
        isMethodDynamic: methodInfo.isMethodDynamic,
        httpMethod: methodInfo.httpMethod,
        isBaseUrlDynamic: false
    });

    return {
        clientType: "FETCH",
        matchKind: "CALL",
        httpMethod: methodInfo.httpMethod,
        methodSource: methodInfo.methodSource,
        isMethodDynamic: methodInfo.isMethodDynamic,
        urlExpression: urlInfo.urlExpression,
        staticUrl: urlInfo.staticUrl,
        urlTemplate: urlInfo.urlTemplate,
        urlKind: urlInfo.urlKind,
        isUrlDynamic: urlInfo.isUrlDynamic,
        interpolations: urlInfo.interpolations,
        baseUrl: null,
        resolvedUrl: urlInfo.resolvedUrl,
        callee: getBoundedNodeText(callNode.expression, sourceFile, limits.maxUrlExpressionLength),
        bindingOrigin: fetchMatch.origin,
        hasRequestBody: methodInfo.hasRequestBody,
        confidence: confidenceInfo.confidence,
        confidenceReasons: confidenceInfo.confidenceReasons,
        location: getNodeLocation(sourceFile, callNode, filePath)
    };
};
