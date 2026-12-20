import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { load as loadYaml } from "js-yaml";
import mongoose from "mongoose";

import Comparison from "../src/models/Comparison.js";
import {
    compareEndpoints,
    compareRequestCompatibility,
    compareResponseCompatibility,
    compareSpecifications
} from "../src/services/comparisonEngine.js";
import { analyzeConsumerImpact } from "../src/services/impactAnalysisService.js";
import { CODE_ANALYSIS_LIMITS } from "../src/config/codeAnalysisConfig.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze(value[key]);
        }
    }
    return value;
};

describe("Enriched OpenAPI comparison engine (Batch 3.4.2)", () => {
    test("keeps change.path as endpoint path and stores nested propertyPath separately", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                details: {
                                                    type: "object",
                                                    required: ["price"],
                                                    properties: {
                                                        price: { type: "number" },
                                                        sku: { type: "string" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                details: {
                                                    type: "object",
                                                    properties: {
                                                        sku: { type: "string" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const result = compareSpecifications(oldSpec, newSpec);
        const removed = result.changes.find((c) => c.type === "RESPONSE_PROPERTY_REMOVED");

        assert.ok(removed);
        assert.equal(removed.path, "/products");
        assert.equal(removed.method, "GET");
        assert.equal(removed.direction, "RESPONSE");
        assert.equal(removed.statusCode, "200");
        assert.equal(removed.contentType, "application/json");
        assert.equal(removed.property, "price");
        assert.equal(removed.propertyPath, "details.price");
        assert.equal(removed.normalizedPropertyPath, "details.price");
        assert.deepEqual(
            removed.propertySegments.map((s) => `${s.kind}:${s.name ?? s.placeholder}`),
            ["PROPERTY:details", "PROPERTY:price"]
        );
    });

    test("propagates HTTP method, statusCode, and contentType on request and response property changes", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name"],
                                            properties: { name: { type: "string" } }
                                        }
                                    }
                                }
                            },
                            "404": {
                                content: {
                                    "application/problem+json": {
                                        schema: {
                                            type: "object",
                                            properties: { detail: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    post: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        properties: { title: { type: "string" } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            },
                            "404": {
                                content: {
                                    "application/problem+json": {
                                        schema: {
                                            type: "object",
                                            properties: { detail: { type: "integer" } }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    post: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        required: ["title", "sku"],
                                        properties: {
                                            title: { type: "string" },
                                            sku: { type: "string" }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const result = compareSpecifications(oldSpec, newSpec);

        const get200 = result.changes.find((c) => c.property === "name");
        const get404 = result.changes.find((c) => c.property === "detail");
        const postAdded = result.changes.find((c) => c.property === "sku");

        assert.equal(get200.method, "GET");
        assert.equal(get200.statusCode, "200");
        assert.equal(get200.contentType, "application/json");
        assert.equal(get200.direction, "RESPONSE");

        assert.equal(get404.method, "GET");
        assert.equal(get404.statusCode, "404");
        assert.equal(get404.contentType, "application/problem+json");
        assert.equal(get404.direction, "RESPONSE");

        assert.equal(postAdded.method, "POST");
        assert.equal(postAdded.statusCode, null);
        assert.equal(postAdded.contentType, "application/json");
        assert.equal(postAdded.direction, "REQUEST");
    });

    test("isolates consumer impact by HTTP method via unmodified impactAnalysisService", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["category"],
                                            properties: { category: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    post: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        properties: { name: { type: "string" } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { type: "object", properties: {} }
                                    }
                                }
                            }
                        }
                    },
                    post: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        properties: { name: { type: "string" } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const comparison = compareSpecifications(oldSpec, newSpec);
        const consumers = [
            {
                _id: "c1",
                name: "Reader",
                team: "Web",
                environment: "PRODUCTION",
                consumedEndpoints: [{ path: "/products", method: "GET" }]
            },
            {
                _id: "c2",
                name: "Writer",
                team: "Admin",
                environment: "PRODUCTION",
                consumedEndpoints: [{ path: "/products", method: "POST" }]
            }
        ];

        const impact = analyzeConsumerImpact(comparison, consumers);
        assert.equal(impact.affectedConsumers, 1);
        assert.equal(impact.impacts[0].consumerName, "Reader");
    });

    test("traverses array item schemas using repo openapi-v1.json and openapi-v2.yaml fixtures", () => {
        const oldSpec = JSON.parse(
            fs.readFileSync(path.join(__dirname, "openapi-v1.json"), "utf8")
        );
        const newSpec = loadYaml(
            fs.readFileSync(path.join(__dirname, "openapi-v2.yaml"), "utf8")
        );

        const result = compareSpecifications(oldSpec, newSpec);
        const addedCategory = result.changes.find(
            (c) => c.type === "RESPONSE_PROPERTY_ADDED" && c.property === "category"
        );
        const addedOrders = result.changes.find(
            (c) => c.type === "ENDPOINT_ADDED" && c.path === "/orders"
        );

        assert.ok(addedCategory);
        assert.equal(addedCategory.path, "/products");
        assert.equal(addedCategory.method, "GET");
        assert.equal(addedCategory.propertyPath, "[].category");
        assert.equal(addedCategory.statusCode, "200");
        assert.equal(addedCategory.severity, "NON_BREAKING");
        assert.ok(addedOrders);
    });

    test("compares nested implicit objects when type: 'object' is omitted", () => {
        const oldSpec = {
            paths: {
                "/users": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            properties: {
                                                profile: {
                                                    properties: {
                                                        handle: { type: "string" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/users": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            properties: {
                                                profile: {
                                                    properties: {
                                                        handle: { type: "integer" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const result = compareResponseCompatibility(oldSpec, newSpec);
        assert.equal(result.changes.length, 1);
        assert.equal(result.changes[0].type, "RESPONSE_PROPERTY_TYPE_CHANGED");
        assert.equal(result.changes[0].path, "/users");
        assert.equal(result.changes[0].propertyPath, "profile.handle");
        assert.equal(result.changes[0].oldType, "string");
        assert.equal(result.changes[0].newType, "integer");
    });

    test("resolves local $ref for schemas, parameters, requestBodies, and responses, and rejects external $ref", () => {
        const oldSpec = {
            components: {
                parameters: {
                    Limit: {
                        name: "limit",
                        in: "query",
                        schema: { type: "integer" }
                    }
                },
                requestBodies: {
                    CreateItem: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: { $ref: "#/components/schemas/ItemInput" }
                            }
                        }
                    }
                },
                responses: {
                    ItemOk: {
                        content: {
                            "application/json": {
                                schema: { $ref: "#/components/schemas/ItemOutput" }
                            }
                        }
                    }
                },
                schemas: {
                    ItemInput: {
                        type: "object",
                        properties: { title: { type: "string" } }
                    },
                    ItemOutput: {
                        type: "object",
                        required: ["id"],
                        properties: { id: { type: "string" } }
                    }
                }
            },
            paths: {
                "/items": {
                    post: {
                        parameters: [{ $ref: "#/components/parameters/Limit" }],
                        requestBody: { $ref: "#/components/requestBodies/CreateItem" },
                        responses: {
                            "200": { $ref: "#/components/responses/ItemOk" }
                        }
                    }
                }
            }
        };

        const newSpec = {
            components: {
                parameters: {
                    Limit: {
                        name: "limit",
                        in: "query",
                        schema: { type: "string" }
                    }
                },
                requestBodies: {
                    CreateItem: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: { $ref: "https://evil.example.com/schema.json" }
                            }
                        }
                    }
                },
                responses: {
                    ItemOk: {
                        content: {
                            "application/json": {
                                schema: { $ref: "#/components/schemas/ItemOutput" }
                            }
                        }
                    }
                },
                schemas: {
                    ItemOutput: {
                        type: "object",
                        properties: {}
                    }
                }
            },
            paths: {
                "/items": {
                    post: {
                        parameters: [{ $ref: "#/components/parameters/Limit" }],
                        requestBody: { $ref: "#/components/requestBodies/CreateItem" },
                        responses: {
                            "200": { $ref: "#/components/responses/ItemOk" }
                        }
                    }
                }
            }
        };

        const result = compareSpecifications(oldSpec, newSpec);
        assert.ok(result.changes.some((c) => c.type === "REQUEST_PARAMETER_TYPE_CHANGED" && c.parameter === "limit"));
        assert.ok(result.changes.some((c) => c.type === "RESPONSE_PROPERTY_REMOVED" && c.property === "id"));
        assert.ok(!result.changes.some((c) => c.type === "REQUEST_PROPERTY_REMOVED" && c.property === "title"));
        assert.ok(result.warnings.some((w) => w.code === "EXTERNAL_REF_REJECTED"));
    });

    test("does not emit false property removals on circular or depth-truncated schemas", () => {
        const oldCircular = {
            components: {
                schemas: {
                    Node: {
                        type: "object",
                        required: ["val"],
                        properties: {
                            val: { type: "string" },
                            next: { $ref: "#/components/schemas/Node" }
                        }
                    }
                }
            },
            paths: {
                "/nodes": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: { $ref: "#/components/schemas/Node" }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newCircular = structuredClone(oldCircular);
        const circResult = compareSpecifications(oldCircular, newCircular);
        assert.equal(circResult.totalChanges, 0);
        assert.ok(circResult.warnings.some((w) => w.code === "CIRCULAR_SCHEMA_REFERENCE"));

        // Deep schema exceeding MAX_OPENAPI_SCHEMA_DEPTH must warn without false removals
        const buildDeep = (depth, leaf) => {
            let cur = leaf;
            for (let i = 0; i < depth; i += 1) {
                cur = { type: "object", properties: { [`lvl${i}`]: cur } };
            }
            return cur;
        };

        const oldDeep = {
            paths: {
                "/deep": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: buildDeep(CODE_ANALYSIS_LIMITS.MAX_OPENAPI_SCHEMA_DEPTH + 3, {
                                            type: "object",
                                            required: ["leaf"],
                                            properties: { leaf: { type: "string" } }
                                        })
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newDeep = {
            paths: {
                "/deep": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: buildDeep(CODE_ANALYSIS_LIMITS.MAX_OPENAPI_SCHEMA_DEPTH + 3, {
                                            type: "object",
                                            properties: {}
                                        })
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const deepResult = compareSpecifications(oldDeep, newDeep);
        assert.ok(!deepResult.changes.some((c) => c.property === "leaf"));
        assert.ok(deepResult.warnings.some((w) => w.code === "MAX_SCHEMA_DEPTH_EXCEEDED"));
    });

    test("handles allOf merging and keeps oneOf/anyOf branches separate", () => {
        const oldSpec = {
            components: {
                schemas: {
                    Base: {
                        type: "object",
                        required: ["id"],
                        properties: { id: { type: "string" } }
                    },
                    Card: {
                        type: "object",
                        required: ["last4"],
                        properties: { last4: { type: "string" } }
                    },
                    Cash: {
                        type: "object",
                        properties: { currency: { type: "string" } }
                    }
                }
            },
            paths: {
                "/payments": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            allOf: [
                                                { $ref: "#/components/schemas/Base" },
                                                {
                                                    oneOf: [
                                                        { $ref: "#/components/schemas/Card" },
                                                        { $ref: "#/components/schemas/Cash" }
                                                    ]
                                                }
                                            ]
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = structuredClone(oldSpec);
        delete newSpec.components.schemas.Card.properties.last4;
        newSpec.components.schemas.Cash.properties.receipt = { type: "string" };

        const result = compareResponseCompatibility(oldSpec, newSpec);
        const removed = result.changes.find((c) => c.property === "last4");
        const added = result.changes.find((c) => c.property === "receipt");

        assert.ok(removed);
        assert.deepEqual(removed.compositionContext, {
            kind: "oneOf",
            branchIndex: 0,
            ref: "#/components/schemas/Card"
        });
        assert.ok(added);
        assert.deepEqual(added.compositionContext, {
            kind: "oneOf",
            branchIndex: 1,
            ref: "#/components/schemas/Cash"
        });
    });

    test("detects nullability changes and OpenAPI 3.1 type arrays", () => {
        const oldSpec = {
            paths: {
                "/profile": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                bio: { type: "string", nullable: false },
                                                score: { type: "integer" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    patch: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        properties: {
                                            nickname: { type: ["string", "null"] }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/profile": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                bio: { type: ["string", "null"] },
                                                score: { type: ["integer", "string"] }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    patch: {
                        requestBody: {
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        properties: {
                                            nickname: { type: "string" }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const result = compareSpecifications(oldSpec, newSpec);

        const bioChange = result.changes.find((c) => c.property === "bio");
        const scoreChange = result.changes.find((c) => c.property === "score");
        const nicknameChange = result.changes.find((c) => c.property === "nickname");

        assert.equal(bioChange.type, "RESPONSE_PROPERTY_NULLABILITY_CHANGED");
        assert.equal(bioChange.severity, "POTENTIALLY_BREAKING");
        assert.equal(scoreChange.type, "RESPONSE_PROPERTY_TYPE_CHANGED");
        assert.equal(scoreChange.newType, "integer|string");
        assert.equal(nicknameChange.type, "REQUEST_PROPERTY_NULLABILITY_CHANGED");
        assert.equal(nicknameChange.severity, "BREAKING");
    });

    test("classifies response required-to-optional as POTENTIALLY_BREAKING", () => {
        const oldSpec = {
            paths: {
                "/orders": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["total"],
                                            properties: {
                                                total: { type: "number" },
                                                note: { type: "string" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/orders": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["note"],
                                            properties: {
                                                total: { type: "number" },
                                                note: { type: "string" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const result = compareResponseCompatibility(oldSpec, newSpec);
        const totalOpt = result.changes.find((c) => c.property === "total");
        const noteReq = result.changes.find((c) => c.property === "note");

        assert.equal(totalOpt.type, "RESPONSE_PROPERTY_OPTIONAL");
        assert.equal(totalOpt.severity, "POTENTIALLY_BREAKING");
        assert.equal(noteReq.type, "RESPONSE_PROPERTY_REQUIRED");
        assert.equal(noteReq.severity, "NON_BREAKING");
    });

    test("normalizes trailing/duplicate slashes, detects param renames, and flags ambiguous paths", () => {
        const oldSpec = {
            paths: {
                "/users/{id}/": {
                    get: { responses: { "200": { description: "ok" } } }
                },
                "/a//b": {
                    get: { responses: { "200": { description: "ok" } } }
                }
            }
        };

        const newSpec = {
            paths: {
                "/users/{userId}": {
                    get: { responses: { "200": { description: "ok" } } }
                },
                "/a/b": {
                    get: { responses: { "200": { description: "ok" } } }
                },
                "/items/{id}": {
                    get: { responses: { "200": { description: "ok" } } }
                },
                "/items/{slug}": {
                    get: { responses: { "200": { description: "ok" } } }
                }
            }
        };

        const result = compareEndpoints(oldSpec, newSpec);

        const paramRenamed = result.changes.find((c) => c.type === "PATH_TEMPLATE_PARAMETER_RENAMED");
        assert.ok(paramRenamed);
        assert.equal(paramRenamed.severity, "NON_BREAKING");
        assert.equal(paramRenamed.oldPath, "/users/{id}/");
        assert.equal(paramRenamed.newPath, "/users/{userId}");
        assert.ok(!result.changes.some((c) => c.type === "ENDPOINT_REMOVED"));
        assert.ok(result.warnings.some((w) => w.code === "AMBIGUOUS_NORMALIZED_PATH"));
    });

    test("merges path-item parameters with operation-level overrides", () => {
        const oldSpec = {
            paths: {
                "/tenants/{tenantId}/users": {
                    parameters: [
                        { name: "tenantId", in: "path", required: true, schema: { type: "string" } },
                        { name: "version", in: "query", required: false, schema: { type: "integer" } }
                    ],
                    get: {
                        parameters: [
                            { name: "version", in: "query", required: true, schema: { type: "string" } }
                        ]
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/tenants/{tenantId}/users": {
                    parameters: [
                        { name: "tenantId", in: "path", required: true, schema: { type: "integer" } },
                        { name: "version", in: "query", required: true, schema: { type: "string" } }
                    ],
                    get: {}
                }
            }
        };

        const result = compareRequestCompatibility(oldSpec, newSpec);
        assert.equal(result.changes.length, 1);
        assert.equal(result.changes[0].parameter, "tenantId");
        assert.equal(result.changes[0].type, "REQUEST_PARAMETER_TYPE_CHANGED");
        assert.equal(result.changes[0].method, "GET");
    });

    test("annotates conservative heuristic rename candidates without removing original changes", () => {
        const oldSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["name", "category"],
                                            properties: {
                                                name: { type: "string" },
                                                category: { type: "string" },
                                                price: { type: "number" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                "/users": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                userName: { type: "string" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const newSpec = {
            paths: {
                "/products": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                productName: { type: "string" },
                                                price: { type: "number" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                "/users": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                userName: { type: "string" },
                                                categoryLabel: { type: "string" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };

        const result = compareSpecifications(oldSpec, newSpec);
        const nameRemoved = result.changes.find((c) => c.property === "name" && c.path === "/products");
        const nameAdded = result.changes.find((c) => c.property === "productName" && c.path === "/products");
        const categoryRemoved = result.changes.find((c) => c.property === "category" && c.path === "/products");

        assert.ok(nameRemoved);
        assert.ok(nameAdded);
        assert.ok(nameRemoved.renameCandidate);
        assert.equal(nameRemoved.renameCandidate.property, "productName");
        assert.equal(nameRemoved.renameCandidate.isHeuristic, true);
        assert.ok(nameRemoved.renameCandidate.reasons.length > 0);

        // Must NOT match across unrelated /users endpoint
        assert.equal(categoryRemoved.renameCandidate, undefined);
    });

    test("does not mutate frozen inputs, produces JSON-safe output, and generates deterministic changeIds", () => {
        const oldSpec = deepFreeze({
            paths: {
                "/orders": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            required: ["amount"],
                                            properties: { amount: { type: "number" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
        const newSpec = deepFreeze({
            paths: {
                "/orders": {
                    get: {
                        responses: {
                            "200": {
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: { amount: { type: "string" } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        const first = compareSpecifications(oldSpec, newSpec);
        const second = compareSpecifications(oldSpec, newSpec);

        assert.deepEqual(
            first.changes.map((c) => c.changeId),
            second.changes.map((c) => c.changeId)
        );
        assert.match(first.changes[0].changeId, /^chg_[0-9a-f]{16}$/);
        assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
    });

    test("rejects malformed specifications cleanly", () => {
        assert.throws(() => compareSpecifications(null, {}), /Invalid OpenAPI specification/);
        assert.throws(() => compareSpecifications([], {}), /Invalid OpenAPI specification/);
        assert.throws(
            () => compareEndpoints({ paths: "bad" }, { paths: {} }),
            /paths must be an object/
        );
        assert.throws(
            () => compareEndpoints({ paths: {} }, { paths: [] }),
            /paths must be an object/
        );
    });

    test("Comparison model allows optional newSpecification for backward compatibility", async () => {
        const baseDoc = {
            project: new mongoose.Types.ObjectId(),
            oldSpecification: new mongoose.Types.ObjectId(),
            oldVersion: "1.0.0",
            newVersion: "2.0.0",
            compatibility: "BREAKING",
            comparedBy: new mongoose.Types.ObjectId()
        };

        // Historical record without newSpecification remains valid
        const legacy = new Comparison(baseDoc);
        await assert.doesNotReject(() => legacy.validate());
        assert.equal(legacy.newSpecification, undefined);

        // New record retains newSpecification
        const newSpecId = new mongoose.Types.ObjectId();
        const enriched = new Comparison({ ...baseDoc, newSpecification: newSpecId });
        await assert.doesNotReject(() => enriched.validate());
        assert.equal(String(enriched.newSpecification), String(newSpecId));
    });
});
