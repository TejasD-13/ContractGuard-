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

node --test test-specs/comparisonEngine.test.js test-specs/requestCompatibility.test.js

✔ Should detect removed endpoint (1.1174ms)
✔ Should detect added endpoint (0.1298ms)
✔ Should detect removed HTTP method (0.7163ms)
✔ Should detect added HTTP method (0.1184ms)
✔ Should return zero changes for identical endpoints (0.1659ms)
✔ Should reject invalid specification (0.3236ms)
✔ Should detect newly added required property (1.4125ms)
✔ Should detect newly added optional property (0.7659ms)
✔ Should detect request property type change (0.2088ms)
✔ Should detect newly added required query parameter (0.1744ms)
✔ Should detect optional parameter becoming required (0.2142ms)
✔ Should return zero changes for identical request schemas (0.143ms)
ℹ tests 12
ℹ suites 0
ℹ pass 12
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 73.9796
