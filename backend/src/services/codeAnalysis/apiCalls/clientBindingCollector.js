import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { traverseAst } from "../astTraverser.js";
import {
    getObjectLiteralPropertyInfo,
    getStaticStringValue,
    isGlobalObjectName,
    isRequireCallForModule,
    normalizeHttpMethod,
    unwrapExpression
} from "./astExpressionUtils.js";

const AXIOS_MODULE_NAME = "axios";
const AXIOS_HELPER_METHODS = new Set([
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "head",
    "options"
]);

const createScope = (parent, isFunctionScope) => ({
    parent,
    isFunctionScope,
    bindings: new Map()
});

const getNearestFunctionScope = (scope) => {
    let current = scope;
    while (current && !current.isFunctionScope) {
        current = current.parent;
    }
    return current || scope;
};

const isScopeBoundary = (node) => {
    return (
        ts.isSourceFile(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isBlock(node) ||
        ts.isCatchClause(node) ||
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node)
    );
};

const isFunctionScopeNode = (node) => {
    return (
        ts.isSourceFile(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
    );
};

const lookupInScope = (scope, name) => {
    let current = scope;
    while (current) {
        if (current.bindings.has(name)) {
            return current.bindings.get(name);
        }
        current = current.parent;
    }
    return null;
};

const collectBindingPatternIdentifiers = (nameNode, out = []) => {
    if (!nameNode) {
        return out;
    }

    if (ts.isIdentifier(nameNode)) {
        out.push(nameNode.text);
        return out;
    }

    if (ts.isObjectBindingPattern(nameNode)) {
        for (const element of nameNode.elements) {
            collectBindingPatternIdentifiers(element.name, out);
        }
        return out;
    }

    if (ts.isArrayBindingPattern(nameNode)) {
        for (const element of nameNode.elements) {
            if (ts.isBindingElement(element)) {
                collectBindingPatternIdentifiers(element.name, out);
            }
        }
    }

    return out;
};

const collectAssignmentTargetIdentifiers = (node, out = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr) {
        return out;
    }

    if (ts.isIdentifier(expr)) {
        out.add(expr.text);
        return out;
    }

    if (ts.isObjectLiteralExpression(expr)) {
        for (const prop of expr.properties) {
            if (ts.isShorthandPropertyAssignment(prop)) {
                out.add(prop.name.text);
            } else if (ts.isPropertyAssignment(prop)) {
                collectAssignmentTargetIdentifiers(prop.initializer, out);
            } else if (ts.isSpreadAssignment(prop)) {
                collectAssignmentTargetIdentifiers(prop.expression, out);
            }
        }
        return out;
    }

    if (ts.isArrayLiteralExpression(expr)) {
        for (const element of expr.elements) {
            if (ts.isSpreadElement(element)) {
                collectAssignmentTargetIdentifiers(element.expression, out);
            } else {
                collectAssignmentTargetIdentifiers(element, out);
            }
        }
    }

    return out;
};

export const extractAxiosConfigMetadata = (configNode, resolveStringConst) => {
    if (!configNode) {
        return {
            baseUrl: null,
            isBaseUrlDynamic: false,
            defaultMethod: null,
            isDefaultMethodDynamic: false
        };
    }

    const expr = unwrapExpression(configNode);
    if (!ts.isObjectLiteralExpression(expr)) {
        return {
            baseUrl: null,
            isBaseUrlDynamic: true,
            defaultMethod: null,
            isDefaultMethodDynamic: true
        };
    }

    const baseUrlProp = getObjectLiteralPropertyInfo(expr, "baseURL");
    let baseUrl = null;
    let isBaseUrlDynamic = false;

    if (baseUrlProp.status === "SPREAD_MAY_OVERRIDE") {
        isBaseUrlDynamic = true;
    } else if (baseUrlProp.status === "FOUND") {
        const staticBase = getStaticStringValue(baseUrlProp.node, resolveStringConst);
        if (staticBase !== null) {
            baseUrl = staticBase;
        } else {
            isBaseUrlDynamic = true;
        }
    }

    const methodProp = getObjectLiteralPropertyInfo(expr, "method");
    let defaultMethod = null;
    let isDefaultMethodDynamic = false;

    if (methodProp.status === "SPREAD_MAY_OVERRIDE") {
        isDefaultMethodDynamic = true;
    } else if (methodProp.status === "FOUND") {
        const staticMethod = getStaticStringValue(methodProp.node, resolveStringConst);
        const normalized = normalizeHttpMethod(staticMethod);
        if (normalized) {
            defaultMethod = normalized;
        } else {
            isDefaultMethodDynamic = true;
        }
    }

    return {
        baseUrl,
        isBaseUrlDynamic,
        defaultMethod,
        isDefaultMethodDynamic
    };
};

const isAxiosDefaultRequire = (node) => {
    const expr = unwrapExpression(node);
    if (isRequireCallForModule(expr, AXIOS_MODULE_NAME)) {
        return true;
    }

    if (
        expr &&
        ts.isPropertyAccessExpression(expr) &&
        expr.name.text === "default" &&
        isRequireCallForModule(expr.expression, AXIOS_MODULE_NAME)
    ) {
        return true;
    }

    return false;
};

export const collectClientBindings = (sourceFile, options = {}) => {
    const filePath = options.filePath;
    const maxConstBindings = options.maxConstBindings ?? CODE_ANALYSIS_LIMITS.MAX_CONST_BINDINGS_PER_FILE;
    const maxAstDepth = options.maxAstDepth ?? CODE_ANALYSIS_LIMITS.MAX_AST_DEPTH;
    const maxAstNodes = options.maxAstNodes ?? CODE_ANALYSIS_LIMITS.MAX_AST_NODES_PER_FILE;
    const signal = options.signal;

    const scopeByNode = new WeakMap();
    const reassignedNames = new Set();
    let constBindingCount = 0;
    let axiosInstanceCount = 0;

    // Pre-pass: gather lexical scopes and identifiers that are mutated/reassigned anywhere.
    const buildScope = (node, parentScope) => {
        if (isScopeBoundary(node)) {
            const scope = createScope(parentScope, isFunctionScopeNode(node));
            scopeByNode.set(node, scope);
            return scope;
        }
        return parentScope;
    };

    const getEnclosingScope = (node) => {
        let current = node;
        while (current) {
            if (scopeByNode.has(current)) {
                return scopeByNode.get(current);
            }
            current = current.parent;
        }
        return scopeByNode.get(sourceFile);
    };

    const resolveConstInScope = (scope) => (identNode) => {
        if (!identNode || !ts.isIdentifier(identNode)) {
            return null;
        }
        const binding = lookupInScope(scope, identNode.text);
        if (binding?.kind === "STRING_CONST") {
            return binding.value;
        }
        return null;
    };

    const bindName = (scope, name, bindingInfo, isVarDeclaration = false) => {
        const targetScope = isVarDeclaration ? getNearestFunctionScope(scope) : scope;
        targetScope.bindings.set(name, bindingInfo);
    };

    const resolveClientBinding = (node, scope) => {
        const expr = unwrapExpression(node);
        if (!expr) {
            return null;
        }

        if (isAxiosDefaultRequire(expr)) {
            return { kind: "AXIOS", origin: "AXIOS_REQUIRE" };
        }

        if (ts.isIdentifier(expr)) {
            if (expr.text === "fetch" && !lookupInScope(scope, "fetch")) {
                return { kind: "FETCH", origin: "GLOBAL_FETCH" };
            }
            const existing = lookupInScope(scope, expr.text);
            if (!existing || existing.kind === "UNKNOWN" || existing.kind === "STRING_CONST") {
                return null;
            }
            return existing;
        }

        if (ts.isPropertyAccessExpression(expr)) {
            const propName = expr.name.text;
            const receiver = unwrapExpression(expr.expression);

            if (ts.isIdentifier(receiver) && isGlobalObjectName(receiver.text) && propName === "fetch") {
                if (!lookupInScope(scope, receiver.text)) {
                    return { kind: "FETCH", origin: "GLOBAL_FETCH" };
                }
                return null;
            }

            if (ts.isIdentifier(receiver) && propName === "default") {
                const receiverBinding = lookupInScope(scope, receiver.text);
                if (receiverBinding?.kind === "AXIOS_NAMESPACE") {
                    return { kind: "AXIOS", origin: receiverBinding.origin };
                }
            }
        }

        if (ts.isCallExpression(expr)) {
            const callee = unwrapExpression(expr.expression);
            const resolveConst = resolveConstInScope(scope);

            // axios.create(...) or axiosNs.create(...) or api.create(...)
            if (ts.isPropertyAccessExpression(callee) && callee.name.text === "create") {
                const receiverBinding = resolveClientBinding(callee.expression, scope);
                if (
                    receiverBinding &&
                    (receiverBinding.kind === "AXIOS" || receiverBinding.kind === "AXIOS_NAMESPACE")
                ) {
                    const meta = extractAxiosConfigMetadata(expr.arguments[0], resolveConst);
                    axiosInstanceCount += 1;
                    return {
                        kind: "AXIOS_INSTANCE",
                        origin: "AXIOS_CREATE",
                        ...meta
                    };
                }
            }

            // Destructured create(...) from require("axios")
            if (ts.isIdentifier(callee)) {
                const calleeBinding = lookupInScope(scope, callee.text);
                if (calleeBinding?.kind === "AXIOS_CREATE_FN") {
                    const meta = extractAxiosConfigMetadata(expr.arguments[0], resolveConst);
                    axiosInstanceCount += 1;
                    return {
                        kind: "AXIOS_INSTANCE",
                        origin: "AXIOS_CREATE",
                        ...meta
                    };
                }
            }
        }

        return null;
    };

    // Pass 1a: map all lexical scopes and collect reassigned identifiers.
    traverseAst(
        sourceFile,
        (node) => {
            const parentScope = node.parent ? getEnclosingScope(node.parent) : null;
            buildScope(node, parentScope);

            if (ts.isBinaryExpression(node)) {
                const kind = node.operatorToken.kind;
                if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) {
                    collectAssignmentTargetIdentifiers(node.left, reassignedNames);
                }
            } else if (
                (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
                (node.operator === ts.SyntaxKind.PlusPlusToken ||
                    node.operator === ts.SyntaxKind.MinusMinusToken)
            ) {
                collectAssignmentTargetIdentifiers(node.operand, reassignedNames);
            }
        },
        { filePath, maxDepth: maxAstDepth, maxNodes: maxAstNodes, signal }
    );

    // Pass 1b: populate conservative bindings inside the pre-built lexical scopes.
    traverseAst(
        sourceFile,
        (node) => {
            const currentScope = getEnclosingScope(node);

            if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
                const isAxiosImport = node.moduleSpecifier.text === AXIOS_MODULE_NAME;
                const clause = node.importClause;

                if (clause && !clause.isTypeOnly) {
                    if (clause.name) {
                        bindName(
                            currentScope,
                            clause.name.text,
                            isAxiosImport
                                ? { kind: "AXIOS", origin: "AXIOS_IMPORT" }
                                : { kind: "UNKNOWN" }
                        );
                    }

                    if (clause.namedBindings) {
                        if (ts.isNamespaceImport(clause.namedBindings)) {
                            bindName(
                                currentScope,
                                clause.namedBindings.name.text,
                                isAxiosImport
                                    ? { kind: "AXIOS_NAMESPACE", origin: "AXIOS_IMPORT" }
                                    : { kind: "UNKNOWN" }
                            );
                        } else if (ts.isNamedImports(clause.namedBindings)) {
                            for (const specifier of clause.namedBindings.elements) {
                                if (specifier.isTypeOnly) {
                                    continue;
                                }
                                const importedName = specifier.propertyName
                                    ? specifier.propertyName.text
                                    : specifier.name.text;
                                const localName = specifier.name.text;

                                // Do not assume unsupported named Axios method exports exist.
                                // Only recognize explicit default import aliasing here.
                                if (isAxiosImport && importedName === "default") {
                                    bindName(currentScope, localName, {
                                        kind: "AXIOS",
                                        origin: "AXIOS_IMPORT"
                                    });
                                } else {
                                    bindName(currentScope, localName, { kind: "UNKNOWN" });
                                }
                            }
                        }
                    }
                }
                return;
            }

            if (ts.isFunctionDeclaration(node) && node.name) {
                const parentScope = node.parent ? getEnclosingScope(node.parent) : currentScope;
                bindName(parentScope, node.name.text, { kind: "UNKNOWN" });
            }

            if (ts.isClassDeclaration(node) && node.name) {
                const parentScope = node.parent ? getEnclosingScope(node.parent) : currentScope;
                bindName(parentScope, node.name.text, { kind: "UNKNOWN" });
            }

            if (ts.isParameter(node)) {
                for (const ident of collectBindingPatternIdentifiers(node.name)) {
                    bindName(currentScope, ident, { kind: "UNKNOWN" });
                }
                return;
            }

            if (ts.isCatchClause(node) && node.variableDeclaration) {
                for (const ident of collectBindingPatternIdentifiers(node.variableDeclaration.name)) {
                    bindName(currentScope, ident, { kind: "UNKNOWN" });
                }
                return;
            }

            if (ts.isVariableDeclaration(node)) {
                const list = node.parent && ts.isVariableDeclarationList(node.parent) ? node.parent : null;
                const isConst = Boolean(list && (list.flags & ts.NodeFlags.Const) !== 0);
                const isVar = Boolean(list && !isConst && (list.flags & ts.NodeFlags.Let) === 0);

                // Simple identifier declaration: const x = ... / let x = ... / var x = ...
                if (ts.isIdentifier(node.name)) {
                    const varName = node.name.text;
                    const isMutated = !isConst && reassignedNames.has(varName);

                    if (!node.initializer || isMutated) {
                        bindName(currentScope, varName, { kind: "UNKNOWN" }, isVar);
                        return;
                    }

                    const clientBinding = resolveClientBinding(node.initializer, currentScope);
                    if (clientBinding) {
                        if (clientBinding.kind === "FETCH" && isConst) {
                            bindName(currentScope, varName, { kind: "FETCH", origin: "FETCH_ALIAS" }, false);
                            return;
                        }

                        if (
                            clientBinding.kind === "AXIOS" ||
                            clientBinding.kind === "AXIOS_NAMESPACE" ||
                            clientBinding.kind === "AXIOS_INSTANCE"
                        ) {
                            const origin =
                                clientBinding.kind === "AXIOS_INSTANCE"
                                    ? clientBinding.origin
                                    : isConst &&
                                      !isAxiosDefaultRequire(node.initializer)
                                        ? "AXIOS_ALIAS"
                                        : clientBinding.origin;

                            bindName(
                                currentScope,
                                varName,
                                { ...clientBinding, origin },
                                isVar
                            );
                            return;
                        }
                    }

                    // Immutable same-file const string literal / static concatenation / template literal
                    if (isConst && constBindingCount < maxConstBindings) {
                        const staticValue = getStaticStringValue(
                            node.initializer,
                            resolveConstInScope(currentScope)
                        );
                        if (staticValue !== null) {
                            constBindingCount += 1;
                            bindName(
                                currentScope,
                                varName,
                                { kind: "STRING_CONST", value: staticValue },
                                false
                            );
                            return;
                        }
                    }

                    bindName(currentScope, varName, { kind: "UNKNOWN" }, isVar);
                    return;
                }

                // Destructured declaration:
                // - const { create, create: makeClient } = require("axios")
                // - const { get, post: createItem } = axios / api
                if (ts.isObjectBindingPattern(node.name)) {
                    const init = node.initializer ? unwrapExpression(node.initializer) : null;
                    const isRequireAxios = Boolean(init && isRequireCallForModule(init, AXIOS_MODULE_NAME));
                    const initClient = init ? resolveClientBinding(init, currentScope) : null;

                    for (const element of node.name.elements) {
                        const propName = element.propertyName && ts.isIdentifier(element.propertyName)
                            ? element.propertyName.text
                            : ts.isIdentifier(element.name)
                                ? element.name.text
                                : null;

                        if (!ts.isIdentifier(element.name)) {
                            for (const nested of collectBindingPatternIdentifiers(element.name)) {
                                bindName(currentScope, nested, { kind: "UNKNOWN" }, isVar);
                            }
                            continue;
                        }

                        const localName = element.name.text;
                        if ((!isConst && reassignedNames.has(localName)) || element.dotDotDotToken) {
                            bindName(currentScope, localName, { kind: "UNKNOWN" }, isVar);
                            continue;
                        }

                        if (isRequireAxios && propName === "create") {
                            bindName(
                                currentScope,
                                localName,
                                { kind: "AXIOS_CREATE_FN", origin: "AXIOS_REQUIRE" },
                                isVar
                            );
                            continue;
                        }

                        if (isRequireAxios && propName === "default") {
                            bindName(
                                currentScope,
                                localName,
                                { kind: "AXIOS", origin: "AXIOS_REQUIRE" },
                                isVar
                            );
                            continue;
                        }

                        if (
                            initClient &&
                            (initClient.kind === "AXIOS" ||
                                initClient.kind === "AXIOS_NAMESPACE" ||
                                initClient.kind === "AXIOS_INSTANCE") &&
                            propName
                        ) {
                            if (propName === "create" && initClient.kind !== "AXIOS_INSTANCE") {
                                bindName(
                                    currentScope,
                                    localName,
                                    { kind: "AXIOS_CREATE_FN", origin: initClient.origin },
                                    isVar
                                );
                                continue;
                            }

                            if (AXIOS_HELPER_METHODS.has(propName)) {
                                bindName(
                                    currentScope,
                                    localName,
                                    {
                                        kind: "AXIOS_METHOD_HELPER",
                                        method: propName.toUpperCase(),
                                        clientType:
                                            initClient.kind === "AXIOS_INSTANCE"
                                                ? "AXIOS_INSTANCE"
                                                : "AXIOS",
                                        origin: initClient.origin,
                                        baseUrl: initClient.baseUrl ?? null,
                                        isBaseUrlDynamic: Boolean(initClient.isBaseUrlDynamic)
                                    },
                                    isVar
                                );
                                continue;
                            }

                            if (propName === "request") {
                                bindName(
                                    currentScope,
                                    localName,
                                    {
                                        kind: "AXIOS_REQUEST_HELPER",
                                        clientType:
                                            initClient.kind === "AXIOS_INSTANCE"
                                                ? "AXIOS_INSTANCE"
                                                : "AXIOS",
                                        origin: initClient.origin,
                                        baseUrl: initClient.baseUrl ?? null,
                                        isBaseUrlDynamic: Boolean(initClient.isBaseUrlDynamic),
                                        defaultMethod: initClient.defaultMethod ?? null,
                                        isDefaultMethodDynamic: Boolean(initClient.isDefaultMethodDynamic)
                                    },
                                    isVar
                                );
                                continue;
                            }
                        }

                        bindName(currentScope, localName, { kind: "UNKNOWN" }, isVar);
                    }
                    return;
                }

                // Array destructuring shadows all bound names conservatively.
                for (const ident of collectBindingPatternIdentifiers(node.name)) {
                    bindName(currentScope, ident, { kind: "UNKNOWN" }, isVar);
                }
            }
        },
        { filePath, maxDepth: maxAstDepth, maxNodes: maxAstNodes, signal }
    );

    const resolveBindingAtNode = (node, name) => {
        const scope = getEnclosingScope(node);
        return lookupInScope(scope, name);
    };

    const makeConstResolverAtNode = (node) => {
        const scope = getEnclosingScope(node);
        return resolveConstInScope(scope);
    };

    return {
        resolveBindingAtNode,
        makeConstResolverAtNode,
        resolveClientBindingAtNode: (node, targetExpr) => {
            const scope = getEnclosingScope(node);
            return resolveClientBinding(targetExpr, scope);
        },
        trackedAxiosInstances: axiosInstanceCount,
        constBindingCount
    };
};
