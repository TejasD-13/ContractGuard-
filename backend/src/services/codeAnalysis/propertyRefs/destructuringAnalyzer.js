import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import {
    getBoundedNodeText,
    getStaticStringValue,
    unwrapExpression
} from "../apiCalls/astExpressionUtils.js";
import {
    formatPropertyPaths,
    isAxiosEnvelopeProperty
} from "./memberAccessAnalyzer.js";

const resolveBindingElementKey = (element, sourceFile, resolveStringConst, maxExpressionLength) => {
    const keyNode = element.propertyName || element.name;

    if (ts.isIdentifier(keyNode)) {
        return {
            isDynamic: false,
            name: keyNode.text,
            keyExpression: null,
            placeholder: null
        };
    }

    if (ts.isStringLiteral(keyNode) || ts.isNoSubstitutionTemplateLiteral(keyNode)) {
        return {
            isDynamic: false,
            name: keyNode.text,
            keyExpression: null,
            placeholder: null
        };
    }

    if (ts.isNumericLiteral(keyNode)) {
        return {
            isDynamic: false,
            name: keyNode.text,
            keyExpression: null,
            placeholder: null
        };
    }

    if (ts.isComputedPropertyName(keyNode)) {
        const inner = unwrapExpression(keyNode.expression);
        const staticKey = getStaticStringValue(inner, resolveStringConst);
        if (staticKey !== null) {
            return {
                isDynamic: false,
                name: staticKey,
                keyExpression: null,
                placeholder: null
            };
        }

        const placeholder =
            inner && ts.isIdentifier(inner) && inner.text.length > 0
                ? `[${inner.text}]`
                : "[dynamic]";

        return {
            isDynamic: true,
            name: null,
            keyExpression: getBoundedNodeText(inner, sourceFile, maxExpressionLength),
            placeholder
        };
    }

    return {
        isDynamic: true,
        name: null,
        keyExpression: getBoundedNodeText(keyNode, sourceFile, maxExpressionLength),
        placeholder: "[dynamic]"
    };
};

/**
 * Analyzes an ObjectBindingPattern or ArrayBindingPattern rooted at a tracked
 * API response binding, producing leaf/rest reference descriptors and derived
 * bindings for nested objects, renamed aliases, rest objects, and array elements.
 */
export const analyzeDestructuringPattern = (patternNode, baseContext, sourceFile, options = {}) => {
    const maxPathDepth = options.maxPathDepth ?? CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH;
    const maxExpressionLength = options.maxExpressionLength ?? CODE_ANALYSIS_LIMITS.MAX_EXPRESSION_TEXT_LENGTH;
    const resolveStringConst = options.resolveStringConst;
    const skipEnvelopeDataKey = Boolean(baseContext.isAxiosResponseEnvelope);

    const findings = [];
    const derivedBindings = [];

    const walkPattern = (pattern, prefixSegments, depth, isEnvelopeLevel) => {
        if (!pattern || depth > maxPathDepth) {
            return;
        }

        if (ts.isObjectBindingPattern(pattern)) {
            for (const element of pattern.elements) {
                const hasDefaultValue = Boolean(element.initializer);

                // Rest destructuring: const { id, ...rest } = product
                if (element.dotDotDotToken) {
                    if (isEnvelopeLevel) {
                        continue;
                    }

                    const restSegments = [
                        ...prefixSegments,
                        {
                            kind: "REST",
                            name: null,
                            keyExpression: null,
                            placeholder: "...",
                            index: null,
                            optional: false,
                            access: "DESTRUCTURING"
                        }
                    ].slice(0, maxPathDepth);

                    const { propertyPath, normalizedPath } = formatPropertyPaths(restSegments);
                    const localName = ts.isIdentifier(element.name) ? element.name.text : null;

                    findings.push({
                        node: element,
                        accessKind: "REST_DESTRUCTURING",
                        segments: restSegments,
                        propertyPath,
                        normalizedPath,
                        leafProperty: null,
                        localAlias: localName,
                        hasDefaultValue: false,
                        isDynamicKey: restSegments.some((s) => s.kind === "DYNAMIC_KEY"),
                        isArrayElement: restSegments.some((s) => s.kind === "ARRAY_ELEMENT"),
                        hasOptionalChaining: restSegments.some((s) => s.optional)
                    });

                    if (localName) {
                        derivedBindings.push({
                            localName,
                            isRest: true,
                            isAxiosData: false,
                            prefixSegments: [...prefixSegments]
                        });
                    }
                    continue;
                }

                const keyInfo = resolveBindingElementKey(
                    element,
                    sourceFile,
                    resolveStringConst,
                    maxExpressionLength
                );

                // Axios response envelope level: `{ data }` unwraps into response body;
                // `{ status, headers, statusText, config, request }` are ignored.
                if (isEnvelopeLevel) {
                    if (!keyInfo.isDynamic && keyInfo.name === "data") {
                        if (ts.isIdentifier(element.name)) {
                            derivedBindings.push({
                                localName: element.name.text,
                                isRest: false,
                                isAxiosData: true,
                                prefixSegments: []
                            });
                        } else {
                            walkPattern(element.name, [], depth, false);
                        }
                        continue;
                    }

                    if (!keyInfo.isDynamic && isAxiosEnvelopeProperty(keyInfo.name)) {
                        continue;
                    }

                    // Unknown top-level Axios response property: ignore conservatively.
                    continue;
                }

                const segment = keyInfo.isDynamic
                    ? {
                          kind: "DYNAMIC_KEY",
                          name: null,
                          keyExpression: keyInfo.keyExpression,
                          placeholder: keyInfo.placeholder,
                          index: null,
                          optional: false,
                          access: "DESTRUCTURING"
                      }
                    : {
                          kind: "PROPERTY",
                          name: keyInfo.name,
                          keyExpression: null,
                          placeholder: null,
                          index: null,
                          optional: false,
                          access: "DESTRUCTURING"
                      };

                const nextSegments = [...prefixSegments, segment];
                if (nextSegments.length > maxPathDepth) {
                    continue;
                }

                if (ts.isObjectBindingPattern(element.name) || ts.isArrayBindingPattern(element.name)) {
                    walkPattern(element.name, nextSegments, depth + 1, false);
                    continue;
                }

                const localName = ts.isIdentifier(element.name) ? element.name.text : null;
                const localAlias =
                    localName && element.propertyName && localName !== keyInfo.name
                        ? localName
                        : null;

                const { propertyPath, normalizedPath, leafProperty } = formatPropertyPaths(nextSegments);

                findings.push({
                    node: element,
                    accessKind: "DESTRUCTURING",
                    segments: nextSegments,
                    propertyPath,
                    normalizedPath,
                    leafProperty,
                    localAlias,
                    hasDefaultValue,
                    isDynamicKey: nextSegments.some((s) => s.kind === "DYNAMIC_KEY"),
                    isArrayElement: nextSegments.some((s) => s.kind === "ARRAY_ELEMENT"),
                    hasOptionalChaining: nextSegments.some((s) => s.optional)
                });

                if (localName) {
                    derivedBindings.push({
                        localName,
                        isRest: false,
                        isAxiosData: false,
                        prefixSegments: nextSegments
                    });
                }
            }
            return;
        }

        if (ts.isArrayBindingPattern(pattern)) {
            if (isEnvelopeLevel) {
                return;
            }

            for (let i = 0; i < pattern.elements.length; i += 1) {
                const element = pattern.elements[i];
                if (ts.isOmittedExpression(element)) {
                    continue;
                }

                if (element.dotDotDotToken) {
                    if (ts.isIdentifier(element.name)) {
                        derivedBindings.push({
                            localName: element.name.text,
                            isRest: true,
                            isAxiosData: false,
                            prefixSegments: [...prefixSegments]
                        });
                    }
                    continue;
                }

                const arraySeg = {
                    kind: "ARRAY_ELEMENT",
                    name: null,
                    keyExpression: null,
                    placeholder: `[${i}]`,
                    index: i,
                    optional: false,
                    access: "DESTRUCTURING"
                };

                const nextSegments = [...prefixSegments, arraySeg];
                if (nextSegments.length > maxPathDepth) {
                    continue;
                }

                if (ts.isObjectBindingPattern(element.name) || ts.isArrayBindingPattern(element.name)) {
                    walkPattern(element.name, nextSegments, depth + 1, false);
                    continue;
                }

                if (ts.isIdentifier(element.name)) {
                    derivedBindings.push({
                        localName: element.name.text,
                        isRest: false,
                        isAxiosData: false,
                        isArrayElementBinding: true,
                        prefixSegments: nextSegments
                    });
                }
            }
        }
    };

    walkPattern(patternNode, baseContext.prefixSegments || [], 0, skipEnvelopeDataKey);

    return {
        findings,
        derivedBindings
    };
};
