import { test } from "node:test";
import assert from "node:assert/strict";

import {
    compareResponseCompatibility
} from "../src/services/comparisonEngine.js";


// Helper to generate response specifications
const createSpec = (responses) => ({
    paths: {
        "/users": {
            get: {
                responses
            }
        }
    }
});


// Test 1: Response status code added
test("Should detect added response status code", () => {

    const oldSpec = createSpec({
        "200": {
            description: "Success"
        }
    });

    const newSpec = createSpec({
        "200": {
            description: "Success"
        },
        "404": {
            description: "Not found"
        }
    });

    const result = compareResponseCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "RESPONSE_STATUS_ADDED" &&
            change.severity === "NON_BREAKING"
    ));

});


// Test 2: Response status code removed
test("Should detect removed response status code", () => {

    const oldSpec = createSpec({
        "200": {
            description: "Success"
        },
        "404": {
            description: "Not found"
        }
    });

    const newSpec = createSpec({
        "200": {
            description: "Success"
        }
    });

    const result = compareResponseCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "RESPONSE_STATUS_REMOVED" &&
            change.severity === "BREAKING"
    ));

});


// Test 3: Response property added
test("Should detect added response property", () => {

    const oldSpec = createSpec({
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            name: { type: "string" }
                        }
                    }
                }
            }
        }
    });

    const newSpec = createSpec({
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            name: { type: "string" },
                            age: { type: "integer" }
                        }
                    }
                }
            }
        }
    });

    const result = compareResponseCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "RESPONSE_PROPERTY_ADDED" &&
            change.severity === "NON_BREAKING"
    ));

});


// Test 4: Required response property removed
test("Should detect removed required response property", () => {

    const oldSpec = createSpec({
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            name: { type: "string" },
                            email: { type: "string" }
                        },
                        required: ["name", "email"]
                    }
                }
            }
        }
    });

    const newSpec = createSpec({
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            name: { type: "string" }
                        },
                        required: ["name"]
                    }
                }
            }
        }
    });

    const result = compareResponseCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "RESPONSE_PROPERTY_REMOVED" &&
            change.severity === "BREAKING"
    ));

});


// Test 5: Response property type changed
test("Should detect response property type change", () => {

    const oldSpec = createSpec({
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            age: { type: "integer" }
                        }
                    }
                }
            }
        }
    });

    const newSpec = createSpec({
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            age: { type: "string" }
                        }
                    }
                }
            }
        }
    });

    const result = compareResponseCompatibility(oldSpec, newSpec);

    assert.ok(result.changes.some(
        change =>
            change.type === "RESPONSE_PROPERTY_TYPE_CHANGED" &&
            change.severity === "POTENTIALLY_BREAKING"
    ));

});


// Test 6: Identical response specifications
test("Should return zero changes for identical responses", () => {

    const responses = {
        "200": {
            description: "Success",
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            name: { type: "string" }
                        },
                        required: ["name"]
                    }
                }
            }
        }
    };

    const oldSpec = createSpec(responses);
    const newSpec = createSpec(responses);

    const result = compareResponseCompatibility(oldSpec, newSpec);

    assert.equal(result.totalChanges, 0);

});