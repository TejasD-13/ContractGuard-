import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { CODE_ANALYSIS_LIMITS } from "../../src/config/codeAnalysisConfig.js";
import { CodeAnalysisError } from "../../src/services/codeAnalysis/astParserError.js";
import {
    ARRAY_ELEMENT_SEGMENT,
    createSchemaResolver,
    decodeJsonPointer,
    normalizeSchema,
    normalizeSchemaType,
    resolveLocalRef
} from "../../src/services/codeAnalysis/correlation/schemaResolver.js";

const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze(value[key]);
        }
    }
    return value;
};

describe("OpenAPI schema resolver", () => {
    test("1. resolves local $ref including chained references and repeated non-cyclic refs", () => {
        const spec = deepFreeze({
            openapi: "3.0.3",
            components: {
                schemas: {
                    Address: {
                        type: "object",
                        required: ["city"],
                        properties: {
                            city: { type: "string" }
                        }
                    },
                    AddressAlias: {
                        $ref: "#/components/schemas/Address"
                    },
                    Order: {
                        type: "object",
                        properties: {
                            billing: { $ref: "#/components/schemas/Address" },
                            shipping: { $ref: "#/components/schemas/AddressAlias" }
                        }
                    }
                }
            }
        });

        const result = normalizeSchema({ $ref: "#/components/schemas/Order" }, { spec });

        assert.equal(result.warnings.length, 0);
        assert.equal(result.metadata.circularRefCount, 0);
        assert.equal(result.metadata.refExpansions, 4);
        assert.equal(result.schema.properties.billing.properties.city.primaryType, "string");
        assert.equal(result.schema.properties.shipping.properties.city.primaryType, "string");
        assert.deepEqual(result.schema.properties.billing.required, ["city"]);
    });

    test("2. decodes RFC 6901 escaped and percent-encoded JSON Pointer segments", () => {
        const decoded = decodeJsonPointer("#/components/schemas/a~1b%20c/properties/x~01y");
        assert.equal(decoded.ok, true);
        assert.deepEqual(decoded.segments, [
            "components",
            "schemas",
            "a/b c",
            "properties",
            "x~1y"
        ]);

        const spec = {
            components: {
                schemas: {
                    "a/b c": {
                        type: "object",
                        properties: {
                            "tilde~key": { type: "string" }
                        }
                    }
                }
            }
        };

        const resolved = resolveLocalRef(spec, "#/components/schemas/a~1b%20c/properties/tilde~0key");
        assert.equal(resolved.ok, true);
        assert.deepEqual(resolved.target, { type: "string" });
    });

    test("3. reports missing local references with structured warning", () => {
        const spec = { components: { schemas: {} } };
        const result = normalizeSchema({ $ref: "#/components/schemas/DoesNotExist" }, { spec });

        assert.equal(result.schema.isTruncated, true);
        assert.equal(result.metadata.missingRefCount, 1);
        assert.equal(result.warnings[0].code, "MISSING_REF_TARGET");
        assert.equal(result.warnings[0].ref, "#/components/schemas/DoesNotExist");
    });

    test("4. strictly rejects HTTP, HTTPS, file, and relative external references", () => {
        const externalRefs = [
            "http://example.com/schema.json",
            "https://example.com/openapi.yaml#/components/schemas/User",
            "file:///etc/passwd",
            "./other.yaml#/components/schemas/Item",
            "../shared.json",
            "//cdn.example.com/schema.json"
        ];

        for (const ref of externalRefs) {
            const result = normalizeSchema({ $ref: ref }, { spec: { components: {} } });
            assert.equal(result.schema.isTruncated, true, `Expected truncated for ${ref}`);
            assert.equal(result.metadata.externalRefRejectedCount, 1, `Expected rejection for ${ref}`);
            assert.equal(result.warnings[0].code, "EXTERNAL_REF_REJECTED", `Expected code for ${ref}`);
        }
    });

    test("5. handles circular self-references safely with warning", () => {
        const spec = deepFreeze({
            components: {
                schemas: {
                    Node: {
                        type: "object",
                        properties: {
                            value: { type: "string" },
                            next: { $ref: "#/components/schemas/Node" }
                        }
                    }
                }
            }
        });

        const result = normalizeSchema({ $ref: "#/components/schemas/Node" }, { spec });

        assert.equal(result.schema.properties.value.primaryType, "string");
        assert.equal(result.schema.properties.next.isCircular, true);
        assert.equal(result.metadata.circularRefCount, 1);
        assert.ok(result.warnings.some((w) => w.code === "CIRCULAR_SCHEMA_REFERENCE"));
    });

    test("6. handles mutual circular references (A -> B -> A) and circular JS object references", () => {
        const spec = {
            components: {
                schemas: {
                    A: {
                        type: "object",
                        properties: {
                            b: { $ref: "#/components/schemas/B" }
                        }
                    },
                    B: {
                        type: "object",
                        properties: {
                            a: { $ref: "#/components/schemas/A" }
                        }
                    }
                }
            }
        };

        const refResult = normalizeSchema({ $ref: "#/components/schemas/A" }, { spec });
        assert.equal(refResult.schema.properties.b.properties.a.isCircular, true);
        assert.equal(refResult.metadata.circularRefCount, 1);

        // Simulate a pre-dereferenced circular object graph without $ref strings
        const circularObj = { type: "object", properties: {} };
        circularObj.properties.self = circularObj;
        const objResult = normalizeSchema(circularObj);
        assert.equal(objResult.schema.properties.self.isCircular, true);
        assert.equal(objResult.metadata.circularRefCount, 1);
    });

    test("7. resolves nested objects even when type: 'object' is omitted", () => {
        const schema = {
            properties: {
                profile: {
                    required: ["displayName"],
                    properties: {
                        displayName: { type: "string" }
                    }
                }
            }
        };

        const result = normalizeSchema(schema);
        assert.equal(result.schema.primaryType, "object");
        assert.equal(result.schema.inferredObject, true);
        assert.equal(result.schema.properties.profile.primaryType, "object");
        assert.equal(result.schema.properties.profile.inferredObject, true);
        assert.equal(
            result.schema.properties.profile.properties.displayName.primaryType,
            "string"
        );
    });

    test("8. normalizes arrays of objects with ARRAY_ELEMENT path segments", () => {
        const schema = {
            type: "array",
            items: {
                type: "object",
                properties: {
                    name: { type: "string" },
                    price: { type: "number" }
                }
            }
        };

        const result = normalizeSchema(schema);
        assert.equal(result.schema.primaryType, "array");
        assert.ok(result.schema.items);
        assert.equal(result.schema.items.path, "[]");
        assert.deepEqual(result.schema.items.pathSegments, [ARRAY_ELEMENT_SEGMENT]);
        assert.equal(result.schema.items.properties.name.path, "[].name");
        assert.equal(result.schema.items.properties.price.path, "[].price");
    });

    test("9. normalizes nested arrays, objects containing arrays, and warns on prefixItems", () => {
        const schema = {
            type: "object",
            properties: {
                matrix: {
                    type: "array",
                    items: {
                        type: "array",
                        items: { type: "integer" }
                    }
                },
                tuple: {
                    type: "array",
                    prefixItems: [{ type: "string" }, { type: "number" }]
                }
            }
        };

        const result = normalizeSchema(schema);
        assert.equal(result.schema.properties.matrix.items.items.path, "matrix[][]");
        assert.equal(result.schema.properties.matrix.items.items.primaryType, "integer");
        assert.equal(result.schema.properties.tuple.hasUnsupportedPrefixItems, true);
        assert.ok(result.warnings.some((w) => w.code === "UNSUPPORTED_PREFIX_ITEMS"));
    });

    test("10. merges allOf object properties, unions required arrays, and warns on conflicting types", () => {
        const spec = {
            components: {
                schemas: {
                    Base: {
                        type: "object",
                        required: ["id", "name"],
                        properties: {
                            id: { type: "string" },
                            name: { type: "string" }
                        }
                    },
                    Extended: {
                        allOf: [
                            { $ref: "#/components/schemas/Base" },
                            {
                                type: "object",
                                required: ["name", "price"],
                                properties: {
                                    price: { type: "number" },
                                    id: { type: "integer" }
                                }
                            }
                        ]
                    }
                }
            }
        };

        const result = normalizeSchema({ $ref: "#/components/schemas/Extended" }, { spec });
        assert.equal(result.schema.mergedFromAllOf, true);
        assert.deepEqual(result.schema.required, ["id", "name", "price"]);
        assert.ok(Object.hasOwn(result.schema.properties, "id"));
        assert.ok(Object.hasOwn(result.schema.properties, "name"));
        assert.ok(Object.hasOwn(result.schema.properties, "price"));
        assert.ok(result.warnings.some((w) => w.code === "ALL_OF_PROPERTY_TYPE_CONFLICT"));
    });

    test("11. retains separate oneOf branches without flattening", () => {
        const spec = {
            components: {
                schemas: {
                    Cat: { type: "object", properties: { meow: { type: "boolean" } } },
                    Dog: { type: "object", properties: { bark: { type: "boolean" } } }
                }
            }
        };

        const result = normalizeSchema(
            {
                oneOf: [
                    { $ref: "#/components/schemas/Cat" },
                    { $ref: "#/components/schemas/Dog" }
                ]
            },
            { spec }
        );

        assert.deepEqual(Object.keys(result.schema.properties), []);
        assert.equal(result.schema.oneOf.length, 2);
        assert.equal(result.schema.oneOf[0].branchIndex, 0);
        assert.equal(result.schema.oneOf[0].ref, "#/components/schemas/Cat");
        assert.equal(result.schema.oneOf[0].schema.properties.meow.primaryType, "boolean");
        assert.equal(result.schema.oneOf[1].branchIndex, 1);
        assert.equal(result.schema.oneOf[1].ref, "#/components/schemas/Dog");
        assert.equal(result.schema.oneOf[1].schema.properties.bark.primaryType, "boolean");
    });

    test("12. retains separate anyOf branches without flattening", () => {
        const result = normalizeSchema({
            anyOf: [
                { type: "string" },
                { type: "object", properties: { code: { type: "integer" } } }
            ]
        });

        assert.deepEqual(Object.keys(result.schema.properties), []);
        assert.equal(result.schema.anyOf.length, 2);
        assert.equal(result.schema.anyOf[0].branchIndex, 0);
        assert.equal(result.schema.anyOf[0].schema.primaryType, "string");
        assert.equal(result.schema.anyOf[1].branchIndex, 1);
        assert.equal(result.schema.anyOf[1].schema.properties.code.primaryType, "integer");
    });

    test("13. normalizes OpenAPI 3.0 nullable: true schemas", () => {
        const normalized = normalizeSchemaType({ type: "string", nullable: true });
        assert.deepEqual(normalized, {
            types: ["string"],
            primaryType: "string",
            nullable: true,
            inferredObject: false
        });

        const spec = {
            components: {
                schemas: {
                    Tag: { type: "string" }
                }
            }
        };
        const refNullable = normalizeSchema(
            { $ref: "#/components/schemas/Tag", nullable: true },
            { spec }
        );
        assert.equal(refNullable.schema.primaryType, "string");
        assert.equal(refNullable.schema.nullable, true);
    });

    test("14. normalizes OpenAPI 3.1 type arrays including null", () => {
        const nullableString = normalizeSchemaType({ type: ["string", "null"] });
        assert.deepEqual(nullableString, {
            types: ["string"],
            primaryType: "string",
            nullable: true,
            inferredObject: false
        });

        const unionType = normalizeSchemaType({ type: ["string", "integer", "null"] });
        assert.deepEqual(unionType, {
            types: ["string", "integer"],
            primaryType: null,
            nullable: true,
            inferredObject: false
        });

        const onlyNull = normalizeSchemaType({ type: "null" });
        assert.deepEqual(onlyNull, {
            types: [],
            primaryType: null,
            nullable: true,
            inferredObject: false
        });
    });

    test("15. enforces maxDepth limit with structured warning", () => {
        const deepSchema = {
            type: "object",
            properties: {
                a: {
                    type: "object",
                    properties: {
                        b: {
                            type: "object",
                            properties: {
                                c: { type: "string" }
                            }
                        }
                    }
                }
            }
        };

        const result = normalizeSchema(deepSchema, { maxDepth: 2 });
        assert.equal(result.metadata.depthLimitExceeded, true);
        assert.equal(result.schema.properties.a.properties.b.isTruncated, false);
        assert.equal(result.schema.properties.a.properties.b.properties.c.isTruncated, true);
        assert.ok(result.warnings.some((w) => w.code === "MAX_SCHEMA_DEPTH_EXCEEDED"));
    });

    test("16. enforces maxRefExpansions limit with structured warning", () => {
        const spec = {
            components: {
                schemas: {
                    Item: { type: "string" }
                }
            }
        };
        const schema = {
            type: "object",
            properties: {
                p1: { $ref: "#/components/schemas/Item" },
                p2: { $ref: "#/components/schemas/Item" },
                p3: { $ref: "#/components/schemas/Item" }
            }
        };

        const result = normalizeSchema(schema, { spec, maxRefExpansions: 2 });
        assert.equal(result.metadata.refExpansions, 2);
        assert.equal(result.metadata.refLimitExceeded, true);
        assert.equal(result.schema.properties.p3.isTruncated, true);
        assert.ok(result.warnings.some((w) => w.code === "REF_EXPANSION_LIMIT_EXCEEDED"));
    });

    test("17. rejects invalid configuration limit values", () => {
        const invalidDepths = [0, -1, 1.5, NaN, Infinity, "5", CODE_ANALYSIS_LIMITS.MAX_OPENAPI_SCHEMA_DEPTH + 1];
        for (const bad of invalidDepths) {
            assert.throws(
                () => normalizeSchema({}, { maxDepth: bad }),
                (err) => err instanceof CodeAnalysisError && err.code === "INVALID_LIMIT"
            );
        }

        assert.throws(
            () => normalizeSchema({}, { maxRefExpansions: CODE_ANALYSIS_LIMITS.MAX_OPENAPI_REF_EXPANSIONS + 1 }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_LIMIT"
        );

        assert.throws(
            () => createSchemaResolver({}, { maxDepth: 0 }),
            (err) => err instanceof CodeAnalysisError && err.code === "INVALID_LIMIT"
        );

        const controller = new AbortController();
        controller.abort();
        assert.throws(
            () => normalizeSchema({ type: "string" }, { signal: controller.signal }),
            (err) => err instanceof CodeAnalysisError && err.code === "ANALYSIS_ABORTED"
        );
    });

    test("18. never mutates the original specification or schema", () => {
        const spec = {
            components: {
                schemas: {
                    Tag: { type: "string", nullable: true },
                    Product: {
                        properties: {
                            name: { type: "string" },
                            tag: { $ref: "#/components/schemas/Tag" }
                        }
                    }
                }
            }
        };
        const snapshot = JSON.stringify(spec);
        deepFreeze(spec);

        const resolver = createSchemaResolver(spec);
        const result = resolver.normalize({ $ref: "#/components/schemas/Product" });

        assert.equal(result.schema.properties.name.primaryType, "string");
        assert.equal(JSON.stringify(spec), snapshot);
    });

    test("19. returns strictly JSON-safe output including arbitrary property names like __proto__", () => {
        const schema = {
            type: "object",
            properties: {
                constructor: { type: "string" }
            }
        };
        Object.defineProperty(schema.properties, "__proto__", {
            value: { type: "number" },
            enumerable: true,
            configurable: true
        });

        const result = normalizeSchema(schema);
        const serialized = JSON.stringify(result);
        const roundTripped = JSON.parse(serialized);

        assert.equal(Object.getPrototypeOf(result.schema.properties), Object.prototype);
        assert.equal(Object.hasOwn(result.schema.properties, "__proto__"), true);
        assert.equal(Object.hasOwn(result.schema.properties, "constructor"), true);
        assert.equal(result.schema.properties.constructor.primaryType, "string");
        assert.equal(roundTripped.metadata.warningCount, 0);
        assert.equal(roundTripped.schema.properties.constructor.primaryType, "string");
    });
});
