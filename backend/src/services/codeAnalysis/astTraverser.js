import ts from "typescript";

import { CODE_ANALYSIS_LIMITS } from "../../config/codeAnalysisConfig.js";
import { CodeAnalysisError } from "./astParserError.js";

export const traverseAst = (sourceFile, visitor, options = {}) => {
    if (!sourceFile || typeof sourceFile !== "object") {
        throw new CodeAnalysisError(
            "INVALID_SOURCE_INPUT",
            "AST traversal requires a valid TypeScript SourceFile"
        );
    }

    const filePath = options.filePath;
    const maxDepth = options.maxDepth ?? CODE_ANALYSIS_LIMITS.MAX_AST_DEPTH;
    const maxNodes = options.maxNodes ?? CODE_ANALYSIS_LIMITS.MAX_AST_NODES_PER_FILE;
    const signal = options.signal;
    const shouldStop = options.shouldStop;

    let nodeCount = 0;
    let maxDepthReached = 0;

    const visit = (node, depth) => {
        if (signal?.aborted || shouldStop?.()) {
            throw new CodeAnalysisError(
                "ANALYSIS_ABORTED",
                "AST traversal was aborted",
                { statusCode: 408, filePath }
            );
        }

        if (depth > maxDepth) {
            throw new CodeAnalysisError(
                "AST_DEPTH_LIMIT_EXCEEDED",
                `AST exceeded maximum nesting depth of ${maxDepth}`,
                { statusCode: 422, filePath, details: { maxDepth } }
            );
        }

        nodeCount += 1;
        if (nodeCount > maxNodes) {
            throw new CodeAnalysisError(
                "AST_NODE_LIMIT_EXCEEDED",
                `AST exceeded maximum node count of ${maxNodes}`,
                { statusCode: 422, filePath, details: { maxNodes } }
            );
        }

        if (depth > maxDepthReached) {
            maxDepthReached = depth;
        }

        if (typeof visitor === "function") {
            const result = visitor(node, { depth, nodeCount, sourceFile });
            if (result === false) {
                return;
            }
        }

        ts.forEachChild(node, (child) => {
            visit(child, depth + 1);
        });
    };

    visit(sourceFile, 0);

    return {
        nodeCount,
        maxDepthReached
    };
};
