import { describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

import { parseSourceFile } from "../../src/services/codeAnalysis/astParser.js";
import { collectClientBindings } from "../../src/services/codeAnalysis/apiCalls/clientBindingCollector.js";

const findFirstIdentifierUse = (sourceFile, targetName, predicate = () => true) => {
    let found = null;
    const visit = (node) => {
        if (found) return;
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            if (ts.isIdentifier(callee) && callee.text === targetName && predicate(node)) {
                found = node;
                return;
            }
            if (
                ts.isPropertyAccessExpression(callee) &&
                ts.isIdentifier(callee.expression) &&
                callee.expression.text === targetName &&
                predicate(node)
            ) {
                found = node;
                return;
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
};

describe("Client binding collector", () => {
    test("tracks ESM default and namespace axios imports and ignores unverified named exports", () => {
        const esm = parseSourceFile({
            filePath: "src/esm.js",
            content: `
                import axios from "axios";
                import * as axiosNs from "axios";
                import { get as maybeGet } from "axios";
                axios.get("/a");
                axiosNs.get("/b");
                maybeGet("/c");
            `
        });
        const ctx = collectClientBindings(esm.sourceFile, { filePath: esm.filePath });

        const aCall = findFirstIdentifierUse(esm.sourceFile, "axios");
        const bCall = findFirstIdentifierUse(esm.sourceFile, "axiosNs");
        const cCall = findFirstIdentifierUse(esm.sourceFile, "maybeGet");

        assert.equal(ctx.resolveBindingAtNode(aCall, "axios").kind, "AXIOS");
        assert.equal(ctx.resolveBindingAtNode(bCall, "axiosNs").kind, "AXIOS_NAMESPACE");
        assert.equal(ctx.resolveBindingAtNode(cCall, "maybeGet").kind, "UNKNOWN");
    });

    test("tracks CommonJS require, .default, destructured create, and aliases", () => {
        const cjs = parseSourceFile({
            filePath: "src/cjs.cjs",
            content: `
                const axios = require("axios");
                const http = require("axios").default;
                const { create: makeClient } = require("axios");
                const api = makeClient({ baseURL: "/api/v1", method: "post" });
                const alias = api;
                const { get: fetchOne } = alias;
                fetchOne("/users");
            `
        });
        const ctx = collectClientBindings(cjs.sourceFile, { filePath: cjs.filePath });
        const call = findFirstIdentifierUse(cjs.sourceFile, "fetchOne");

        assert.equal(ctx.trackedAxiosInstances, 1);
        assert.equal(ctx.resolveBindingAtNode(call, "axios").kind, "AXIOS");
        assert.equal(ctx.resolveBindingAtNode(call, "http").kind, "AXIOS");
        assert.equal(ctx.resolveBindingAtNode(call, "makeClient").kind, "AXIOS_CREATE_FN");
        assert.equal(ctx.resolveBindingAtNode(call, "api").kind, "AXIOS_INSTANCE");
        assert.equal(ctx.resolveBindingAtNode(call, "api").baseUrl, "/api/v1");
        assert.equal(ctx.resolveBindingAtNode(call, "api").defaultMethod, "POST");
        assert.equal(ctx.resolveBindingAtNode(call, "alias").kind, "AXIOS_INSTANCE");
        assert.equal(ctx.resolveBindingAtNode(call, "fetchOne").kind, "AXIOS_METHOD_HELPER");
    });

    test("handles lexical shadowing across parameters, blocks, catch clauses, and hoisted var", () => {
        const code = `
            import axios from "axios";
            function byParam(axios) {
                axios.get("/param");
            }
            function byCatch() {
                try {} catch (fetch) {
                    fetch("/catch");
                }
            }
            function byVar() {
                axios.get("/before-var");
                if (true) {
                    var axios = { get: () => {} };
                }
                axios.get("/after-var");
            }
            function outerFetch(fetch) {
                return () => fetch("/nested");
            }
            axios.get("/real");
        `;
        const parsed = parseSourceFile({ filePath: "src/shadow.js", content: code });
        const ctx = collectClientBindings(parsed.sourceFile, { filePath: parsed.filePath });

        const paramCall = findFirstIdentifierUse(
            parsed.sourceFile,
            "axios",
            (n) => n.arguments[0]?.text === "/param"
        );
        const catchCall = findFirstIdentifierUse(
            parsed.sourceFile,
            "fetch",
            (n) => n.arguments[0]?.text === "/catch"
        );
        const beforeVarCall = findFirstIdentifierUse(
            parsed.sourceFile,
            "axios",
            (n) => n.arguments[0]?.text === "/before-var"
        );
        const nestedCall = findFirstIdentifierUse(
            parsed.sourceFile,
            "fetch",
            (n) => n.arguments[0]?.text === "/nested"
        );
        const realCall = findFirstIdentifierUse(
            parsed.sourceFile,
            "axios",
            (n) => n.arguments[0]?.text === "/real"
        );

        assert.equal(ctx.resolveBindingAtNode(paramCall, "axios").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(catchCall, "fetch").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(beforeVarCall, "axios").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(nestedCall, "fetch").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(realCall, "axios").kind, "AXIOS");
    });

    test("invalidates reassigned let/var bindings while preserving unrelated const bindings", () => {
        const parsed = parseSourceFile({
            filePath: "src/reassign.js",
            content: `
                import axios from "axios";
                const api = axios.create({ baseURL: "/api" });
                let mutableUrl = "/first";
                mutableUrl = "/second";
                let mutableClient = axios.create({ baseURL: "/temp" });
                mutableClient = { get: () => {} };
                function other() {
                    let api = 1;
                    api = 2;
                    return api;
                }
                api.get(mutableUrl);
                mutableClient.get("/no");
            `
        });
        const ctx = collectClientBindings(parsed.sourceFile, { filePath: parsed.filePath });

        const apiCall = findFirstIdentifierUse(parsed.sourceFile, "api");
        const mutableCall = findFirstIdentifierUse(parsed.sourceFile, "mutableClient");

        assert.equal(ctx.resolveBindingAtNode(apiCall, "api").kind, "AXIOS_INSTANCE");
        assert.equal(ctx.resolveBindingAtNode(apiCall, "mutableUrl").kind, "UNKNOWN");
        assert.equal(ctx.resolveBindingAtNode(mutableCall, "mutableClient").kind, "UNKNOWN");
    });
});
