import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { getNodeLocation, parseSourceFile } from "../astParser.js";
import { CodeAnalysisError } from "../astParserError.js";
import { traverseAst } from "../astTraverser.js";
import { extractApiCallsFromParsedFile } from "../apiCalls/apiCallExtractor.js";
import {
    getBoundedNodeText,
    resolvePositiveLimit,
    unwrapExpression
} from "../apiCalls/astExpressionUtils.js";
import { analyzeDestructuringPattern } from "./destructuringAnalyzer.js";
import {
    classifyMemberUsage,
    formatPropertyPaths,
    isArrayIterationMethod,
    isAxiosEnvelopeProperty,
    isBuiltInMethod,
    isDirectCallReceiver,
    isFetchResponseProperty,
    isOutermostMemberAccess,
    unwrapMemberChain
} from "./memberAccessAnalyzer.js";
import { collectResponseBindings } from "./responseBindingCollector.js";

const buildSourceRange = (node, sourceFile) => ({
    start: node.getStart(sourceFile),
    end: node.getEnd()
});

const computePropertyConfidence = ({
    rootProvenance,
    isDynamicKey,
    isArrayElement,
    viaRest,
    accessKind,
    aliasHops,
    apiCallRef
}) => {
    const reasons = [];

    if (rootProvenance === "EXPLICIT_ROOT") {
        reasons.push("Matched caller-supplied explicit root without verified in-file API call");
        if (isDynamicKey) {
            reasons.push("Uses dynamic property key");
        }
        return { confidence: "LOW", confidenceReasons: reasons };
    }

    if (isDynamicKey) {
        reasons.push(`Derived from tracked response provenance (${rootProvenance})`);
        reasons.push("Uses dynamic property key that cannot be statically resolved");
        return { confidence: "LOW", confidenceReasons: reasons };
    }

    if (accessKind === "REST_DESTRUCTURING" || viaRest) {
        reasons.push(`Derived from tracked response provenance (${rootProvenance})`);
        reasons.push("Involves rest destructuring where exact consumed properties are uncertain");
        return { confidence: "LOW", confidenceReasons: reasons };
    }

    if (apiCallRef?.confidence === "LOW") {
        reasons.push(`Derived from tracked response provenance (${rootProvenance})`);
        reasons.push("Originating API call has LOW confidence (dynamic or missing URL)");
        return { confidence: "MEDIUM", confidenceReasons: reasons };
    }

    if (isArrayElement || rootProvenance === "CALLBACK_ELEMENT") {
        reasons.push(`Derived from tracked response provenance (${rootProvenance})`);
        reasons.push("Accessed through array index or collection iteration callback");
        return { confidence: "MEDIUM", confidenceReasons: reasons };
    }

    if (aliasHops > 2) {
        reasons.push(`Derived from tracked response provenance (${rootProvenance})`);
        reasons.push("Propagated across multiple alias or nested-property hops");
        return { confidence: "MEDIUM", confidenceReasons: reasons };
    }

    reasons.push(`Derived directly from tracked response provenance (${rootProvenance})`);
    reasons.push("Static property path without dynamic keys");
    return { confidence: "HIGH", confidenceReasons: reasons };
};

const buildSummary = (references) => {
    const byAccessKind = {
        PROPERTY_ACCESS: 0,
        ELEMENT_ACCESS: 0,
        OPTIONAL_CHAIN: 0,
        DESTRUCTURING: 0,
        REST_DESTRUCTURING: 0
    };
    const byProvenance = {
        FETCH_JSON: 0,
        AXIOS_RESPONSE: 0,
        AXIOS_DATA: 0,
        CALLBACK_ELEMENT: 0,
        EXPLICIT_ROOT: 0
    };
    const byConfidence = {
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0
    };

    let totalReads = 0;
    let totalWrites = 0;
    let dynamicKeyCount = 0;

    for (const ref of references) {
        byAccessKind[ref.accessKind] = (byAccessKind[ref.accessKind] || 0) + 1;
        byProvenance[ref.rootProvenance] = (byProvenance[ref.rootProvenance] || 0) + 1;
        byConfidence[ref.confidence] = (byConfidence[ref.confidence] || 0) + 1;

        if (ref.usage === "WRITE") {
            totalWrites += 1;
        } else {
            totalReads += 1;
        }

        if (ref.isDynamicKey) {
            dynamicKeyCount += 1;
        }
    }

    return {
        totalReferences: references.length,
        totalReads,
        totalWrites,
        byAccessKind,
        byProvenance,
        byConfidence,
        dynamicKeyCount
    };
};

const buildDedupKey = (finding) => {
    const loc = finding.location;
    return `${loc.filePath}:${loc.startLine}:${loc.startColumn}:${loc.endLine}:${loc.endColumn}:${finding.accessKind}:${finding.usage}:${finding.normalizedPath}`;
};

const resolveLimits = (options, filePath) => ({
    maxPropertyRefs: resolvePositiveLimit(
        options.maxPropertyRefs,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_REFS_PER_FILE,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_REFS_PER_FILE,
        "maxPropertyRefs",
        filePath
    ),
    maxPropertyPathDepth: resolvePositiveLimit(
        options.maxPropertyPathDepth,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH,
        CODE_ANALYSIS_LIMITS.MAX_PROPERTY_PATH_DEPTH,
        "maxPropertyPathDepth",
        filePath
    ),
    maxResponseBindings: resolvePositiveLimit(
        options.maxResponseBindings,
        CODE_ANALYSIS_LIMITS.MAX_RESPONSE_BINDINGS_PER_FILE,
        CODE_ANALYSIS_LIMITS.MAX_RESPONSE_BINDINGS_PER_FILE,
        "maxResponseBindings",
        filePath
    ),
    maxExpressionTextLength: resolvePositiveLimit(
        options.maxExpressionTextLength,
        CODE_ANALYSIS_LIMITS.MAX_EXPRESSION_TEXT_LENGTH,
        CODE_ANALYSIS_LIMITS.MAX_EXPRESSION_TEXT_LENGTH,
        "maxExpressionTextLength",
        filePath
    ),
    maxAstDepth: resolvePositiveLimit(
        options.maxAstDepth,
        CODE_ANALYSIS_LIMITS.MAX_AST_DEPTH,
        CODE_ANALYSIS_LIMITS.MAX_AST_DEPTH,
        "maxAstDepth",
        filePath
    ),
    maxAstNodes: resolvePositiveLimit(
        options.maxAstNodes,
        CODE_ANALYSIS_LIMITS.MAX_AST_NODES_PER_FILE,
        CODE_ANALYSIS_LIMITS.MAX_AST_NODES_PER_FILE,
        "maxAstNodes",
        filePath
    ),
    maxConstBindings: resolvePositiveLimit(
        options.maxConstBindings,
        CODE_ANALYSIS_LIMITS.MAX_CONST_BINDINGS_PER_FILE,
        CODE_ANALYSIS_LIMITS.MAX_CONST_BINDINGS_PER_FILE,
        "maxConstBindings",
        filePath
    )
});

const sanitizeSegments = (segments) =>
    segments.map((seg) => ({
        kind: seg.kind,
        name: seg.name ?? null,
        keyExpression: seg.keyExpression ?? null,
        index: seg.index ?? null,
        optional: Boolean(seg.optional),
        access: seg.access
    }));

/**
 * Extracts API response property references from a Batch 3.1 parse result.
 * Requires strict API-response provenance unless explicitRoots is provided.
 * Never executes uploaded code and returns strictly JSON-safe findings.
 */
export const extractPropertyReferencesFromParsedFile = (parseResult, options = {}) => {
    if (!parseResult || typeof parseResult !== "object" || !parseResult.sourceFile) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "Property reference extraction requires a valid parsed source file result"
        );
    }

    const { sourceFile, filePath, language, scriptKind, metadata, diagnostics } = parseResult;
    const limits = resolveLimits(options, filePath);
    const includeDiagnostics = options.includeDiagnostics !== false;
    const explicitRoots = Array.isArray(options.explicitRoots) ? options.explicitRoots : [];

    const apiCallsResult =
        options.apiCallsResult ??
        extractApiCallsFromParsedFile(parseResult, {
            maxAstDepth: limits.maxAstDepth,
            maxAstNodes: limits.maxAstNodes,
            maxConstBindings: limits.maxConstBindings,
            signal: options.signal,
            includeDiagnostics: false
        });

    const bindingContext = collectResponseBindings(sourceFile, {
        filePath,
        apiCalls: apiCallsResult.calls,
        explicitRoots,
        maxResponseBindings: limits.maxResponseBindings,
        maxConstBindings: limits.maxConstBindings,
        maxPathDepth: limits.maxPropertyPathDepth,
        maxExpressionLength: limits.maxExpressionTextLength,
        maxAstDepth: limits.maxAstDepth,
        maxAstNodes: limits.maxAstNodes,
        signal: options.signal
    });

    const references = [];
    const seenKeys = new Set();
    let referencesTruncated = false;

    const pushFinding = (finding) => {
        if (references.length >= limits.maxPropertyRefs) {
            referencesTruncated = true;
            return false;
        }
        const key = buildDedupKey(finding);
        if (seenKeys.has(key)) {
            return true;
        }
        seenKeys.add(key);
        references.push(finding);
        return true;
    };

    const emitDestructuringFindings = ({
        patternNode,
        upstreamProv,
        prefixSegments,
        isAxiosResponseEnvelope,
        declarationNode,
        typeAnnotation,
        contextNode
    }) => {
        const analysis = analyzeDestructuringPattern(
            patternNode,
            {
                isAxiosResponseEnvelope,
                prefixSegments
            },
            sourceFile,
            {
                maxPathDepth: limits.maxPropertyPathDepth,
                maxExpressionLength: limits.maxExpressionTextLength,
                resolveStringConst: bindingContext.makeConstResolverAtNode(contextNode)
            }
        );

        const expressionText = getBoundedNodeText(
            declarationNode || patternNode,
            sourceFile,
            limits.maxExpressionTextLength
        );

        for (const item of analysis.findings) {
            const confidenceInfo = computePropertyConfidence({
                rootProvenance: isAxiosResponseEnvelope ? "AXIOS_DATA" : upstreamProv.rootProvenance,
                isDynamicKey: item.isDynamicKey,
                isArrayElement: item.isArrayElement,
                viaRest: upstreamProv.viaRest,
                accessKind: item.accessKind,
                aliasHops: upstreamProv.aliasHops,
                apiCallRef: upstreamProv.apiCallRef
            });

            const kept = pushFinding({
                rootName: upstreamProv.rootName || null,
                rootProvenance: isAxiosResponseEnvelope ? "AXIOS_DATA" : upstreamProv.rootProvenance,
                aliasChain: [...(upstreamProv.aliasChain || [])],
                accessKind: item.accessKind,
                usage: "READ",
                hasOptionalChaining: item.hasOptionalChaining,
                isDynamicKey: item.isDynamicKey,
                isArrayElement: item.isArrayElement,
                propertyPath: item.propertyPath,
                normalizedPath: item.normalizedPath,
                leafProperty: item.leafProperty,
                localAlias: item.localAlias,
                hasDefaultValue: item.hasDefaultValue,
                segments: sanitizeSegments(item.segments),
                expressionText,
                typeAnnotation: typeAnnotation || upstreamProv.typeAnnotation || null,
                apiCallRef: upstreamProv.apiCallRef ? { ...upstreamProv.apiCallRef } : null,
                confidence: confidenceInfo.confidence,
                confidenceReasons: confidenceInfo.confidenceReasons,
                location: getNodeLocation(sourceFile, item.node, filePath),
                sourceRange: buildSourceRange(item.node, sourceFile)
            });

            if (!kept) {
                return false;
            }
        }

        return true;
    };

    traverseAst(
        sourceFile,
        (node) => {
            if (references.length >= limits.maxPropertyRefs) {
                referencesTruncated = true;
                return false;
            }

            // 1. Outermost dot / optional-chain / element-access expressions
            if (
                (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
                isOutermostMemberAccess(node)
            ) {
                const chain = unwrapMemberChain(node, sourceFile, {
                    maxPathDepth: limits.maxPropertyPathDepth,
                    maxExpressionLength: limits.maxExpressionTextLength,
                    resolveStringConst: bindingContext.makeConstResolverAtNode(node)
                });

                if (!chain.rootExpr || chain.segments.length === 0) {
                    return;
                }

                const rootProv = bindingContext.inferExpressionProvenanceAtNode(node, chain.rootExpr);
                if (!rootProv) {
                    return;
                }

                // Fetch Response properties (`res.status`, `res.ok`, `res.json()`) are envelope/methods.
                if (rootProv.kind === "FETCH_RESPONSE") {
                    const first = chain.segments[0];
                    if (first.kind === "PROPERTY" && isFetchResponseProperty(first.name)) {
                        return;
                    }
                    return;
                }

                let bodySegments = chain.segments;
                let effectiveProvenance = rootProv.rootProvenance;

                // Axios Response envelope handling: strip leading `.data` for body access;
                // exclude `status`, `statusText`, `headers`, `config`, `request`.
                if (rootProv.kind === "AXIOS_RESPONSE") {
                    const first = chain.segments[0];
                    if (first.kind === "PROPERTY" && isAxiosEnvelopeProperty(first.name)) {
                        return;
                    }
                    if (first.kind !== "PROPERTY" || first.name !== "data") {
                        return;
                    }
                    bodySegments = chain.segments.slice(1);
                    if (bodySegments.length === 0) {
                        // Bare `res.data` reference is an envelope unwrap, not a leaf body property access.
                        return;
                    }
                    effectiveProvenance = "AXIOS_DATA";
                }

                // Skip built-in method calls on tracked response objects (e.g., products.map(...)).
                if (isDirectCallReceiver(node)) {
                    const last = bodySegments[bodySegments.length - 1];
                    if (last?.kind === "PROPERTY" && isBuiltInMethod(last.name)) {
                        return;
                    }
                }

                const fullSegments = [
                    ...(rootProv.prefixSegments || []),
                    ...bodySegments
                ].slice(0, limits.maxPropertyPathDepth);

                if (fullSegments.length === 0) {
                    return;
                }

                const { propertyPath, normalizedPath, leafProperty } = formatPropertyPaths(fullSegments);
                const usage = classifyMemberUsage(node);
                const isArrayElement = fullSegments.some((s) => s.kind === "ARRAY_ELEMENT");
                const isDynamicKey = fullSegments.some((s) => s.kind === "DYNAMIC_KEY");
                const hasOptionalChaining = fullSegments.some((s) => s.optional);

                const confidenceInfo = computePropertyConfidence({
                    rootProvenance: effectiveProvenance,
                    isDynamicKey,
                    isArrayElement,
                    viaRest: rootProv.viaRest,
                    accessKind: chain.accessKind,
                    aliasHops: rootProv.aliasHops,
                    apiCallRef: rootProv.apiCallRef
                });

                pushFinding({
                    rootName: rootProv.rootName || null,
                    rootProvenance: effectiveProvenance,
                    aliasChain: [...(rootProv.aliasChain || [])],
                    accessKind: chain.accessKind,
                    usage,
                    hasOptionalChaining,
                    isDynamicKey,
                    isArrayElement,
                    propertyPath,
                    normalizedPath,
                    leafProperty,
                    localAlias: null,
                    hasDefaultValue: false,
                    segments: sanitizeSegments(fullSegments),
                    expressionText: getBoundedNodeText(
                        node,
                        sourceFile,
                        limits.maxExpressionTextLength
                    ),
                    typeAnnotation: rootProv.typeAnnotation || null,
                    apiCallRef: rootProv.apiCallRef ? { ...rootProv.apiCallRef } : null,
                    confidence: confidenceInfo.confidence,
                    confidenceReasons: confidenceInfo.confidenceReasons,
                    location: getNodeLocation(sourceFile, node, filePath),
                    sourceRange: buildSourceRange(node, sourceFile)
                });
                return;
            }

            // 2. Variable destructuring: const { name, details: { price } } = product
            if (
                ts.isVariableDeclaration(node) &&
                node.initializer &&
                (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name))
            ) {
                const initProv = bindingContext.inferExpressionProvenanceAtNode(node, node.initializer);
                if (!initProv || initProv.kind === "FETCH_RESPONSE") {
                    return;
                }

                const typeAnnotation = node.type
                    ? getBoundedNodeText(node.type, sourceFile, limits.maxExpressionTextLength)
                    : null;

                emitDestructuringFindings({
                    patternNode: node.name,
                    upstreamProv: initProv,
                    prefixSegments: initProv.prefixSegments || [],
                    isAxiosResponseEnvelope: initProv.kind === "AXIOS_RESPONSE",
                    declarationNode: node,
                    typeAnnotation,
                    contextNode: node
                });
                return;
            }

            // 3. for (const { name } of products)
            if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
                const iterableProv = bindingContext.inferExpressionProvenanceAtNode(node, node.expression);
                if (
                    !iterableProv ||
                    iterableProv.kind === "FETCH_RESPONSE" ||
                    iterableProv.kind === "AXIOS_RESPONSE"
                ) {
                    return;
                }

                const decl = node.initializer.declarations[0];
                if (
                    !decl ||
                    !(ts.isObjectBindingPattern(decl.name) || ts.isArrayBindingPattern(decl.name))
                ) {
                    return;
                }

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
                ].slice(0, limits.maxPropertyPathDepth);

                const typeAnnotation = decl.type
                    ? getBoundedNodeText(decl.type, sourceFile, limits.maxExpressionTextLength)
                    : null;

                emitDestructuringFindings({
                    patternNode: decl.name,
                    upstreamProv: { ...iterableProv, rootProvenance: "CALLBACK_ELEMENT" },
                    prefixSegments: elemPrefix,
                    isAxiosResponseEnvelope: false,
                    declarationNode: decl,
                    typeAnnotation,
                    contextNode: node
                });
                return;
            }

            // 4. Destructuring inside .then(...) and array iteration callbacks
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

                if (methodName === "then") {
                    const upstream = bindingContext.inferThenCallbackProvenanceAtNode(node, node);
                    const param = cbArg.parameters[0];
                    if (
                        !upstream ||
                        upstream.kind === "FETCH_RESPONSE" ||
                        !param ||
                        !(ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name))
                    ) {
                        return;
                    }

                    const typeAnnotation = param.type
                        ? getBoundedNodeText(param.type, sourceFile, limits.maxExpressionTextLength)
                        : null;

                    emitDestructuringFindings({
                        patternNode: param.name,
                        upstreamProv: upstream,
                        prefixSegments: upstream.prefixSegments || [],
                        isAxiosResponseEnvelope: upstream.kind === "AXIOS_RESPONSE",
                        declarationNode: param,
                        typeAnnotation,
                        contextNode: cbArg
                    });
                    return;
                }

                if (isArrayIterationMethod(methodName)) {
                    const arrayProv = bindingContext.inferExpressionProvenanceAtNode(node, callee.expression);
                    if (
                        !arrayProv ||
                        arrayProv.kind === "FETCH_RESPONSE" ||
                        arrayProv.kind === "AXIOS_RESPONSE"
                    ) {
                        return;
                    }

                    const paramIndex = methodName === "reduce" || methodName === "reduceRight" ? 1 : 0;
                    const param = cbArg.parameters[paramIndex];
                    if (
                        !param ||
                        !(ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name))
                    ) {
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
                    ].slice(0, limits.maxPropertyPathDepth);

                    const typeAnnotation = param.type
                        ? getBoundedNodeText(param.type, sourceFile, limits.maxExpressionTextLength)
                        : null;

                    emitDestructuringFindings({
                        patternNode: param.name,
                        upstreamProv: { ...arrayProv, rootProvenance: "CALLBACK_ELEMENT" },
                        prefixSegments: elemPrefix,
                        isAxiosResponseEnvelope: false,
                        declarationNode: param,
                        typeAnnotation,
                        contextNode: cbArg
                    });
                }
            }
        },
        {
            filePath,
            maxDepth: limits.maxAstDepth,
            maxNodes: limits.maxAstNodes,
            signal: options.signal
        }
    );

    return {
        filePath,
        language,
        scriptKind,
        references,
        summary: buildSummary(references),
        metadata: {
            nodeCount: metadata.nodeCount,
            maxDepthReached: metadata.maxDepthReached,
            diagnosticCount: metadata.diagnosticCount,
            diagnosticsTruncated: Boolean(metadata.diagnosticsTruncated),
            referencesTruncated,
            trackedResponseBindings: bindingContext.trackedResponseBindings
        },
        diagnostics: includeDiagnostics ? diagnostics : []
    };
};

/**
 * Parses source text via Batch 3.1 parseSourceFile() and extracts API response property references.
 */
export const extractPropertyReferencesFromSource = ({ filePath, content, options = {} }) => {
    const parseResult = parseSourceFile({
        filePath,
        content,
        options: {
            includeDeclarationFiles: options.includeDeclarationFiles,
            maxFileBytes: options.maxFileBytes,
            maxAstDepth: options.maxAstDepth,
            maxAstNodes: options.maxAstNodes,
            maxDiagnostics: options.maxDiagnostics,
            signal: options.signal
        }
    });

    return extractPropertyReferencesFromParsedFile(parseResult, options);
};
