# ContractGuard – Comparison Engine

## 1. Overview

The ContractGuard comparison engine identifies API contract changes between two OpenAPI specifications.

It analyzes endpoint definitions, HTTP methods, request compatibility, and response compatibility. Detected changes are classified according to their compatibility impact.

The comparison engine is implemented in:

`backend/src/services/comparisonEngine.js`

## 2. Implemented Functionality

### Batch 1: Endpoint Comparison

The engine supports:

1. Extracting API paths.
2. Extracting supported HTTP methods.
3. Detecting removed endpoints.
4. Detecting added endpoints.
5. Detecting removed HTTP methods.
6. Detecting added HTTP methods.

### Batch 2: Request Compatibility

The engine analyzes request-related changes, including:

1. Newly added required properties.
2. Newly added optional properties.
3. Request property type changes.
4. Newly added required query parameters.
5. Optional parameters becoming required.
6. Identical request schemas.

### Batch 3: Response Compatibility

The engine analyzes response-related changes, including:

1. Added response status codes.
2. Removed response status codes.
3. Added response properties.
4. Removed required response properties.
5. Response property type changes.
6. Identical response schemas.

## 3. Change Classification

The engine uses three change severity categories:

- `BREAKING`
- `NON_BREAKING`
- `POTENTIALLY_BREAKING`

### Endpoint Classification

| Change | Classification |
|---|---|
| Endpoint removed | BREAKING |
| Endpoint added | NON_BREAKING |
| HTTP method removed | BREAKING |
| HTTP method added | NON_BREAKING |

Request and response changes are classified according to their compatibility implications.

## 4. Comparison Output

A comparison records information such as:

- Old specification version.
- New specification version.
- Overall compatibility result.
- Total detected changes.
- Summary of breaking, non-breaking, and potentially breaking changes.
- Individual change details.

Individual changes include information such as change type, severity, API path, HTTP method, and a descriptive message.

Comparison results are persisted and can be retrieved through the Comparison History and Comparison Details APIs.

## 5. Testing

Tests use the built-in Node.js test runner.

### Run Comparison Engine Tests

Execute from the backend directory:

```bash
node --test test-specs/comparisonEngine.test.js test-specs/requestCompatibility.test.js test-specs/responseCompatibility.test.js
```

### Recorded Test Results

The supplied test execution reported:

| Metric | Result |
|---|---:|
| Total tests | 18 |
| Passed | 18 |
| Failed | 0 |
| Skipped | 0 |
| Cancelled | 0 |

The tests cover endpoint detection, request compatibility, response compatibility, and identical-schema scenarios.

## 6. Known Limitations

The current comparison engine has limitations that should be considered when interpreting results:

- Advanced `$ref` resolution and comparison scenarios require further improvement.
- Path-level parameters are not comprehensively handled.
- Complex schema constructs such as `oneOf`, `anyOf`, and `allOf` require additional support.
- Array-specific schema compatibility requires further improvement.
- Advanced schema constraints are not comprehensively compared.
- Exact path matching is used; semantically equivalent but differently represented paths may not match.

These limitations mean that comparison results should be reviewed before using them as the sole basis for API compatibility decisions.

## 7. Future Improvements

Potential improvements include:

1. More comprehensive OpenAPI reference resolution.
2. Support for advanced schema composition.
3. Improved array and nested object compatibility analysis.
4. More complete parameter compatibility checks.
5. Expanded test coverage for complex OpenAPI specifications.