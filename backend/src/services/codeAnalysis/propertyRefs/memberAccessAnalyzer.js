import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import {
    getBoundedNodeText,
    getStaticStringValue,
    unwrapExpression
} from "../apiCalls/astExpressionUtils.js";

export const AXIOS_ENVELOPE_PROPERTIES = Object.freeze([
    "status",
    "statusText",
    "headers",
    "config",
    "request"
]);
const AXIOS_ENVELOPE_PROPERTY_SET = new Set(AXIOS_ENVELOPE_PROPERTIES);

export const FETCH_RESPONSE_PROPERTIES = Object.freeze([
    "ok",
    "status",
    "statusText",
    "headers",
    "redirected",
    "type",
    "url",
    "body",
    "bodyUsed",
    "json",
    "text",
    "blob",
    "arrayBuffer",
    "formData",
    "clone"
]);
const FETCH_RESPONSE_PROPERTY_SET = new Set(FETCH_RESPONSE_PROPERTIES);

export const ARRAY_ITERATION_METHODS = Object.freeze([
    "map",
    "filter",
    "forEach",
    "find",
    "findIndex",
    "some",
    "every",
    "flatMap",
    "reduce",
    "reduceRight"
]);
const ARRAY_ITERATION_METHOD_SET = new Set(ARRAY_ITERATION_METHODS);

export const BUILT_IN_METHODS = Object.freeze([
    ...ARRAY_ITERATION_METHODS,
    "slice",
    "concat",
    "includes",
    "indexOf",
    "lastIndexOf",
    "join",
    "keys",
    "values",
    "entries",
    "sort",
    "reverse",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "then",
    "catch",
    "finally",
    "json",
    "text",
    "blob",
    "arrayBuffer",
    "clone"
]);
const BUILT_IN_METHOD_SET = new Set(BUILT_IN_METHODS);

export const isAxiosEnvelopeProperty = (name) => AXIOS_ENVELOPE_PROPERTY_SET.has(name);
export const isFetchResponseProperty = (name) => FETCH_RESPONSE_PROPERTY_SET.has(name);
export const isArrayIterationMethod = (name) => ARRAY_ITERATION_METHOD_SET.has(name);
export const isBuiltInMethod = (name) => BUILT_IN_METHOD_SET.has(name);

const isMemberAccessNode = (node) => {
    return Boolean(node && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)));
};

const getUnwrappedParent = (node) => {
    let current = node;
    while (current?.parent) {
        const parent = current.parent;
        if (
            ts.isParenthesizedExpression(parent) ||
            ts.isAsExpression(parent) ||
            ts.isNonNullExpression(parent) ||
            ts.isTypeAssertionExpression(parent) ||
            (typeof ts.isSatisfiesExpression === "function" && ts.isSatisfiesExpression(parent))
        ) {
            current = parent;
            continue;
        }
        return { parent, child: current };
    }
    return { parent: null, child: current };
};

/**
 * Returns true only for the outermost PropertyAccessExpression / ElementAccessExpression
 * in a chain so `product.details.price` emits once instead of duplicating `product.details`.
 */
export const isOutermostMemberAccess = (node) => {
    if (!isMemberAccessNode(node)) {
        return false;
    }

    const { parent, child } = getUnwrappedParent(node);
    if (isMemberAccessNode(parent) && parent.expression === child) {
        return false;
    }

    return true;
};

/**
 * Distinguishes property reads from assignment/update/delete writes.
 */
export const classifyMemberUsage = (node) => {
    const { parent, child } = getUnwrappedParent(node);
    if (!parent) {
        return "READ";
    }

    if (ts.isBinaryExpression(parent) && parent.left === child) {
        const kind = parent.operatorToken.kind;
        if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) {
            return "WRITE";
        }
    }

    if (
        (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
            parent.operator === ts.SyntaxKind.MinusMinusToken) &&
        parent.operand === child
    ) {
        return "WRITE";
    }

    if (ts.isDeleteExpression(parent) && parent.expression === child) {
        return "WRITE";
    }

    return "READ";
};

export const isDirectCallReceiver = (node) => {
    const { parent, child } = getUnwrappedParent(node);
    return Boolean(parent && ts.isCallExpression(parent) && parent.expression === child);
};

export const formatPropertyPaths = (segments) => {
    if (!Array.isArray(segments) || segments.length === 0) {
        return {
            propertyPath: "",
            normalizedPath: "",
            leafProperty: null
        };
    }

    let propertyPath = "";
    let normalizedPath = "";

    for (const seg of segments) {
        if (seg.kind === "ARRAY_ELEMENT") {
            const bracket = seg.index !== null && seg.index !== undefined ? `[${seg.index}]` : "[]";
            const optPrefix = seg.optional && propertyPath ? "?." : "";
            propertyPath += `${optPrefix}${bracket}`;
            normalizedPath += bracket;
            continue;
        }

        if (seg.kind === "DYNAMIC_KEY") {
            const keyLabel = seg.placeholder || "[dynamic]";
            const optPrefix = seg.optional && propertyPath ? "?." : "";
            propertyPath += `${optPrefix}${keyLabel}`;
            normalizedPath += keyLabel;
            continue;
        }

        if (seg.kind === "REST") {
            const optPrefix = propertyPath ? "." : "";
            propertyPath += `${optPrefix}...`;
            normalizedPath += `${optPrefix}...`;
            continue;
        }

        if (seg.optional) {
            propertyPath += propertyPath ? `?.${seg.name}` : seg.name;
        } else {
            propertyPath += propertyPath ? `.${seg.name}` : seg.name;
        }

        normalizedPath += normalizedPath ? `.${seg.name}` : seg.name;
    }

    const last = segments[segments.length - 1];
    const leafProperty = last?.kind === "PROPERTY" ? last.name : null;

    return {
        propertyPath,
        normalizedPath,
        leafProperty
    };
};

const createDynamicPlaceholder = (exprNode) => {
    const inner = unwrapExpression(exprNode);
    if (inner && ts.isIdentifier(inner) && inner.text.length > 0) {
        return `[${inner.text}]`;
    }
    return "[dynamic]";
};

/**
 * Unwraps a chained dot / optional-chain / element-access expression into
 * its root expression and structured segment list.
 */
export const unwrapMemberChain = (node, sourceFile, options = {}) => {
    const maxPathDepth = options.maxPathDepth ?? CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH;
    const maxExpressionLength = options.maxExpressionLength ?? CODE_ANALYSIS_LIMITS.MAX_EXPRESSION_TEXT_LENGTH;
    const resolveStringConst = options.resolveStringConst;

    const rawSegments = [];
    let current = unwrapExpression(node);
    let hasOptionalChaining = false;
    let isDynamicKey = false;
    let isArrayElement = false;
    let hasElementAccess = false;
    let pathTruncated = false;

    while (current && isMemberAccessNode(current)) {
        const optional = Boolean(current.questionDotToken);
        if (optional) {
            hasOptionalChaining = true;
        }

        if (ts.isPropertyAccessExpression(current)) {
            rawSegments.push({
                kind: "PROPERTY",
                name: current.name.text,
                keyExpression: null,
                placeholder: null,
                index: null,
                optional,
                access: "DOT"
            });
            current = unwrapExpression(current.expression);
            continue;
        }

        // ElementAccessExpression
        hasElementAccess = true;
        const argExpr = unwrapExpression(current.argumentExpression);

        if (argExpr && ts.isNumericLiteral(argExpr)) {
            const index = Number.parseInt(argExpr.text, 10);
            isArrayElement = true;
            rawSegments.push({
                kind: "ARRAY_ELEMENT",
                name: null,
                keyExpression: null,
                placeholder: `[${index}]`,
                index: Number.isFinite(index) ? index : null,
                optional,
                access: "ELEMENT_STATIC"
            });
        } else {
            const staticKey = getStaticStringValue(argExpr, resolveStringConst);
            if (staticKey !== null) {
                rawSegments.push({
                    kind: "PROPERTY",
                    name: staticKey,
                    keyExpression: null,
                    placeholder: null,
                    index: null,
                    optional,
                    access: "ELEMENT_STATIC"
                });
            } else {
                isDynamicKey = true;
                rawSegments.push({
                    kind: "DYNAMIC_KEY",
                    name: null,
                    keyExpression: getBoundedNodeText(argExpr, sourceFile, maxExpressionLength),
                    placeholder: createDynamicPlaceholder(argExpr),
                    index: null,
                    optional,
                    access: "ELEMENT_DYNAMIC"
                });
            }
        }

        current = unwrapExpression(current.expression);
    }

    rawSegments.reverse();

    let segments = rawSegments;
    if (segments.length > maxPathDepth) {
        segments = segments.slice(0, maxPathDepth);
        pathTruncated = true;
    }

    let accessKind = "PROPERTY_ACCESS";
    if (hasOptionalChaining) {
        accessKind = "OPTIONAL_CHAIN";
    } else if (hasElementAccess) {
        accessKind = "ELEMENT_ACCESS";
    }

    return {
        rootExpr: current,
        segments,
        hasOptionalChaining,
        isDynamicKey,
        isArrayElement,
        accessKind,
        pathTruncated
    };
};
