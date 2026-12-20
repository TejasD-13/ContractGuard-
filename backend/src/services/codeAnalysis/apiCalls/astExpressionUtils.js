import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { CodeAnalysisError } from "../astParserError.js";

const VALID_HTTP_METHODS = Object.freeze([
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS"
]);

const VALID_HTTP_METHOD_SET = new Set(VALID_HTTP_METHODS);

const MAX_UNWRAP_DEPTH = 32;

export const resolvePositiveLimit = (value, defaultLimit, maxAllowed, name, filePath) => {
    if (value === undefined) {
        return defaultLimit;
    }

    if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        !Number.isFinite(value) ||
        value <= 0
    ) {
        throw new CodeAnalysisError(
            "INVALID_LIMIT",
            `${name} must be a positive finite integer`,
            { filePath, details: { name, value } }
        );
    }

    if (value > maxAllowed) {
        throw new CodeAnalysisError(
            "INVALID_LIMIT",
            `${name} cannot exceed configured maximum of ${maxAllowed}`,
            { filePath, details: { name, value, maxAllowed } }
        );
    }

    return value;
};

export const unwrapExpression = (node) => {
    let current = node;
    let depth = 0;

    while (current && depth < MAX_UNWRAP_DEPTH) {
        if (
            ts.isParenthesizedExpression(current) ||
            ts.isAsExpression(current) ||
            ts.isNonNullExpression(current) ||
            ts.isTypeAssertionExpression(current) ||
            (typeof ts.isSatisfiesExpression === "function" && ts.isSatisfiesExpression(current))
        ) {
            current = current.expression;
            depth += 1;
            continue;
        }
        break;
    }

    return current;
};

export const getBoundedNodeText = (node, sourceFile, maxLength = CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH) => {
    if (!node || !sourceFile) {
        return "";
    }

    const rawText = node.getText(sourceFile).trim();
    if (rawText.length <= maxLength) {
        return rawText;
    }

    return `${rawText.slice(0, maxLength - 3)}...`;
};

export const getPropertyNameText = (nameNode) => {
    if (!nameNode) {
        return null;
    }

    if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
        return nameNode.text;
    }

    if (ts.isComputedPropertyName(nameNode)) {
        const inner = unwrapExpression(nameNode.expression);
        if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
            return inner.text;
        }
        return null;
    }

    return null;
};

/**
 * Inspects an ObjectLiteralExpression using JavaScript last-write-wins order.
 * Distinguishes explicit properties, missing properties, and properties that
 * could be overridden by a subsequent SpreadAssignment or computed property.
 */
export const getObjectLiteralPropertyInfo = (objectLiteral, propertyName) => {
    if (!objectLiteral || !ts.isObjectLiteralExpression(objectLiteral)) {
        return { status: "MISSING", node: null };
    }

    let status = "MISSING";
    let valueNode = null;

    for (const property of objectLiteral.properties) {
        if (ts.isSpreadAssignment(property)) {
            status = "SPREAD_MAY_OVERRIDE";
            valueNode = null;
            continue;
        }

        if (ts.isComputedPropertyName(property.name)) {
            const resolvedKey = getPropertyNameText(property.name);
            if (resolvedKey === null) {
                // Unknown computed key may overwrite target property at runtime.
                status = "SPREAD_MAY_OVERRIDE";
                valueNode = null;
                continue;
            }
            if (resolvedKey === propertyName) {
                if (ts.isPropertyAssignment(property)) {
                    status = "FOUND";
                    valueNode = property.initializer;
                } else {
                    status = "FOUND";
                    valueNode = null;
                }
            }
            continue;
        }

        const key = getPropertyNameText(property.name);
        if (key !== propertyName) {
            continue;
        }

        if (ts.isPropertyAssignment(property)) {
            status = "FOUND";
            valueNode = property.initializer;
        } else if (ts.isShorthandPropertyAssignment(property)) {
            status = "FOUND";
            valueNode = property.name;
        } else {
            status = "FOUND";
            valueNode = null;
        }
    }

    return { status, node: valueNode };
};

export const normalizeHttpMethod = (rawValue) => {
    if (typeof rawValue !== "string") {
        return null;
    }

    const upper = rawValue.trim().toUpperCase();
    return VALID_HTTP_METHOD_SET.has(upper) ? upper : null;
};

export const isValidHttpMethod = (method) => {
    return typeof method === "string" && VALID_HTTP_METHOD_SET.has(method.toUpperCase());
};

export const getStaticStringValue = (node, resolveStringConst, depth = 0) => {
    if (!node || depth > 8) {
        return null;
    }

    const expr = unwrapExpression(node);

    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        return expr.text;
    }

    if (ts.isIdentifier(expr) && typeof resolveStringConst === "function") {
        const value = resolveStringConst(expr);
        return typeof value === "string" ? value : null;
    }

    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const left = getStaticStringValue(expr.left, resolveStringConst, depth + 1);
        const right = getStaticStringValue(expr.right, resolveStringConst, depth + 1);
        if (left !== null && right !== null) {
            return left + right;
        }
        return null;
    }

    if (ts.isTemplateExpression(expr)) {
        let result = expr.head.text;
        for (const span of expr.templateSpans) {
            const part = getStaticStringValue(span.expression, resolveStringConst, depth + 1);
            if (part === null) {
                return null;
            }
            result += part + span.literal.text;
        }
        return result;
    }

    return null;
};

export const isRequireCallForModule = (node, moduleName) => {
    const expr = unwrapExpression(node);
    if (!expr || !ts.isCallExpression(expr)) {
        return false;
    }

    const callee = unwrapExpression(expr.expression);
    if (!ts.isIdentifier(callee) || callee.text !== "require") {
        return false;
    }

    if (expr.arguments.length !== 1) {
        return false;
    }

    const firstArg = unwrapExpression(expr.arguments[0]);
    return (
        (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) &&
        firstArg.text === moduleName
    );
};

export const isGlobalObjectName = (name) => {
    return name === "globalThis" || name === "window" || name === "self";
};

export const isAbsoluteHttpUrl = (value) => {
    if (typeof value !== "string") {
        return false;
    }

    const lower = value.toLowerCase();
    return (
        lower.startsWith("http://") ||
        lower.startsWith("https://") ||
        lower.startsWith("//")
    );
};
