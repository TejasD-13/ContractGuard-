import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../../config/codeAnalysisConfig.js";
import { parseSourceFile, serializeParseSummary } from "../astParser.js";
import { CodeAnalysisError } from "../astParserError.js";
import { traverseAst } from "../astTraverser.js";
import { resolvePositiveLimit } from "./astExpressionUtils.js";
import { extractAxiosCall } from "./axiosCallExtractor.js";
import { collectClientBindings } from "./clientBindingCollector.js";
import { extractFetchCall } from "./fetchCallExtractor.js";

const buildSummary = (calls) => {
    const byClient = {
        FETCH: 0,
        AXIOS: 0,
        AXIOS_INSTANCE: 0
    };

    const byMethod = {};
    const byUrlKind = {
        STATIC: 0,
        TEMPLATE_INTERPOLATED: 0,
        DYNAMIC: 0,
        MISSING: 0
    };
    const byConfidence = {
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0
    };

    for (const call of calls) {
        byClient[call.clientType] = (byClient[call.clientType] || 0) + 1;
        byMethod[call.httpMethod] = (byMethod[call.httpMethod] || 0) + 1;
        byUrlKind[call.urlKind] = (byUrlKind[call.urlKind] || 0) + 1;
        byConfidence[call.confidence] = (byConfidence[call.confidence] || 0) + 1;
    }

    return {
        totalCalls: calls.length,
        byClient,
        byMethod,
        byUrlKind,
        byConfidence
    };
};

const buildDedupKey = (finding) => {
    const loc = finding.location;
    return `${loc.filePath}:${loc.startLine}:${loc.startColumn}:${loc.endLine}:${loc.endColumn}:${finding.clientType}`;
};

const resolveExtractionLimits = (options, filePath) => ({
    maxApiCalls: resolvePositiveLimit(
        options.maxApiCalls,
        CODE_ANALYSIS_LIMITS.MAX_API_CALLS_PER_FILE,
        CODE_ANALYSIS_LIMITS.MAX_API_CALLS_PER_FILE,
        "maxApiCalls",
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
    maxUrlExpressionLength: resolvePositiveLimit(
        options.maxUrlExpressionLength,
        CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH,
        CODE_ANALYSIS_LIMITS.MAX_URL_EXPRESSION_LENGTH,
        "maxUrlExpressionLength",
        filePath
    ),
    maxInterpolations: resolvePositiveLimit(
        options.maxInterpolations,
        CODE_ANALYSIS_LIMITS.MAX_INTERPOLATIONS_PER_URL,
        CODE_ANALYSIS_LIMITS.MAX_INTERPOLATIONS_PER_URL,
        "maxInterpolations",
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

/**
 * Extracts HTTP API calls (Fetch and Axios) from a Batch 3.1 parse result.
 * Never mutates sourceFile, never executes code, and returns strictly JSON-safe output.
 */
export const extractApiCallsFromParsedFile = (parseResult, options = {}) => {
    if (!parseResult || typeof parseResult !== "object" || !parseResult.sourceFile) {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "API call extraction requires a valid parsed source file result"
        );
    }

    const summaryInfo = serializeParseSummary(parseResult);
    const { filePath, language, scriptKind, metadata, diagnostics } = summaryInfo;
    const limits = resolveExtractionLimits(options, filePath);
    const includeDiagnostics = options.includeDiagnostics !== false;

    const bindingContext = collectClientBindings(parseResult.sourceFile, {
        filePath,
        maxConstBindings: limits.maxConstBindings,
        maxAstDepth: limits.maxAstDepth,
        maxAstNodes: limits.maxAstNodes,
        signal: options.signal
    });

    const calls = [];
    const seenKeys = new Set();
    let callsTruncated = false;

    traverseAst(
        parseResult.sourceFile,
        (node) => {
            if (!ts.isCallExpression(node)) {
                return;
            }

            if (calls.length >= limits.maxApiCalls) {
                callsTruncated = true;
                return false;
            }

            const context = {
                callNode: node,
                sourceFile: parseResult.sourceFile,
                filePath,
                bindingContext,
                limits
            };

            const finding = extractFetchCall(context) || extractAxiosCall(context);
            if (!finding) {
                return;
            }

            const dedupKey = buildDedupKey(finding);
            if (seenKeys.has(dedupKey)) {
                return;
            }

            seenKeys.add(dedupKey);
            calls.push(finding);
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
        calls,
        summary: buildSummary(calls),
        metadata: {
            nodeCount: metadata.nodeCount,
            maxDepthReached: metadata.maxDepthReached,
            diagnosticCount: metadata.diagnosticCount,
            diagnosticsTruncated: Boolean(metadata.diagnosticsTruncated),
            callsTruncated,
            trackedAxiosInstances: bindingContext.trackedAxiosInstances,
            constBindingCount: bindingContext.constBindingCount
        },
        diagnostics: includeDiagnostics ? diagnostics : []
    };
};

/**
 * Parses source text via Batch 3.1 parseSourceFile() and extracts HTTP API calls.
 */
export const extractApiCallsFromSource = ({ filePath, content, options = {} }) => {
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

    return extractApiCallsFromParsedFile(parseResult, options);
};
