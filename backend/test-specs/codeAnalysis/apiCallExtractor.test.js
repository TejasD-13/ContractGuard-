import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import { extractApiCallsFromSource } from "../../src/services/codeAnalysis/apiCalls/apiCallExtractor.js";

describe("API call extractor", () => {
    test("extracts global fetch, globalThis/window/self.fetch, aliases, methods, and URL kinds", () => {
        const code = `
            const USERS = "/api/users";
            const myFetch = fetch;
            fetch(USERS);
            fetch("/api/users", { method: "post", body: JSON.stringify({}) });
            fetch(\`/api/users/\${id}\`);
            fetch(dynamicUrl);
            globalThis.fetch("/api/health");
            window.fetch("/api/window", { method: "DELETE" });
            self.fetch("/api/self", { method: "PATCH" });
            myFetch("/api/alias");
        `;

        const result = extractApiCallsFromSource({ filePath: "src/fetch.js", content: code });
        assert.equal(result.summary.totalCalls, 8);
        assert.equal(result.summary.byClient.FETCH, 8);

        const [c0, c1, c2, c3, c4, c5, c6, c7] = result.calls;
        assert.equal(c0.staticUrl, "/api/users");
        assert.equal(c0.httpMethod, "GET");
        assert.equal(c0.confidence, "HIGH");

        assert.equal(c1.staticUrl, "/api/users");
        assert.equal(c1.httpMethod, "POST");
        assert.equal(c1.hasRequestBody, true);
        assert.equal(c1.confidence, "HIGH");

        assert.equal(c2.urlKind, "TEMPLATE_INTERPOLATED");
        assert.equal(c2.urlTemplate, "/api/users/{id}");
        assert.equal(c2.confidence, "MEDIUM");

        assert.equal(c3.urlKind, "DYNAMIC");
        assert.equal(c3.confidence, "LOW");

        assert.equal(c4.staticUrl, "/api/health");
        assert.equal(c4.bindingOrigin, "GLOBAL_FETCH");

        assert.equal(c5.httpMethod, "DELETE");
        assert.equal(c6.httpMethod, "PATCH");
        assert.equal(c7.bindingOrigin, "FETCH_ALIAS");
    });

    test("handles fetch RequestInit spread overrides and invalid/dynamic HTTP methods conservatively", () => {
        const code = `
            fetch("/api/a", { method: "POST", ...overrides });
            fetch("/api/b", { ...defaults, method: "PUT" });
            fetch("/api/c", unknownOptions);
            fetch("/api/d", { method: methodVar });
            fetch("/api/e", { method: "NOT_A_METHOD" });
        `;

        const result = extractApiCallsFromSource({ filePath: "src/spread-fetch.js", content: code });
        assert.equal(result.calls.length, 5);

        assert.equal(result.calls[0].httpMethod, "UNKNOWN");
        assert.equal(result.calls[0].isMethodDynamic, true);
        assert.equal(result.calls[0].confidence, "MEDIUM");

        assert.equal(result.calls[1].httpMethod, "PUT");
        assert.equal(result.calls[1].isMethodDynamic, false);
        assert.equal(result.calls[1].confidence, "HIGH");

        assert.equal(result.calls[2].httpMethod, "UNKNOWN");
        assert.equal(result.calls[3].httpMethod, "UNKNOWN");
        assert.equal(result.calls[4].httpMethod, "UNKNOWN");
    });

    test("extracts Axios ESM, namespace, CJS, .default, instance, inline create(), and destructured helpers", () => {
        const code = `
            import axios from "axios";
            import * as axiosNs from "axios";
            const api = axios.create({ baseURL: "/api/v1/" });
            const { get: getOne } = api;
            axios.get<User[]>("/users");
            axios.post("/users", payload);
            axios.put("/users/1", payload);
            axios.patch("/users/1", payload);
            axios.delete("/users/1");
            axios.head("/users");
            axios.options("/users");
            axios({ url: "/config-call", method: "post" });
            axios.request({ url: "/request-call" });
            axios("/shorthand-url");
            axios("/shorthand-opts", { method: "PATCH" });
            api.get("/orders");
            api.get("https://external.example.com/status");
            axiosNs.get("/ns");
            axiosNs.default.post("/ns-default", {});
            axios.create({ baseURL: "/inline" }).get("/items");
            getOne("/destructured");
        `;

        const result = extractApiCallsFromSource({ filePath: "src/axios.ts", content: code });
        assert.equal(result.summary.totalCalls, 17);

        assert.equal(result.calls[0].staticUrl, "/users");
        assert.equal(result.calls[0].httpMethod, "GET");
        assert.equal(result.calls[1].httpMethod, "POST");
        assert.equal(result.calls[2].httpMethod, "PUT");
        assert.equal(result.calls[3].httpMethod, "PATCH");
        assert.equal(result.calls[4].httpMethod, "DELETE");
        assert.equal(result.calls[5].httpMethod, "HEAD");
        assert.equal(result.calls[6].httpMethod, "OPTIONS");

        const byUrl = new Map(result.calls.map((c) => [c.staticUrl, c]));
        assert.equal(byUrl.get("/config-call").httpMethod, "POST");
        assert.equal(byUrl.get("/request-call").httpMethod, "GET");
        assert.equal(byUrl.get("/shorthand-url").httpMethod, "GET");
        assert.equal(byUrl.get("/shorthand-opts").httpMethod, "PATCH");
        assert.equal(byUrl.get("/orders").resolvedUrl, "/api/v1/orders");
        assert.equal(byUrl.get("/orders").clientType, "AXIOS_INSTANCE");
        assert.equal(
            byUrl.get("https://external.example.com/status").resolvedUrl,
            "https://external.example.com/status"
        );
        assert.equal(byUrl.get("/items").resolvedUrl, "/inline/items");
        assert.equal(byUrl.get("/destructured").resolvedUrl, "/api/v1/destructured");
        assert.equal(byUrl.get("/ns-default").httpMethod, "POST");
    });

    test("handles CommonJS require, .default, and destructured create()", () => {
        const code = `
            const axios = require("axios");
            const http = require("axios").default;
            const { create } = require("axios");
            const client = create({ baseURL: "/v2", method: "DELETE" });
            axios.get("/a");
            http.post("/b", {});
            client({ url: "/c" });
        `;

        const result = extractApiCallsFromSource({ filePath: "src/client.cjs", content: code });
        assert.equal(result.calls.length, 3);
        assert.equal(result.calls[0].bindingOrigin, "AXIOS_REQUIRE");
        assert.equal(result.calls[1].httpMethod, "POST");
        assert.equal(result.calls[2].httpMethod, "DELETE");
        assert.equal(result.calls[2].methodSource, "INSTANCE_DEFAULT");
        assert.equal(result.calls[2].resolvedUrl, "/v2/c");
    });

    test("handles Axios configuration spread overrides conservatively", () => {
        const code = `
            import axios from "axios";
            const spreadClient = axios.create({ baseURL: "/api", ...extraCreate });
            spreadClient.get("/users");
            axios({ url: "/api/a", method: "POST", ...overrideAll });
            axios({ ...defaults, url: "/api/b", method: "PUT" });
            axios({ ...defaults, baseURL: "/api", url: "/b", method: "PUT" });
            axios.get("/api/c", { baseURL: "/ok", ...overrideCfg });
        `;

        const result = extractApiCallsFromSource({ filePath: "src/spread-axios.js", content: code });
        assert.equal(result.calls.length, 5);

        assert.equal(result.calls[0].baseUrl, null);
        assert.equal(result.calls[0].resolvedUrl, null);
        assert.equal(result.calls[0].confidence, "MEDIUM");

        assert.equal(result.calls[1].urlKind, "DYNAMIC");
        assert.equal(result.calls[1].staticUrl, null);
        assert.equal(result.calls[1].httpMethod, "UNKNOWN");
        assert.equal(result.calls[1].confidence, "LOW");

        // Spread may still provide baseURL when baseURL is not explicitly set after spread.
        assert.equal(result.calls[2].staticUrl, "/api/b");
        assert.equal(result.calls[2].httpMethod, "PUT");
        assert.equal(result.calls[2].resolvedUrl, null);
        assert.equal(result.calls[2].confidence, "MEDIUM");

        // Explicit url, method, and baseURL after spread override it safely.
        assert.equal(result.calls[3].staticUrl, "/b");
        assert.equal(result.calls[3].resolvedUrl, "/api/b");
        assert.equal(result.calls[3].httpMethod, "PUT");
        assert.equal(result.calls[3].confidence, "HIGH");

        assert.equal(result.calls[4].urlKind, "DYNAMIC");
        assert.equal(result.calls[4].httpMethod, "UNKNOWN");
        assert.equal(result.calls[4].baseUrl, null);
        assert.equal(result.calls[4].confidence, "LOW");
    });

    test("ignores untracked objects, server routes, and shadowed imports", () => {
        const code = `
            import axios from "axios";
            const map = new Map();
            const cache = { get: () => {}, post: () => {} };
            const router = express.Router();
            map.get("key");
            cache.get("/api/users");
            cache.post("/api/users", {});
            router.get("/api/users", () => {});
            app.delete("/api/users/:id", () => {});
            function shadowed(axios, fetch) {
                axios.get("/not-axios");
                fetch("/not-fetch");
            }
            axios.get("/real");
        `;

        const result = extractApiCallsFromSource({ filePath: "src/fp.js", content: code });
        assert.equal(result.calls.length, 1);
        assert.equal(result.calls[0].staticUrl, "/real");
    });

    test("extracts nested calls without duplicates and reports accurate CRLF locations", () => {
        const code = "import axios from 'axios';\r\nfetch(buildUrl(axios.get('/inner')));\r\n";
        const result = extractApiCallsFromSource({ filePath: "src/nested.js", content: code });

        assert.equal(result.calls.length, 2);
        assert.equal(result.calls[0].clientType, "FETCH");
        assert.equal(result.calls[0].urlKind, "DYNAMIC");
        assert.equal(result.calls[0].location.startLine, 2);
        assert.equal(result.calls[0].location.startColumn, 1);

        assert.equal(result.calls[1].clientType, "AXIOS");
        assert.equal(result.calls[1].staticUrl, "/inner");
        assert.equal(result.calls[1].location.startLine, 2);
        assert.equal(result.calls[1].location.startColumn, 16);
    });

    test("recovers valid API calls from files with syntax errors and keeps diagnostics", () => {
        const code = `
            const broken = ;
            fetch("/api/still-found");
        `;
        const result = extractApiCallsFromSource({ filePath: "src/broken.js", content: code });
        assert.ok(result.metadata.diagnosticCount > 0);
        assert.equal(result.calls.length, 1);
        assert.equal(result.calls[0].staticUrl, "/api/still-found");
    });

    test("enforces maxApiCalls truncation and rejects invalid limit values", () => {
        const many = Array.from({ length: 10 }, (_, i) => `fetch("/api/r${i}");`).join("\n");
        const truncated = extractApiCallsFromSource({
            filePath: "src/many.js",
            content: many,
            options: { maxApiCalls: 3 }
        });

        assert.equal(truncated.calls.length, 3);
        assert.equal(truncated.metadata.callsTruncated, true);

        for (const badLimit of [0, -5, NaN, Infinity, 999999, "10"]) {
            assert.throws(
                () =>
                    extractApiCallsFromSource({
                        filePath: "src/many.js",
                        content: many,
                        options: { maxApiCalls: badLimit }
                    }),
                (error) => error instanceof CodeAnalysisError && error.code === "INVALID_LIMIT"
            );
        }
    });

    test("returns strictly JSON-safe output with no raw AST nodes and never executes code", async () => {
        const sentinel = path.join(os.tmpdir(), `cg-apicall-noexec-${Date.now()}.txt`);
        const code = `
            import fs from "node:fs";
            fs.writeFileSync(${JSON.stringify(sentinel)}, "ran");
            fetch("/api/safe");
        `;
        const result = extractApiCallsFromSource({ filePath: "src/safe.mjs", content: code });
        const serialized = JSON.stringify(result);
        const parsed = JSON.parse(serialized);

        assert.equal("sourceFile" in parsed, false);
        assert.equal(parsed.calls[0].staticUrl, "/api/safe");
        await assert.rejects(() => fs.access(sentinel), { code: "ENOENT" });
    });
});
