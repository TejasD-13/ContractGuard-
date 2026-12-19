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

node --test test-specs/comparisonEngine.test.js test-specs/requestCompatibility.test.js test-specs/responseCompatibility.test.js


✔ Should detect removed endpoint (1.2677ms)
✔ Should detect added endpoint (0.1474ms)
✔ Should detect removed HTTP method (0.1789ms)
✔ Should detect added HTTP method (0.1251ms)
✔ Should return zero changes for identical endpoints (0.175ms)
✔ Should reject invalid specification (0.37ms)
✔ Should detect newly added required property (1.4482ms)
✔ Should detect newly added optional property (0.7698ms)
✔ Should detect request property type change (0.2185ms)
✔ Should detect newly added required query parameter (0.2306ms)
✔ Should detect optional parameter becoming required (0.2625ms)
✔ Should return zero changes for identical request schemas (0.1741ms)
✔ Should detect added response status code (1.5367ms)
✔ Should detect removed response status code (0.797ms)
✔ Should detect added response property (0.3113ms)
✔ Should detect removed required response property (0.1903ms)
✔ Should detect response property type change (0.2702ms)
✔ Should return zero changes for identical responses (0.2192ms)
ℹ tests 18
ℹ suites 0
ℹ pass 18
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 87.6917