import { test } from "node:test";
import assert from "node:assert/strict";

import {
    compareSpecifications
} from "../src/services/comparisonEngine.js";


// Helper to create a basic OpenAPI specification
const createSpec = (paths) => ({
    openapi: "3.0.0",
    info: {
        title: "User API",
        version: "1.0.0"
    },
    paths
});


// Test 1: Identical specifications
test("Should return backward compatible for identical specifications", () => {

    const spec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success"
                    }
                }
            }
        }
    });

    const result = compareSpecifications(spec, spec);

    assert.equal(result.totalChanges, 0);

    assert.equal(
        result.compatibility,
        "BACKWARD_COMPATIBLE"
    );

});


// Test 2: Breaking endpoint removal
test("Should identify breaking compatibility", () => {

    const oldSpec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success"
                    }
                }
            }
        }
    });

    const newSpec = createSpec({});

    const result = compareSpecifications(oldSpec, newSpec);

    assert.equal(result.compatibility, "BREAKING");

    assert.equal(result.summary.breaking, 1);

});


// Test 3: Non-breaking endpoint addition
test("Should identify backward compatible endpoint addition", () => {

    const oldSpec = createSpec({});

    const newSpec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success"
                    }
                }
            }
        }
    });

    const result = compareSpecifications(oldSpec, newSpec);

    assert.equal(
        result.compatibility,
        "BACKWARD_COMPATIBLE"
    );

    assert.equal(result.summary.nonBreaking, 1);

});


// Test 4: Potentially breaking response property type change
test("Should identify potentially breaking changes", () => {

    const oldSpec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success",
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    properties: {
                                        age: {
                                            type: "integer"
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    const newSpec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success",
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    properties: {
                                        age: {
                                            type: "string"
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    const result = compareSpecifications(oldSpec, newSpec);

    assert.equal(
        result.compatibility,
        "POTENTIALLY_BREAKING"
    );

    assert.equal(result.summary.potentiallyBreaking, 1);

});


// Test 5: Combined changes
test("Should combine changes from all comparison modules", () => {

    const oldSpec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success",
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    properties: {
                                        age: {
                                            type: "integer"
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    const newSpec = createSpec({
        "/users": {
            get: {
                responses: {
                    "200": {
                        description: "Success",
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    properties: {
                                        age: {
                                            type: "string"
                                        },
                                        name: {
                                            type: "string"
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    const result = compareSpecifications(oldSpec, newSpec);

    assert.equal(result.totalChanges, 2);

    assert.equal(result.summary.nonBreaking, 1);

    assert.equal(result.summary.potentiallyBreaking, 1);

    assert.equal(
        result.compatibility,
        "POTENTIALLY_BREAKING"
    );

});