import { test } from "node:test";
import assert from "node:assert/strict";

import {
    compareRequestCompatibility
} from "../src/services/comparisonEngine.js";


// Helper to generate request body specifications
const createSpec = (schema, required = false) => ({
    paths: {
        "/users": {
            post: {
                requestBody: {
                    required,
                    content: {
                        "application/json": {
                            schema
                        }
                    }
                }
            }
        }
    }
});


// Test 1: New required request property
test("Should detect newly added required property", () => {

    const oldSpec = createSpec({
        type: "object",
        properties: {
            name: { type: "string" }
        },
        required: ["name"]
    });

    const newSpec = createSpec({
        type: "object",
        properties: {
            name: { type: "string" },
            phone: { type: "string" }
        },
        required: ["name", "phone"]
    });

    const result = compareRequestCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "REQUEST_PROPERTY_ADDED" &&
            change.severity === "BREAKING"
    ));

});


// Test 2: New optional property
test("Should detect newly added optional property", () => {

    const oldSpec = createSpec({
        type: "object",
        properties: {
            name: { type: "string" }
        }
    });

    const newSpec = createSpec({
        type: "object",
        properties: {
            name: { type: "string" },
            age: { type: "integer" }
        }
    });

    const result = compareRequestCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "REQUEST_PROPERTY_ADDED" &&
            change.severity === "NON_BREAKING"
    ));

});


// Test 3: Request property type changed
test("Should detect request property type change", () => {

    const oldSpec = createSpec({
        type: "object",
        properties: {
            age: { type: "integer" }
        }
    });

    const newSpec = createSpec({
        type: "object",
        properties: {
            age: { type: "string" }
        }
    });

    const result = compareRequestCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change => change.type === "REQUEST_PROPERTY_TYPE_CHANGED"
    ));

});


// Test 4: Newly required query parameter
test("Should detect newly added required query parameter", () => {

    const oldSpec = {
        paths: {
            "/users": {
                get: {
                    parameters: []
                }
            }
        }
    };

    const newSpec = {
        paths: {
            "/users": {
                get: {
                    parameters: [
                        {
                            name: "status",
                            in: "query",
                            required: true,
                            schema: {
                                type: "string"
                            }
                        }
                    ]
                }
            }
        }
    };

    const result = compareRequestCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "REQUEST_PARAMETER_ADDED" &&
            change.severity === "BREAKING"
    ));

});


// Test 5: Request parameter becomes required
test("Should detect optional parameter becoming required", () => {

    const oldSpec = {
        paths: {
            "/users": {
                get: {
                    parameters: [
                        {
                            name: "status",
                            in: "query",
                            required: false,
                            schema: { type: "string" }
                        }
                    ]
                }
            }
        }
    };

    const newSpec = {
        paths: {
            "/users": {
                get: {
                    parameters: [
                        {
                            name: "status",
                            in: "query",
                            required: true,
                            schema: { type: "string" }
                        }
                    ]
                }
            }
        }
    };

    const result = compareRequestCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change => change.type === "REQUEST_PARAMETER_REQUIRED"
    ));

});


// Test 6: No request changes
test("Should return zero changes for identical request schemas", () => {

    const schema = {
        type: "object",
        properties: {
            name: { type: "string" }
        },
        required: ["name"]
    };

    const oldSpec = createSpec(schema);
    const newSpec = createSpec(schema);

    const result = compareRequestCompatibility(oldSpec, newSpec);

    assert.equal(result.totalChanges, 0);

});