import { test } from "node:test";
import assert from "node:assert/strict";

import {
    generateMigrationSuggestions
} from "../src/services/migrationSuggestionService.js";


// Test 1: Endpoint removal
test("Should generate migration suggestions for endpoint removal", () => {

    const changes = [
        {
            type: "ENDPOINT_REMOVED",
            severity: "BREAKING",
            path: "/products",
            method: null
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 1);

    assert.equal(
        result.suggestions[0].changeType,
        "ENDPOINT_REMOVED"
    );

    assert.ok(result.suggestions[0].actions.length > 0);

});


// Test 2: Method removal
test("Should generate suggestions for method removal", () => {

    const changes = [
        {
            type: "METHOD_REMOVED",
            severity: "BREAKING",
            path: "/orders",
            method: "GET"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 1);

    assert.equal(
        result.suggestions[0].method,
        "GET"
    );

});


// Test 3: Required request property
test("Should generate suggestions for newly required request property", () => {

    const changes = [
        {
            type: "REQUEST_PROPERTY_REQUIRED",
            severity: "BREAKING",
            path: "/users",
            property: "email"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 1);

    assert.equal(
        result.suggestions[0].property,
        "email"
    );

});


// Test 4: Request parameter type change
test("Should generate suggestions for request parameter type changes", () => {

    const changes = [
        {
            type: "REQUEST_PARAMETER_TYPE_CHANGED",
            severity: "POTENTIALLY_BREAKING",
            path: "/users",
            method: "GET",
            parameter: "age",
            oldType: "integer",
            newType: "string"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 1);

    assert.equal(
        result.suggestions[0].severity,
        "POTENTIALLY_BREAKING"
    );

});


// Test 5: Response property removal
test("Should generate suggestions for response property removal", () => {

    const changes = [
        {
            type: "RESPONSE_PROPERTY_REMOVED",
            severity: "BREAKING",
            path: "/users",
            property: "age"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 1);

});


// Test 6: Ignore non-breaking changes
test("Should ignore non-breaking changes", () => {

    const changes = [
        {
            type: "ENDPOINT_ADDED",
            severity: "NON_BREAKING",
            path: "/products"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 0);

    assert.equal(result.totalUnsupportedChanges, 0);

});


// Test 7: Multiple changes
test("Should generate suggestions for multiple breaking changes", () => {

    const changes = [
        {
            type: "ENDPOINT_REMOVED",
            severity: "BREAKING",
            path: "/products"
        },
        {
            type: "METHOD_REMOVED",
            severity: "BREAKING",
            path: "/orders",
            method: "GET"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 2);

});


// Test 8: Unsupported change type
test("Should report unsupported change types", () => {

    const changes = [
        {
            type: "UNKNOWN_CHANGE",
            severity: "BREAKING",
            path: "/users"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 0);

    assert.equal(result.totalUnsupportedChanges, 1);

    assert.equal(
        result.unsupportedChanges[0].type,
        "UNKNOWN_CHANGE"
    );

});


// Test 9: Invalid input
test("Should reject invalid changes input", () => {

    assert.throws(
        () => generateMigrationSuggestions(null),
        {
            message: "Changes must be provided as an array"
        }
    );

});


// Test 10: Empty changes
test("Should return empty suggestions for empty changes", () => {

    const result = generateMigrationSuggestions([]);

    assert.equal(result.totalSuggestions, 0);

    assert.equal(result.totalUnsupportedChanges, 0);

    assert.deepEqual(result.suggestions, []);

});


// Test 11: Response property optional, nullability, composition, and non-breaking path param rename
test("Should generate suggestions for optional response properties, nullability, and composition changes", () => {
    const changes = [
        {
            type: "RESPONSE_PROPERTY_OPTIONAL",
            severity: "POTENTIALLY_BREAKING",
            path: "/products",
            method: "GET",
            property: "category"
        },
        {
            type: "RESPONSE_PROPERTY_NULLABILITY_CHANGED",
            severity: "POTENTIALLY_BREAKING",
            path: "/products",
            method: "GET",
            property: "description"
        },
        {
            type: "REQUEST_PROPERTY_NULLABILITY_CHANGED",
            severity: "BREAKING",
            path: "/products",
            method: "POST",
            property: "name"
        },
        {
            type: "RESPONSE_COMPOSITION_CHANGED",
            severity: "POTENTIALLY_BREAKING",
            path: "/orders",
            method: "GET"
        },
        {
            type: "REQUEST_COMPOSITION_CHANGED",
            severity: "BREAKING",
            path: "/orders",
            method: "POST"
        },
        {
            type: "PATH_TEMPLATE_PARAMETER_RENAMED",
            severity: "NON_BREAKING",
            path: "/products/{productId}",
            method: "GET"
        }
    ];

    const result = generateMigrationSuggestions(changes);

    assert.equal(result.totalSuggestions, 5);
    assert.equal(result.totalUnsupportedChanges, 0);
    assert.deepEqual(
        result.suggestions.map((s) => s.changeType),
        [
            "RESPONSE_PROPERTY_OPTIONAL",
            "RESPONSE_PROPERTY_NULLABILITY_CHANGED",
            "REQUEST_PROPERTY_NULLABILITY_CHANGED",
            "RESPONSE_COMPOSITION_CHANGED",
            "REQUEST_COMPOSITION_CHANGED"
        ]
    );
});