import { test } from "node:test";
import assert from "node:assert/strict";

import {
    analyzeConsumerImpact
} from "../src/services/impactAnalysisService.js";


// Helper: Create a comparison object
const createComparison = (changes) => ({
    changes
});


// Helper: Create a consumer
const createConsumer = (
    id,
    name,
    environment,
    consumedEndpoints
) => ({
    _id: id,
    name,
    team: `${name} Team`,
    environment,
    consumedEndpoints
});


// Test 1: Breaking endpoint removal
test("Should identify consumers affected by endpoint removal", () => {

    const comparison = createComparison([
        {
            type: "ENDPOINT_REMOVED",
            severity: "BREAKING",
            path: "/products",
            method: null,
            message: "Endpoint /products was removed"
        }
    ]);

    const consumers = [
        createConsumer("1", "Products Dashboard", "PRODUCTION", [
            { path: "/products", method: "GET" }
        ])
    ];

    const result = analyzeConsumerImpact(comparison, consumers);

    assert.equal(result.totalConsumers, 1);
    assert.equal(result.affectedConsumers, 1);
    assert.equal(result.unaffectedConsumers, 0);

    assert.equal(result.impacts[0].riskLevel, "HIGH");
    assert.equal(
        result.impacts[0].affectedEndpoints[0].path,
        "/products"
    );
});


// Test 2: Breaking HTTP method removal
test("Should identify consumers affected by HTTP method removal", () => {

    const comparison = createComparison([
        {
            type: "METHOD_REMOVED",
            severity: "BREAKING",
            path: "/orders",
            method: "GET",
            message: "GET method was removed from /orders"
        }
    ]);

    const consumers = [
        createConsumer("1", "Order Dashboard", "PRODUCTION", [
            { path: "/orders", method: "GET" }
        ])
    ];

    const result = analyzeConsumerImpact(comparison, consumers);

    assert.equal(result.affectedConsumers, 1);
    assert.equal(result.impacts[0].riskLevel, "HIGH");

    assert.equal(
        result.impacts[0].affectedEndpoints[0].method,
        "GET"
    );
});


// Test 3: Potentially breaking changes
test("Should assign MEDIUM risk for potentially breaking changes", () => {

    const comparison = createComparison([
        {
            type: "RESPONSE_PROPERTY_TYPE_CHANGED",
            severity: "POTENTIALLY_BREAKING",
            path: "/users",
            method: "GET",
            message: "Response property type changed"
        }
    ]);

    const consumers = [
        createConsumer("1", "User Dashboard", "PRODUCTION", [
            { path: "/users", method: "GET" }
        ])
    ];

    const result = analyzeConsumerImpact(comparison, consumers);

    assert.equal(result.affectedConsumers, 1);
    assert.equal(result.impacts[0].riskLevel, "MEDIUM");
});


// Test 4: Non-breaking changes should not affect consumers
test("Should ignore non-breaking changes during impact analysis", () => {

    const comparison = createComparison([
        {
            type: "ENDPOINT_ADDED",
            severity: "NON_BREAKING",
            path: "/products",
            method: "GET",
            message: "New endpoint added"
        }
    ]);

    const consumers = [
        createConsumer("1", "Products Dashboard", "PRODUCTION", [
            { path: "/products", method: "GET" }
        ])
    ];

    const result = analyzeConsumerImpact(comparison, consumers);

    assert.equal(result.totalConsumers, 1);
    assert.equal(result.affectedConsumers, 0);
    assert.equal(result.unaffectedConsumers, 1);
    assert.equal(result.impacts.length, 0);
});


// Test 5: Unrelated consumers should remain unaffected
test("Should leave consumers with unrelated dependencies unaffected", () => {

    const comparison = createComparison([
        {
            type: "ENDPOINT_REMOVED",
            severity: "BREAKING",
            path: "/products",
            method: null,
            message: "Endpoint /products was removed"
        }
    ]);

    const consumers = [
        createConsumer("1", "Products Dashboard", "PRODUCTION", [
            { path: "/products", method: "GET" }
        ]),

        createConsumer("2", "User Dashboard", "STAGING", [
            { path: "/users", method: "GET" }
        ])
    ];

    const result = analyzeConsumerImpact(comparison, consumers);

    assert.equal(result.totalConsumers, 2);
    assert.equal(result.affectedConsumers, 1);
    assert.equal(result.unaffectedConsumers, 1);

    assert.equal(
        result.impacts[0].consumerName,
        "Products Dashboard"
    );
});


// Test 6: Multiple affected endpoints
test("Should report multiple affected endpoints for one consumer", () => {

    const comparison = createComparison([
        {
            type: "ENDPOINT_REMOVED",
            severity: "BREAKING",
            path: "/products",
            method: null,
            message: "Endpoint /products was removed"
        },
        {
            type: "METHOD_REMOVED",
            severity: "BREAKING",
            path: "/orders",
            method: "GET",
            message: "GET method was removed from /orders"
        }
    ]);

    const consumers = [
        createConsumer("1", "Products Dashboard", "PRODUCTION", [
            { path: "/products", method: "GET" },
            { path: "/orders", method: "GET" }
        ])
    ];

    const result = analyzeConsumerImpact(comparison, consumers);

    assert.equal(result.affectedConsumers, 1);
    assert.equal(result.impacts[0].riskLevel, "HIGH");

    assert.equal(
        result.impacts[0].affectedEndpoints.length,
        2
    );

    assert.deepEqual(
        result.impacts[0].affectedEndpoints.map(
            endpoint => endpoint.path
        ),
        ["/products", "/orders"]
    );
});