import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { getNodeLocation } from "../astParser.js";
import { traverseAst } from "../astTraverser.js";
import {
    getBoundedNodeText,
    getStaticStringValue,
    unwrapExpression
} from "../apiCalls/astExpressionUtils.js";
import { analyzeDestructuringPattern } from "./destructuringAnalyzer.js";
import {
    isArrayIterationMethod,
    isAxiosEnvelopeProperty,
    isBuiltInMethod,
    isFetchResponseProperty,
    unwrapMemberChain
} from "./memberAccessAnalyzer.js";

const buildCallLocationKey = (loc) => {
    return `${loc.startLine}:${loc.startColumn}:${loc.endLine}:${loc.endColumn}`;
};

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

const collectPatternNames = (nameNode, out = []) => {
    if (!nameNode) {
        return out;
    }
    if (ts.isIdentifier(nameNode)) {
        out.push(nameNode.text);
        return out;
    }
    if (ts.isObjectBindingPattern(nameNode)) {
        for (const el of nameNode.elements) {
            collectPatternNames(el.name, out);
        }
        return out;
    }
    if (ts.isArrayBindingPattern(nameNode)) {
        for (const el of nameNode.elements) {
            if (ts.isBindingElement(el)) {
                collectPatternNames(el.name, out);
            }
        }
    }
    return out;
};

const collectAssignmentTargets = (node, out = new Set()) => {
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
                collectAssignmentTargets(prop.initializer, out);
            } else if (ts.isSpreadAssignment(prop)) {
                collectAssignmentTargets(prop.expression, out);
            }
        }
        return out;
    }
    if (ts.isArrayLiteralExpression(expr)) {
        for (const el of expr.elements) {
            if (ts.isSpreadElement(el)) {
                collectAssignmentTargets(el.expression, out);
            } else {
                collectAssignmentTargets(el, out);
            }
        }
    }
    return out;
};

const unwrapAwaitAndWrappers = (node) => {
    let current = unwrapExpression(node);
    while (current && ts.isAwaitExpression(current)) {
        current = unwrapExpression(current.expression);
    }
    return current;
};

const toApiCallRef = (call) => {
    if (!call) {
        return null;
    }
    return {
        clientType: call.clientType,
        httpMethod: call.httpMethod,
        staticUrl: call.staticUrl,
        urlTemplate: call.urlTemplate,
        resolvedUrl: call.resolvedUrl,
        confidence: call.confidence,
        location: { ...call.location }
    };
};

const extractReturnedExpression = (fnNode) => {
    if (!fnNode) {
        return null;
    }
    if (ts.isArrowFunction(fnNode)) {
        if (!ts.isBlock(fnNode.body)) {
            return fnNode.body;
        }
        for (const stmt of fnNode.body.statements) {
            if (ts.isReturnStatement(stmt) && stmt.expression) {
                return stmt.expression;
            }
        }
        return null;
    }
    if (ts.isFunctionExpression(fnNode) && fnNode.body) {
        for (const stmt of fnNode.body.statements) {
            if (ts.isReturnStatement(stmt) && stmt.expression) {
                return stmt.expression;
            }
        }
    }
    return null;
};

const isResponseBinding = (binding) => {
    return Boolean(
        binding &&
            (binding.kind === "FETCH_RESPONSE" ||
                binding.kind === "FETCH_JSON" ||
                binding.kind === "AXIOS_RESPONSE" ||
                binding.kind === "AXIOS_DATA" ||
                binding.kind === "CALLBACK_ELEMENT" ||
                binding.kind === "EXPLICIT_ROOT")
    );
};

const isBodyBinding = (binding) => {
    return Boolean(
        binding &&
            (binding.kind === "FETCH_JSON" ||
                binding.kind === "AXIOS_DATA" ||
                binding.kind === "CALLBACK_ELEMENT" ||
                binding.kind === "EXPLICIT_ROOT")
    );
};

export const collectResponseBindings = (sourceFile, options = {}) => {
    const filePath = options.filePath;
    const apiCalls = Array.isArray(options.apiCalls) ? options.apiCalls : [];
    const explicitRoots = Array.isArray(options.explicitRoots) ? options.explicitRoots : [];
    const maxResponseBindings =
        options.maxResponseBindings ?? CODE_ANALYSIS_LIMITS.MAX_RESPONSE_BINDINGS_PER_FILE;
    const maxConstBindings =
        options.maxConstBindings ?? CODE_ANALYSIS_LIMITS.MAX_CONST_BINDINGS_PER_FILE;
    const maxPathDepth = options.maxPathDepth ?? CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH;
    const maxExpressionLength =
        options.maxExpressionLength ?? CODE_ANALYSIS_LIMITS.MAX_EXPRESSION_TEXT_LENGTH;
    const maxAstDepth = options.maxAstDepth ?? CODE_ANALYSIS_LIMITS.MAX_AST_DEPTH;
    const maxAstNodes = options.maxAstNodes ?? CODE_ANALYSIS_LIMITS.MAX_AST_NODES_PER_FILE;
    const signal = options.signal;

    const apiCallByLocKey = new Map();
    for (const call of apiCalls) {
        if (call?.location) {
            apiCallByLocKey.set(buildCallLocationKey(call.location), call);
        }
    }

    const scopeByNode = new WeakMap();
    const reassignedNames = new Set();
    let constBindingCount = 0;
    let responseBindingCount = 0;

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

    const bindName = (scope, name, info, isVar = false) => {
        const targetScope = isVar ? getNearestFunctionScope(scope) : scope;
        targetScope.bindings.set(name, info);
    };

    const makeConstResolver = (scope) => (identNode) => {
        if (!identNode || !ts.isIdentifier(identNode)) {
            return null;
        }
        const binding = lookupInScope(scope, identNode.text);
        return binding?.kind === "STRING_CONST" ? binding.value : null;
    };

    const registerResponseBinding = (scope, name, info, isVar = false) => {
        if (responseBindingCount >= maxResponseBindings) {
            return false;
        }
        const targetScope = isVar ? getNearestFunctionScope(scope) : scope;
        const existing = targetScope.bindings.get(name);
        if (existing && existing.kind !== "UNKNOWN" && existing.kind === info.kind) {
            return false;
        }
        responseBindingCount += 1;
        targetScope.bindings.set(name, info);
        return true;
    };

    const inferThenCallbackProvenance = (thenCallNode, scope) => {
        const callee = unwrapExpression(thenCallNode.expression);
        if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "then") {
            return null;
        }

        const promiseTarget = unwrapAwaitAndWrappers(callee.expression);
        const upstream = inferExpressionProvenance(promiseTarget, scope);
        if (!upstream) {
            return null;
        }

        return upstream;
    };

    const inferExpressionProvenance = (node, scope, depth = 0) => {
        if (!node || depth > 8) {
            return null;
        }

        const expr = unwrapAwaitAndWrappers(node);
        if (!expr) {
            return null;
        }

        // Direct Batch 3.2 API call expression
        if (ts.isCallExpression(expr)) {
            const loc = getNodeLocation(sourceFile, expr, filePath);
            const matchedCall = apiCallByLocKey.get(buildCallLocationKey(loc));

            if (matchedCall) {
                const apiCallRef = toApiCallRef(matchedCall);
                if (matchedCall.clientType === "FETCH") {
                    return {
                        kind: "FETCH_RESPONSE",
                        rootName: null,
                        rootProvenance: "FETCH_RESPONSE",
                        aliasChain: [],
                        prefixSegments: [],
                        aliasHops: 0,
                        viaRest: false,
                        typeAnnotation: null,
                        apiCallRef
                    };
                }
                return {
                    kind: "AXIOS_RESPONSE",
                    rootName: null,
                    rootProvenance: "AXIOS_RESPONSE",
                    aliasChain: [],
                    prefixSegments: [],
                    aliasHops: 0,
                    viaRest: false,
                    typeAnnotation: null,
                    apiCallRef
                };
            }

            const callee = unwrapExpression(expr.expression);
            if (ts.isPropertyAccessExpression(callee)) {
                const methodName = callee.name.text;

                // res.json() on a Fetch Response
                if (methodName === "json") {
                    const receiverProv = inferExpressionProvenance(callee.expression, scope, depth + 1);
                    if (receiverProv?.kind === "FETCH_RESPONSE") {
                        return {
                            ...receiverProv,
                            kind: "FETCH_JSON",
                            rootProvenance: "FETCH_JSON",
                            prefixSegments: [],
                            aliasHops: receiverProv.aliasHops + (receiverProv.rootName ? 1 : 0)
                        };
                    }
                }

                // Promise.then(...) return-value propagation for chained .then(r => r.json()).then(p => ...)
                if (methodName === "then") {
                    const upstream = inferExpressionProvenance(callee.expression, scope, depth + 1);
                    const cbArg = expr.arguments[0] ? unwrapExpression(expr.arguments[0]) : null;
                    if (upstream && cbArg && (ts.isArrowFunction(cbArg) || ts.isFunctionExpression(cbArg))) {
                        const cbScope = getEnclosingScope(cbArg);
                        const firstParam = cbArg.parameters[0];
                        if (firstParam && ts.isIdentifier(firstParam.name)) {
                            const returnedExpr = extractReturnedExpression(cbArg);
                            if (returnedExpr) {
                                // Temporarily look up the callback's return expression with param provenance
                                const saved = cbScope.bindings.get(firstParam.name.text);
                                cbScope.bindings.set(firstParam.name.text, upstream);
                                let returnedProv = null;
                                try {
                                    returnedProv = inferExpressionProvenance(returnedExpr, cbScope, depth + 1);
                                } finally {
                                    if (saved === undefined) {
                                        cbScope.bindings.delete(firstParam.name.text);
                                    } else {
                                        cbScope.bindings.set(firstParam.name.text, saved);
                                    }
                                }
                                if (returnedProv) {
                                    return returnedProv;
                                }
                            }
                        }
                    }
                }
            }

            return null;
        }

        // Tracked identifier
        if (ts.isIdentifier(expr)) {
            const binding = lookupInScope(scope, expr.text);
            return isResponseBinding(binding) ? binding : null;
        }

        // Member / element access on tracked expression (e.g., res.data, product.details, products[0])
        if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
            const chain = unwrapMemberChain(expr, sourceFile, {
                maxPathDepth,
                maxExpressionLength,
                resolveStringConst: makeConstResolver(scope)
            });

            if (!chain.rootExpr || chain.segments.length === 0) {
                return null;
            }

            const rootProv = inferExpressionProvenance(chain.rootExpr, scope, depth + 1);
            if (!rootProv) {
                return null;
            }

            if (rootProv.kind === "FETCH_RESPONSE") {
                return null;
            }

            if (rootProv.kind === "AXIOS_RESPONSE") {
                const first = chain.segments[0];
                if (first.kind === "PROPERTY" && first.name === "data") {
                    const bodySegments = chain.segments.slice(1);
                    return {
                        ...rootProv,
                        kind: "AXIOS_DATA",
                        rootProvenance: "AXIOS_DATA",
                        prefixSegments: bodySegments,
                        aliasHops: rootProv.aliasHops + 1
                    };
                }
                if (first.kind === "PROPERTY" && isAxiosEnvelopeProperty(first.name)) {
                    return null;
                }
                return null;
            }

            // Skip built-in methods accessed on body bindings (e.g., products.map)
            const last = chain.segments[chain.segments.length - 1];
            if (last?.kind === "PROPERTY" && isBuiltInMethod(last.name)) {
                return null;
            }

            const combinedPrefix = [...(rootProv.prefixSegments || []), ...chain.segments];
            if (combinedPrefix.length > maxPathDepth) {
                return null;
            }

            return {
                ...rootProv,
                prefixSegments: combinedPrefix,
                aliasHops: rootProv.aliasHops + 1
            };
        }

        return null;
    };

    // Pass 1a: build lexical scopes and record reassigned non-const names.
    traverseAst(
        sourceFile,
        (node) => {
            const parentScope = node.parent ? getEnclosingScope(node.parent) : null;
            buildScope(node, parentScope);

            if (ts.isBinaryExpression(node)) {
                const kind = node.operatorToken.kind;
                if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) {
                    collectAssignmentTargets(node.left, reassignedNames);
                }
            } else if (
                (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
                (node.operator === ts.SyntaxKind.PlusPlusToken ||
                    node.operator === ts.SyntaxKind.MinusMinusToken)
            ) {
                collectAssignmentTargets(node.operand, reassignedNames);
            }
        },
        { filePath, maxDepth: maxAstDepth, maxNodes: maxAstNodes, signal }
    );

    // Seed explicit roots at module scope (opt-in only, defaults to []).
    const rootScope = scopeByNode.get(sourceFile);
    for (const rootName of explicitRoots) {
        if (typeof rootName === "string" && rootName.trim().length > 0) {
            registerResponseBinding(rootScope, rootName.trim(), {
                kind: "EXPLICIT_ROOT",
                rootName: rootName.trim(),
                rootProvenance: "EXPLICIT_ROOT",
                aliasChain: [rootName.trim()],
                prefixSegments: [],
                aliasHops: 0,
                viaRest: false,
                typeAnnotation: null,
                apiCallRef: null
            });
        }
    }

    // Pass 1b: bind constants, parameters, imports, catch, and non-response locals for shadowing.
    traverseAst(
        sourceFile,
        (node) => {
            const scope = getEnclosingScope(node);

            if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
                if (node.importClause.name) {
                    bindName(scope, node.importClause.name.text, { kind: "UNKNOWN" });
                }
                if (node.importClause.namedBindings) {
                    if (ts.isNamespaceImport(node.importClause.namedBindings)) {
                        bindName(scope, node.importClause.namedBindings.name.text, { kind: "UNKNOWN" });
                    } else if (ts.isNamedImports(node.importClause.namedBindings)) {
                        for (const spec of node.importClause.namedBindings.elements) {
                            if (!spec.isTypeOnly) {
                                bindName(scope, spec.name.text, { kind: "UNKNOWN" });
                            }
                        }
                    }
                }
                return;
            }

            if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
                const enclosing = node.parent ? getEnclosingScope(node.parent) : scope;
                bindName(enclosing, node.name.text, { kind: "UNKNOWN" });
            }

            if (ts.isParameter(node)) {
                for (const ident of collectPatternNames(node.name)) {
                    bindName(scope, ident, { kind: "UNKNOWN" });
                }
                return;
            }

            if (ts.isCatchClause(node) && node.variableDeclaration) {
                for (const ident of collectPatternNames(node.variableDeclaration.name)) {
                    bindName(scope, ident, { kind: "UNKNOWN" });
                }
                return;
            }

            if (ts.isVariableDeclaration(node)) {
                const list = node.parent && ts.isVariableDeclarationList(node.parent) ? node.parent : null;
                const isConst = Boolean(list && (list.flags & ts.NodeFlags.Const) !== 0);
                const isVar = Boolean(list && !isConst && (list.flags & ts.NodeFlags.Let) === 0);

                if (ts.isIdentifier(node.name)) {
                    const name = node.name.text;
                    if (isConst && node.initializer && constBindingCount < maxConstBindings) {
                        const staticVal = getStaticStringValue(
                            node.initializer,
                            makeConstResolver(scope)
                        );
                        if (staticVal !== null) {
                            constBindingCount += 1;
                            bindName(scope, name, { kind: "STRING_CONST", value: staticVal });
                            return;
                        }
                    }
                    // Mark non-explicit-root declarations as UNKNOWN first so shadowing works conservatively.
                    bindName(scope, name, { kind: "UNKNOWN" }, isVar);
                    return;
                }

                for (const ident of collectPatternNames(node.name)) {
                    bindName(scope, ident, { kind: "UNKNOWN" }, isVar);
                }
            }
        },
        { filePath, maxDepth: maxAstDepth, maxNodes: maxAstNodes, signal }
    );

    // Pass 1c: propagate response provenance (variable decls, destructuring, .then, array callbacks, for...of).
    traverseAst(
        sourceFile,
        (node) => {
            const scope = getEnclosingScope(node);

            if (ts.isVariableDeclaration(node) && node.initializer) {
                const list = node.parent && ts.isVariableDeclarationList(node.parent) ? node.parent : null;
                const isConst = Boolean(list && (list.flags & ts.NodeFlags.Const) !== 0);
                const isVar = Boolean(list && !isConst && (list.flags & ts.NodeFlags.Let) === 0);
                const typeAnnotation = node.type
                    ? getBoundedNodeText(node.type, sourceFile, maxExpressionLength)
                    : null;

                const initProv = inferExpressionProvenance(node.initializer, scope);
                if (!initProv) {
                    return;
                }

                if (ts.isIdentifier(node.name)) {
                    const name = node.name.text;
                    if (!isConst && reassignedNames.has(name)) {
                        bindName(scope, name, { kind: "UNKNOWN" }, isVar);
                        return;
                    }

                    const nextAliasChain = [...(initProv.aliasChain || []), name].slice(0, maxPathDepth);
                    const nextInfo = {
                        ...initProv,
                        rootName: initProv.rootName || name,
                        aliasChain: nextAliasChain,
                        typeAnnotation: typeAnnotation || initProv.typeAnnotation || null
                    };
                    registerResponseBinding(scope, name, nextInfo, isVar);
                    return;
                }

                if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
                    if (initProv.kind === "FETCH_RESPONSE") {
                        return;
                    }

                    const analysis = analyzeDestructuringPattern(
                        node.name,
                        {
                            isAxiosResponseEnvelope: initProv.kind === "AXIOS_RESPONSE",
                            prefixSegments: initProv.prefixSegments || []
                        },
                        sourceFile,
                        {
                            maxPathDepth,
                            maxExpressionLength,
                            resolveStringConst: makeConstResolver(scope)
                        }
                    );

                    for (const derived of analysis.derivedBindings) {
                        if (!isConst && reassignedNames.has(derived.localName)) {
                            continue;
                        }

                        const nextKind = derived.isAxiosData
                            ? "AXIOS_DATA"
                            : derived.isArrayElementBinding
                                ? "CALLBACK_ELEMENT"
                                : initProv.kind;

                        registerResponseBinding(
                            scope,
                            derived.localName,
                            {
                                ...initProv,
                                kind: nextKind,
                                rootName: initProv.rootName || derived.localName,
                                rootProvenance: derived.isAxiosData
                                    ? "AXIOS_DATA"
                                    : initProv.rootProvenance,
                                aliasChain: [...(initProv.aliasChain || []), derived.localName].slice(0, maxPathDepth),
                                prefixSegments: derived.prefixSegments,
                                aliasHops: initProv.aliasHops + 1,
                                viaRest: Boolean(initProv.viaRest || derived.isRest),
                                typeAnnotation: typeAnnotation || initProv.typeAnnotation || null
                            },
                            isVar
                        );
                    }
                }
                return;
            }

            // for (const p of products) / for (const { name } of products)
            if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
                const iterableProv = inferExpressionProvenance(node.expression, scope);
                if (!isBodyBinding(iterableProv)) {
                    return;
                }

                const decl = node.initializer.declarations[0];
                if (!decl) {
                    return;
                }

                const isConst = (node.initializer.flags & ts.NodeFlags.Const) !== 0;
                const loopScope = getEnclosingScope(node);
                const elemPrefix = [
                    ...(iterableProv.prefixSegments || []),
                    {
                        kind: "ARRAY_ELEMENT",
                        name: null,
                        keyExpression: null,
                        placeholder: "[]",
                        index: null,
                        optional: false,
                        access: "CALLBACK_ELEMENT"
                    }
                ];
                if (elemPrefix.length > maxPathDepth) {
                    return;
                }

                const typeAnnotation = decl.type
                    ? getBoundedNodeText(decl.type, sourceFile, maxExpressionLength)
                    : null;

                if (ts.isIdentifier(decl.name)) {
                    if (!isConst && reassignedNames.has(decl.name.text)) {
                        return;
                    }
                    registerResponseBinding(loopScope, decl.name.text, {
                        ...iterableProv,
                        kind: "CALLBACK_ELEMENT",
                        rootName: iterableProv.rootName || decl.name.text,
                        aliasChain: [...(iterableProv.aliasChain || []), decl.name.text].slice(0, maxPathDepth),
                        prefixSegments: elemPrefix,
                        aliasHops: iterableProv.aliasHops + 1,
                        typeAnnotation: typeAnnotation || iterableProv.typeAnnotation || null
                    });
                } else if (ts.isObjectBindingPattern(decl.name) || ts.isArrayBindingPattern(decl.name)) {
                    const analysis = analyzeDestructuringPattern(
                        decl.name,
                        { isAxiosResponseEnvelope: false, prefixSegments: elemPrefix },
                        sourceFile,
                        {
                            maxPathDepth,
                            maxExpressionLength,
                            resolveStringConst: makeConstResolver(loopScope)
                        }
                    );
                    for (const derived of analysis.derivedBindings) {
                        registerResponseBinding(loopScope, derived.localName, {
                            ...iterableProv,
                            kind: "CALLBACK_ELEMENT",
                            rootName: iterableProv.rootName || derived.localName,
                            aliasChain: [...(iterableProv.aliasChain || []), derived.localName].slice(0, maxPathDepth),
                            prefixSegments: derived.prefixSegments,
                            aliasHops: iterableProv.aliasHops + 1,
                            viaRest: Boolean(iterableProv.viaRest || derived.isRest)
                        });
                    }
                }
                return;
            }

            // Callback parameters for .then(...) and array iteration methods (.map, .filter, etc.)
            if (ts.isCallExpression(node)) {
                const callee = unwrapExpression(node.expression);
                if (!ts.isPropertyAccessExpression(callee)) {
                    return;
                }

                const methodName = callee.name.text;
                const cbArg = node.arguments[0] ? unwrapExpression(node.arguments[0]) : null;
                if (!cbArg || !(ts.isArrowFunction(cbArg) || ts.isFunctionExpression(cbArg))) {
                    return;
                }

                const cbScope = getEnclosingScope(cbArg);

                if (methodName === "then") {
                    const upstream = inferThenCallbackProvenance(node, scope);
                    const param = cbArg.parameters[0];
                    if (!upstream || !param) {
                        return;
                    }

                    const typeAnnotation = param.type
                        ? getBoundedNodeText(param.type, sourceFile, maxExpressionLength)
                        : null;

                    if (ts.isIdentifier(param.name)) {
                        registerResponseBinding(cbScope, param.name.text, {
                            ...upstream,
                            rootName: upstream.rootName || param.name.text,
                            aliasChain: [...(upstream.aliasChain || []), param.name.text].slice(0, maxPathDepth),
                            typeAnnotation: typeAnnotation || upstream.typeAnnotation || null
                        });
                    } else if (ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name)) {
                        if (upstream.kind === "FETCH_RESPONSE") {
                            return;
                        }
                        const analysis = analyzeDestructuringPattern(
                            param.name,
                            {
                                isAxiosResponseEnvelope: upstream.kind === "AXIOS_RESPONSE",
                                prefixSegments: upstream.prefixSegments || []
                            },
                            sourceFile,
                            {
                                maxPathDepth,
                                maxExpressionLength,
                                resolveStringConst: makeConstResolver(cbScope)
                            }
                        );
                        for (const derived of analysis.derivedBindings) {
                            registerResponseBinding(cbScope, derived.localName, {
                                ...upstream,
                                kind: derived.isAxiosData ? "AXIOS_DATA" : upstream.kind,
                                rootName: upstream.rootName || derived.localName,
                                rootProvenance: derived.isAxiosData ? "AXIOS_DATA" : upstream.rootProvenance,
                                aliasChain: [...(upstream.aliasChain || []), derived.localName].slice(0, maxPathDepth),
                                prefixSegments: derived.prefixSegments,
                                aliasHops: upstream.aliasHops + 1,
                                viaRest: Boolean(upstream.viaRest || derived.isRest)
                            });
                        }
                    }
                    return;
                }

                if (isArrayIterationMethod(methodName)) {
                    const arrayProv = inferExpressionProvenance(callee.expression, scope);
                    if (!isBodyBinding(arrayProv)) {
                        return;
                    }

                    const paramIndex = methodName === "reduce" || methodName === "reduceRight" ? 1 : 0;
                    const param = cbArg.parameters[paramIndex];
                    if (!param) {
                        return;
                    }

                    const elemPrefix = [
                        ...(arrayProv.prefixSegments || []),
                        {
                            kind: "ARRAY_ELEMENT",
                            name: null,
                            keyExpression: null,
                            placeholder: "[]",
                            index: null,
                            optional: false,
                            access: "CALLBACK_ELEMENT"
                        }
                    ];
                    if (elemPrefix.length > maxPathDepth) {
                        return;
                    }

                    const typeAnnotation = param.type
                        ? getBoundedNodeText(param.type, sourceFile, maxExpressionLength)
                        : null;

                    if (ts.isIdentifier(param.name)) {
                        registerResponseBinding(cbScope, param.name.text, {
                            ...arrayProv,
                            kind: "CALLBACK_ELEMENT",
                            rootName: arrayProv.rootName || param.name.text,
                            aliasChain: [...(arrayProv.aliasChain || []), param.name.text].slice(0, maxPathDepth),
                            prefixSegments: elemPrefix,
                            aliasHops: arrayProv.aliasHops + 1,
                            typeAnnotation: typeAnnotation || arrayProv.typeAnnotation || null
                        });
                    } else if (ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name)) {
                        const analysis = analyzeDestructuringPattern(
                            param.name,
                            { isAxiosResponseEnvelope: false, prefixSegments: elemPrefix },
                            sourceFile,
                            {
                                maxPathDepth,
                                maxExpressionLength,
                                resolveStringConst: makeConstResolver(cbScope)
                            }
                        );
                        for (const derived of analysis.derivedBindings) {
                            registerResponseBinding(cbScope, derived.localName, {
                                ...arrayProv,
                                kind: "CALLBACK_ELEMENT",
                                rootName: arrayProv.rootName || derived.localName,
                                aliasChain: [...(arrayProv.aliasChain || []), derived.localName].slice(0, maxPathDepth),
                                prefixSegments: derived.prefixSegments,
                                aliasHops: arrayProv.aliasHops + 1,
                                viaRest: Boolean(arrayProv.viaRest || derived.isRest)
                            });
                        }
                    }
                }
            }
        },
        { filePath, maxDepth: maxAstDepth, maxNodes: maxAstNodes, signal }
    );

    return {
        resolveBindingAtNode: (node, name) => lookupInScope(getEnclosingScope(node), name),
        makeConstResolverAtNode: (node) => makeConstResolver(getEnclosingScope(node)),
        inferExpressionProvenanceAtNode: (node, targetExpr) =>
            inferExpressionProvenance(targetExpr, getEnclosingScope(node)),
        inferThenCallbackProvenanceAtNode: (node, thenCallNode) =>
            inferThenCallbackProvenance(thenCallNode, getEnclosingScope(node)),
        isFetchResponseEnvelopeProperty: isFetchResponseProperty,
        trackedResponseBindings: responseBindingCount,
        constBindingCount
    };
};
