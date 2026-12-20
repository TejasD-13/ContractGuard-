import ts from "typescript";

import { getNodeLocation } from "../astParser.js";
import {
    getBoundedNodeText,
    getObjectLiteralPropertyInfo,
    getStaticStringValue,
    isAbsoluteHttpUrl,
    normalizeHttpMethod,
    unwrapExpression
} from "./astExpressionUtils.js";
import {
    analyzeUrlExpression,
    computeConfidence
} from "./urlExpressionAnalyzer.js";

const AXIOS_HELPER_METHODS = Object.freeze([
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "head",
    "options"
]);
const AXIOS_HELPER_METHOD_SET = new Set(AXIOS_HELPER_METHODS);
const BODY_HELPER_METHODS = new Set(["POST", "PUT", "PATCH"]);

const toClientType = (binding) => {
    if (binding.kind === "AXIOS_INSTANCE" || binding.clientType === "AXIOS_INSTANCE") {
        return "AXIOS_INSTANCE";
    }
    return "AXIOS";
};

const resolveAxiosCallee = (callNode, bindingContext) => {
    const callee = unwrapExpression(callNode.expression);

    // Direct call: axios(...), api(...), or destructured helper get(...)/request(...)
    if (ts.isIdentifier(callee)) {
        const binding = bindingContext.resolveBindingAtNode(callNode, callee.text);
        if (!binding) {
            return null;
        }

        if (
            binding.kind === "AXIOS" ||
            binding.kind === "AXIOS_NAMESPACE" ||
            binding.kind === "AXIOS_INSTANCE"
        ) {
            return {
                mode: "DIRECT_CALL",
                clientType: toClientType(binding),
                bindingOrigin: binding.origin,
                baseUrl: binding.baseUrl ?? null,
                isBaseUrlDynamic: Boolean(binding.isBaseUrlDynamic),
                defaultMethod: binding.defaultMethod ?? null,
                isDefaultMethodDynamic: Boolean(binding.isDefaultMethodDynamic)
            };
        }

        if (binding.kind === "AXIOS_METHOD_HELPER") {
            return {
                mode: "METHOD_HELPER",
                helperMethod: binding.method,
                clientType: binding.clientType,
                bindingOrigin: binding.origin,
                baseUrl: binding.baseUrl ?? null,
                isBaseUrlDynamic: Boolean(binding.isBaseUrlDynamic),
                defaultMethod: null,
                isDefaultMethodDynamic: false
            };
        }

        if (binding.kind === "AXIOS_REQUEST_HELPER") {
            return {
                mode: "REQUEST_CALL",
                clientType: binding.clientType,
                bindingOrigin: binding.origin,
                baseUrl: binding.baseUrl ?? null,
                isBaseUrlDynamic: Boolean(binding.isBaseUrlDynamic),
                defaultMethod: binding.defaultMethod ?? null,
                isDefaultMethodDynamic: Boolean(binding.isDefaultMethodDynamic)
            };
        }

        return null;
    }

    // Inline require("axios")(...)
    const directClient = bindingContext.resolveClientBindingAtNode(callNode, callee);
    if (
        directClient &&
        (directClient.kind === "AXIOS" ||
            directClient.kind === "AXIOS_NAMESPACE" ||
            directClient.kind === "AXIOS_INSTANCE")
    ) {
        return {
            mode: "DIRECT_CALL",
            clientType: toClientType(directClient),
            bindingOrigin: directClient.origin,
            baseUrl: directClient.baseUrl ?? null,
            isBaseUrlDynamic: Boolean(directClient.isBaseUrlDynamic),
            defaultMethod: directClient.defaultMethod ?? null,
            isDefaultMethodDynamic: Boolean(directClient.isDefaultMethodDynamic)
        };
    }

    // Member call: axios.get(...), api.post(...), axios.request(...), axios.create().get(...)
    if (ts.isPropertyAccessExpression(callee)) {
        const propName = callee.name.text;
        const receiverClient = bindingContext.resolveClientBindingAtNode(callNode, callee.expression);
        if (
            !receiverClient ||
            (receiverClient.kind !== "AXIOS" &&
                receiverClient.kind !== "AXIOS_NAMESPACE" &&
                receiverClient.kind !== "AXIOS_INSTANCE")
        ) {
            return null;
        }

        if (AXIOS_HELPER_METHOD_SET.has(propName)) {
            return {
                mode: "METHOD_HELPER",
                helperMethod: propName.toUpperCase(),
                clientType: toClientType(receiverClient),
                bindingOrigin: receiverClient.origin,
                baseUrl: receiverClient.baseUrl ?? null,
                isBaseUrlDynamic: Boolean(receiverClient.isBaseUrlDynamic),
                defaultMethod: null,
                isDefaultMethodDynamic: false
            };
        }

        if (propName === "request") {
            return {
                mode: "REQUEST_CALL",
                clientType: toClientType(receiverClient),
                bindingOrigin: receiverClient.origin,
                baseUrl: receiverClient.baseUrl ?? null,
                isBaseUrlDynamic: Boolean(receiverClient.isBaseUrlDynamic),
                defaultMethod: receiverClient.defaultMethod ?? null,
                isDefaultMethodDynamic: Boolean(receiverClient.isDefaultMethodDynamic)
            };
        }
    }

    return null;
};

const resolveEffectiveBaseUrl = (configNode, instanceMeta, resolveStringConst) => {
    let baseUrl = instanceMeta.baseUrl;
    let isBaseUrlDynamic = instanceMeta.isBaseUrlDynamic;

    if (!configNode) {
        return { baseUrl, isBaseUrlDynamic };
    }

    const expr = unwrapExpression(configNode);
    if (!ts.isObjectLiteralExpression(expr)) {
        return { baseUrl: null, isBaseUrlDynamic: true };
    }

    const baseUrlInfo = getObjectLiteralPropertyInfo(expr, "baseURL");
    if (baseUrlInfo.status === "SPREAD_MAY_OVERRIDE") {
        return { baseUrl: null, isBaseUrlDynamic: true };
    }

    if (baseUrlInfo.status === "FOUND") {
        const staticBase = getStaticStringValue(baseUrlInfo.node, resolveStringConst);
        if (staticBase !== null) {
            baseUrl = staticBase;
            isBaseUrlDynamic = false;
        } else {
            baseUrl = null;
            isBaseUrlDynamic = true;
        }
    }

    return { baseUrl, isBaseUrlDynamic };
};

const resolveConfigMethod = (configNode, instanceMeta, resolveStringConst) => {
    if (!configNode) {
        if (instanceMeta.defaultMethod) {
            return {
                httpMethod: instanceMeta.defaultMethod,
                methodSource: "INSTANCE_DEFAULT",
                isMethodDynamic: false,
                hasRequestBody: null
            };
        }
        if (instanceMeta.isDefaultMethodDynamic) {
            return {
                httpMethod: "UNKNOWN",
                methodSource: "DYNAMIC",
                isMethodDynamic: true,
                hasRequestBody: null
            };
        }
        return {
            httpMethod: "GET",
            methodSource: "DEFAULT_GET",
            isMethodDynamic: false,
            hasRequestBody: false
        };
    }

    const expr = unwrapExpression(configNode);
    if (!ts.isObjectLiteralExpression(expr)) {
        return {
            httpMethod: "UNKNOWN",
            methodSource: "DYNAMIC",
            isMethodDynamic: true,
            hasRequestBody: null
        };
    }

    const dataInfo = getObjectLiteralPropertyInfo(expr, "data");
    const hasRequestBody =
        dataInfo.status === "FOUND"
            ? true
            : dataInfo.status === "SPREAD_MAY_OVERRIDE"
                ? null
                : false;

    const methodInfo = getObjectLiteralPropertyInfo(expr, "method");
    if (methodInfo.status === "SPREAD_MAY_OVERRIDE") {
        return {
            httpMethod: "UNKNOWN",
            methodSource: "DYNAMIC",
            isMethodDynamic: true,
            hasRequestBody
        };
    }

    if (methodInfo.status === "FOUND") {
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
    }

    if (instanceMeta.defaultMethod) {
        return {
            httpMethod: instanceMeta.defaultMethod,
            methodSource: "INSTANCE_DEFAULT",
            isMethodDynamic: false,
            hasRequestBody
        };
    }

    if (instanceMeta.isDefaultMethodDynamic) {
        return {
            httpMethod: "UNKNOWN",
            methodSource: "DYNAMIC",
            isMethodDynamic: true,
            hasRequestBody
        };
    }

    return {
        httpMethod: "GET",
        methodSource: "DEFAULT_GET",
        isMethodDynamic: false,
        hasRequestBody
    };
};

export const extractAxiosCall = ({
    callNode,
    sourceFile,
    filePath,
    bindingContext,
    limits
}) => {
    const resolved = resolveAxiosCallee(callNode, bindingContext);
    if (!resolved) {
        return null;
    }

    const resolveStringConst = bindingContext.makeConstResolverAtNode(callNode);
    const args = callNode.arguments;

    let matchKind = "METHOD_HELPER";
    let urlNode = null;
    let urlOverrideStatus = "NONE";
    let configNode = null;
    let methodInfo;
    let hasRequestBody = null;

    if (resolved.mode === "METHOD_HELPER") {
        matchKind = "METHOD_HELPER";
        urlNode = args[0] || null;
        const isBodyHelper = BODY_HELPER_METHODS.has(resolved.helperMethod);
        configNode = isBodyHelper ? (args[2] || null) : (args[1] || null);
        hasRequestBody = isBodyHelper ? args.length >= 2 : null;

        methodInfo = {
            httpMethod: resolved.helperMethod,
            methodSource: "HELPER_NAME",
            isMethodDynamic: false
        };

        // Per-call config object can override url/method via explicit literal or spread.
        if (configNode) {
            const cfgExpr = unwrapExpression(configNode);
            if (ts.isObjectLiteralExpression(cfgExpr)) {
                const cfgMethod = getObjectLiteralPropertyInfo(cfgExpr, "method");
                if (cfgMethod.status === "SPREAD_MAY_OVERRIDE") {
                    methodInfo = {
                        httpMethod: "UNKNOWN",
                        methodSource: "DYNAMIC",
                        isMethodDynamic: true
                    };
                } else if (cfgMethod.status === "FOUND") {
                    const staticMethod = getStaticStringValue(cfgMethod.node, resolveStringConst);
                    const normalized = normalizeHttpMethod(staticMethod);
                    methodInfo = normalized
                        ? { httpMethod: normalized, methodSource: "CONFIG_LITERAL", isMethodDynamic: false }
                        : { httpMethod: "UNKNOWN", methodSource: "DYNAMIC", isMethodDynamic: true };
                }

                const cfgUrl = getObjectLiteralPropertyInfo(cfgExpr, "url");
                if (cfgUrl.status === "SPREAD_MAY_OVERRIDE") {
                    urlOverrideStatus = "SPREAD_MAY_OVERRIDE";
                } else if (cfgUrl.status === "FOUND") {
                    urlNode = cfgUrl.node;
                }
            } else {
                // Non-literal config variable could override url, method, or baseURL.
                methodInfo = {
                    httpMethod: "UNKNOWN",
                    methodSource: "DYNAMIC",
                    isMethodDynamic: true
                };
            }
        }
    } else {
        matchKind = "CONFIG_CALL";
        const firstArg = args[0] ? unwrapExpression(args[0]) : null;
        const secondArg = args[1] || null;

        if (!firstArg) {
            urlNode = null;
            configNode = null;
            methodInfo = resolveConfigMethod(null, resolved, resolveStringConst);
            hasRequestBody = methodInfo.hasRequestBody;
        } else if (ts.isObjectLiteralExpression(firstArg)) {
            configNode = firstArg;
            const urlProp = getObjectLiteralPropertyInfo(firstArg, "url");
            if (urlProp.status === "SPREAD_MAY_OVERRIDE") {
                urlOverrideStatus = "SPREAD_MAY_OVERRIDE";
                urlNode = firstArg;
            } else if (urlProp.status === "FOUND") {
                urlNode = urlProp.node;
            } else {
                urlNode = null;
            }
            methodInfo = resolveConfigMethod(configNode, resolved, resolveStringConst);
            hasRequestBody = methodInfo.hasRequestBody;
        } else if (secondArg) {
            urlNode = firstArg;
            configNode = secondArg;
            const cfgExpr = unwrapExpression(secondArg);
            if (ts.isObjectLiteralExpression(cfgExpr)) {
                const urlProp = getObjectLiteralPropertyInfo(cfgExpr, "url");
                if (urlProp.status === "SPREAD_MAY_OVERRIDE") {
                    urlOverrideStatus = "SPREAD_MAY_OVERRIDE";
                } else if (urlProp.status === "FOUND") {
                    urlNode = urlProp.node;
                }
            }
            methodInfo = resolveConfigMethod(configNode, resolved, resolveStringConst);
            hasRequestBody = methodInfo.hasRequestBody;
        } else {
            // Single non-object argument: could be a URL string/expr or an opaque config object.
            const staticCandidate = getStaticStringValue(firstArg, resolveStringConst);
            const looksLikeUrlExpr =
                staticCandidate !== null ||
                ts.isTemplateExpression(firstArg) ||
                (ts.isBinaryExpression(firstArg) && firstArg.operatorToken.kind === ts.SyntaxKind.PlusToken);

            if (looksLikeUrlExpr) {
                urlNode = firstArg;
                configNode = null;
                methodInfo = resolveConfigMethod(null, resolved, resolveStringConst);
                hasRequestBody = methodInfo.hasRequestBody;
            } else {
                // Opaque variable: could be either a URL string or an Axios config object.
                urlNode = firstArg;
                configNode = firstArg;
                methodInfo = resolveConfigMethod(firstArg, resolved, resolveStringConst);
                hasRequestBody = methodInfo.hasRequestBody;
            }
        }
    }

    const effectiveBase = resolveEffectiveBaseUrl(configNode, resolved, resolveStringConst);

    const urlInfo =
        urlOverrideStatus === "SPREAD_MAY_OVERRIDE"
            ? {
                  urlExpression: getBoundedNodeText(
                      configNode || urlNode,
                      sourceFile,
                      limits.maxUrlExpressionLength
                  ),
                  staticUrl: null,
                  urlTemplate: null,
                  urlKind: "DYNAMIC",
                  isUrlDynamic: true,
                  interpolations: [],
                  baseUrl: effectiveBase.baseUrl,
                  resolvedUrl: null
              }
            : analyzeUrlExpression(urlNode, sourceFile, {
                  maxUrlExpressionLength: limits.maxUrlExpressionLength,
                  maxInterpolations: limits.maxInterpolations,
                  resolveStringConst,
                  baseUrl: effectiveBase.baseUrl,
                  isBaseUrlDynamic: effectiveBase.isBaseUrlDynamic
              });

    const candidateUrl = urlInfo.staticUrl || urlInfo.urlTemplate || "";
    const urlIgnoresBaseUrl = isAbsoluteHttpUrl(candidateUrl);

    const confidenceInfo = computeConfidence({
        urlKind: urlInfo.urlKind,
        isMethodDynamic: methodInfo.isMethodDynamic,
        httpMethod: methodInfo.httpMethod,
        isBaseUrlDynamic: effectiveBase.isBaseUrlDynamic && !urlIgnoresBaseUrl
    });

    if (urlOverrideStatus === "SPREAD_MAY_OVERRIDE") {
        confidenceInfo.confidenceReasons.push(
            "Config spread may override endpoint URL at runtime"
        );
    }

    return {
        clientType: resolved.clientType,
        matchKind,
        httpMethod: methodInfo.httpMethod,
        methodSource: methodInfo.methodSource,
        isMethodDynamic: methodInfo.isMethodDynamic,
        urlExpression: urlInfo.urlExpression,
        staticUrl: urlInfo.staticUrl,
        urlTemplate: urlInfo.urlTemplate,
        urlKind: urlInfo.urlKind,
        isUrlDynamic: urlInfo.isUrlDynamic,
        interpolations: urlInfo.interpolations,
        baseUrl: urlInfo.baseUrl,
        resolvedUrl: urlInfo.resolvedUrl,
        callee: getBoundedNodeText(callNode.expression, sourceFile, limits.maxUrlExpressionLength),
        bindingOrigin: resolved.bindingOrigin,
        hasRequestBody,
        confidence: confidenceInfo.confidence,
        confidenceReasons: confidenceInfo.confidenceReasons,
        location: getNodeLocation(sourceFile, callNode, filePath)
    };
};
