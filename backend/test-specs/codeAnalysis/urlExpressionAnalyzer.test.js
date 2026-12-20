import { describe, test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

import {
    analyzeUrlExpression,
    computeConfidence,
    joinBaseAndUrl
} from "../../src/services/codeAnalysis/apiCalls/urlExpressionAnalyzer.js";

const parseFirstExpr = (code) => {
    const sf = ts.createSourceFile("src/test.js", `const _ = ${code};`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    return sf.statements[0].declarationList.declarations[0].initializer;
};

const parseSource = (code) => {
    const sf = ts.createSourceFile("src/test.js", `const _ = ${code};`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    return {
        sourceFile: sf,
        expr: sf.statements[0].declarationList.declarations[0].initializer
    };
};

describe("URL expression analyzer", () => {
    test("resolves string literals, no-substitution templates, const identifiers, and static concat", () => {
        const { sourceFile, expr } = parseSource('"/api/users"');
        const staticRes = analyzeUrlExpression(expr, sourceFile);
        assert.equal(staticRes.urlKind, "STATIC");
        assert.equal(staticRes.isUrlDynamic, false);
        assert.equal(staticRes.staticUrl, "/api/users");
        assert.equal(staticRes.urlTemplate, null);
        assert.deepEqual(staticRes.interpolations, []);

        const tmpl = parseSource("`/api/orders`");
        const tmplRes = analyzeUrlExpression(tmpl.expr, tmpl.sourceFile);
        assert.equal(tmplRes.urlKind, "STATIC");
        assert.equal(tmplRes.staticUrl, "/api/orders");

        const constants = { BASE: "/api/v1", USERS: "/users" };
        const resolver = (ident) => constants[ident.text] ?? null;

        const identSrc = parseSource("USERS");
        const identRes = analyzeUrlExpression(identSrc.expr, identSrc.sourceFile, {
            resolveStringConst: resolver
        });
        assert.equal(identRes.urlKind, "STATIC");
        assert.equal(identRes.staticUrl, "/users");

        const concatSrc = parseSource("BASE + '/users'");
        const concatRes = analyzeUrlExpression(concatSrc.expr, concatSrc.sourceFile, {
            resolveStringConst: resolver
        });
        assert.equal(concatRes.urlKind, "STATIC");
        assert.equal(concatRes.staticUrl, "/api/v1/users");

        const staticTmplSrc = parseSource("`${BASE}/users`");
        const staticTmplRes = analyzeUrlExpression(staticTmplSrc.expr, staticTmplSrc.sourceFile, {
            resolveStringConst: resolver
        });
        assert.equal(staticTmplRes.urlKind, "STATIC");
        assert.equal(staticTmplRes.staticUrl, "/api/v1/users");
    });

    test("preserves static segments and builds readable placeholders for interpolations", () => {
        const tmpl = parseSource("`/api/users/${id}/orders/${getOrderId()}`");
        const res = analyzeUrlExpression(tmpl.expr, tmpl.sourceFile);

        assert.equal(res.urlKind, "TEMPLATE_INTERPOLATED");
        assert.equal(res.isUrlDynamic, true);
        assert.equal(res.staticUrl, null);
        assert.equal(res.urlTemplate, "/api/users/{id}/orders/{param1}");
        assert.deepEqual(res.interpolations, [
            { expression: "id", index: 0, placeholder: "{id}" },
            { expression: "getOrderId()", index: 1, placeholder: "{param1}" }
        ]);

        const concat = parseSource("'/api/users/' + userId");
        const concatRes = analyzeUrlExpression(concat.expr, concat.sourceFile);
        assert.equal(concatRes.urlKind, "TEMPLATE_INTERPOLATED");
        assert.equal(concatRes.urlTemplate, "/api/users/{userId}");
    });

    test("handles dynamic and missing URL expressions conservatively", () => {
        const dyn = parseSource("getEndpoint()");
        const dynRes = analyzeUrlExpression(dyn.expr, dyn.sourceFile);
        assert.equal(dynRes.urlKind, "DYNAMIC");
        assert.equal(dynRes.isUrlDynamic, true);
        assert.equal(dynRes.resolvedUrl, null);

        const missingRes = analyzeUrlExpression(null, dyn.sourceFile);
        assert.equal(missingRes.urlKind, "MISSING");
        assert.equal(missingRes.isUrlDynamic, true);
        assert.equal(missingRes.resolvedUrl, null);
    });

    test("joins baseURL cleanly and ignores baseURL for absolute URLs", () => {
        assert.equal(joinBaseAndUrl("/api/", "/users"), "/api/users");
        assert.equal(joinBaseAndUrl("/api", "users"), "/api/users");
        assert.equal(joinBaseAndUrl("https://api.example.com/v1/", "/items"), "https://api.example.com/v1/items");
        assert.equal(joinBaseAndUrl("/api", "https://other.example.com/data"), "https://other.example.com/data");

        const rel = parseSource("'/users'");
        const relRes = analyzeUrlExpression(rel.expr, rel.sourceFile, { baseUrl: "/api/" });
        assert.equal(relRes.resolvedUrl, "/api/users");

        const abs = parseSource("'https://other.example.com/data'");
        const absRes = analyzeUrlExpression(abs.expr, abs.sourceFile, {
            baseUrl: "/api/",
            isBaseUrlDynamic: true
        });
        assert.equal(absRes.resolvedUrl, "https://other.example.com/data");

        const dynBase = parseSource("'/users'");
        const dynBaseRes = analyzeUrlExpression(dynBase.expr, dynBase.sourceFile, {
            isBaseUrlDynamic: true
        });
        assert.equal(dynBaseRes.resolvedUrl, null);
    });

    test("bounds urlExpression length and interpolation count", () => {
        const longUrl = parseSource(`"${"a".repeat(200)}"`);
        const res = analyzeUrlExpression(longUrl.expr, longUrl.sourceFile, {
            maxUrlExpressionLength: 40
        });
        assert.ok(res.urlExpression.length <= 40);
        assert.ok(res.urlExpression.endsWith("..."));

        const manyParts = Array.from({ length: 10 }, (_, i) => `\${p${i}}`).join("/");
        const interpSrc = parseSource(`\`/api/${manyParts}\``);
        const interpRes = analyzeUrlExpression(interpSrc.expr, interpSrc.sourceFile, {
            maxInterpolations: 3
        });
        assert.equal(interpRes.interpolations.length, 3);
    });

    test("assigns explainable HIGH, MEDIUM, and LOW confidence levels", () => {
        const high = computeConfidence({ urlKind: "STATIC", isMethodDynamic: false, httpMethod: "GET" });
        assert.equal(high.confidence, "HIGH");
        assert.ok(high.confidenceReasons.length >= 2);

        const medTmpl = computeConfidence({ urlKind: "TEMPLATE_INTERPOLATED", isMethodDynamic: false, httpMethod: "GET" });
        assert.equal(medTmpl.confidence, "MEDIUM");

        const medMethod = computeConfidence({ urlKind: "STATIC", isMethodDynamic: true, httpMethod: "UNKNOWN" });
        assert.equal(medMethod.confidence, "MEDIUM");

        const medBase = computeConfidence({ urlKind: "STATIC", isMethodDynamic: false, httpMethod: "GET", isBaseUrlDynamic: true });
        assert.equal(medBase.confidence, "MEDIUM");

        const low = computeConfidence({ urlKind: "DYNAMIC", isMethodDynamic: true, httpMethod: "UNKNOWN" });
        assert.equal(low.confidence, "LOW");
    });

    test("parses parenthesized and AS-cast URL expressions cleanly", () => {
        const expr = parseFirstExpr("('/api/health' as string)");
        const sf = expr.getSourceFile();
        const res = analyzeUrlExpression(expr, sf);
        assert.equal(res.urlKind, "STATIC");
        assert.equal(res.staticUrl, "/api/health");
    });
});
