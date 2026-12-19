# ContractGuard - Comparison Engine

## Overview

The comparison engine identifies API contract changes
between two OpenAPI specifications.

## Batch 1: Endpoint Comparison

Implemented functionality:

1. Extract API paths.
2. Extract supported HTTP methods.
3. Detect removed endpoints.
4. Detect added endpoints.
5. Detect removed HTTP methods.
6. Detect added HTTP methods.

## Classification Rules

| Change | Classification |
|---|---|
| Endpoint removed | Breaking |
| Endpoint added | Non-breaking |
| HTTP method removed | Breaking |
| HTTP method added | Non-breaking |

## Testing

Tests are implemented using Node.js built-in test runner.

Run:

node --test test-specs/comparisonEngine.test.js