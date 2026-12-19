import { test } from "node:test";
import assert from "node:assert/strict";

import {
    compareEndpoints
} from "../src/services/comparisonEngine.js";


// Test 1: Removed endpoint
test("Should detect removed endpoint", () => {

    const oldSpec = {
        paths: {
            "/users": {
                get: {}
            }
        }
    };

    const newSpec = {
        paths: {}
    };

    const result = compareEndpoints(oldSpec, newSpec);

    assert.equal(result.totalChanges, 1);
    assert.equal(result.changes[0].type, "ENDPOINT_REMOVED");
    assert.equal(result.changes[0].severity, "BREAKING");

});


// Test 2: Added endpoint
test("Should detect added endpoint", () => {

    const oldSpec = {
        paths: {}
    };

    const newSpec = {
        paths: {
            "/products": {
                get: {}
            }
        }
    };

    const result = compareEndpoints(oldSpec, newSpec);

    assert.equal(result.totalChanges, 1);
    assert.equal(result.changes[0].type, "ENDPOINT_ADDED");
    assert.equal(result.changes[0].severity, "NON_BREAKING");

});


// Test 3: Removed HTTP method
test("Should detect removed HTTP method", () => {

    const oldSpec = {
        paths: {
            "/users": {
                get: {},
                post: {}
            }
        }
    };

    const newSpec = {
        paths: {
            "/users": {
                get: {}
            }
        }
    };

    const result = compareEndpoints(oldSpec, newSpec);

    assert.equal(result.totalChanges, 1);
    assert.equal(result.changes[0].type, "METHOD_REMOVED");
    assert.equal(result.changes[0].method, "POST");

});


// Test 4: Added HTTP method
test("Should detect added HTTP method", () => {

    const oldSpec = {
        paths: {
            "/users": {
                get: {}
            }
        }
    };

    const newSpec = {
        paths: {
            "/users": {
                get: {},
                post: {}
            }
        }
    };

    const result = compareEndpoints(oldSpec, newSpec);

    assert.equal(result.totalChanges, 1);
    assert.equal(result.changes[0].type, "METHOD_ADDED");

});


// Test 5: No changes
test("Should return zero changes for identical endpoints", () => {

    const oldSpec = {
        paths: {
            "/users": {
                get: {},
                post: {}
            }
        }
    };

    const newSpec = {
        paths: {
            "/users": {
                get: {},
                post: {}
            }
        }
    };

    const result = compareEndpoints(oldSpec, newSpec);

    assert.equal(result.totalChanges, 0);

});


// Test 6: Invalid specification
test("Should reject invalid specification", () => {

    assert.throws(() => {
        compareEndpoints(null, {});
    }, /Invalid OpenAPI specification/);

});