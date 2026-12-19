# ContractGuard – Testing Documentation

## 1. Overview

ContractGuard uses Node.js's built-in test runner (`node:test`) and assertion library (`node:assert/strict`) for automated backend testing.

The tests cover API specification comparison, request and response compatibility, consumer impact analysis, and migration suggestion generation.

## 2. Automated Test Coverage

### 2.1 Specification Comparison

| Test Scenario | Expected Result |
|---|---|
| Removed endpoint | Detect endpoint removal |
| Added endpoint | Detect endpoint addition |
| Removed HTTP method | Detect method removal |
| Added HTTP method | Detect method addition |
| Identical endpoints | Return zero changes |
| Invalid specification | Reject invalid input |
| Identical specifications | Return backward-compatible classification |
| Breaking changes | Identify breaking compatibility |
| Endpoint addition | Identify backward-compatible changes |
| Potentially breaking changes | Identify potentially breaking compatibility |
| Combined comparison modules | Combine detected changes correctly |

### 2.2 Request Compatibility

| Test Scenario | Expected Result |
|---|---|
| Newly added required property | Detect breaking change |
| Newly added optional property | Detect non-breaking change |
| Request property type change | Detect type change |
| Newly added required query parameter | Detect breaking change |
| Optional parameter becoming required | Detect breaking change |
| Identical request schemas | Return zero changes |

### 2.3 Response Compatibility

| Test Scenario | Expected Result |
|---|---|
| Added response status code | Detect status code addition |
| Removed response status code | Detect status code removal |
| Added response property | Detect property addition |
| Removed required response property | Detect breaking change |
| Response property type change | Detect type change |
| Identical responses | Return zero changes |

### 2.4 Consumer Registry and Impact Analysis

| Test Scenario | Expected Result |
|---|---|
| Breaking endpoint removal | Identify affected consumer |
| Breaking HTTP method removal | Identify affected consumer |
| Potentially breaking change | Assign MEDIUM risk |
| Non-breaking change | Ignore during impact analysis |
| Unrelated consumer | Remain unaffected |
| Multiple affected endpoints | Report all affected endpoints |

### 2.5 Migration Suggestions

| Test Scenario | Expected Result |
|---|---|
| Endpoint removal | Generate migration suggestion |
| HTTP method removal | Generate migration suggestion |
| Newly required request property | Generate migration suggestion |
| Request parameter type change | Generate migration suggestion |
| Response property removal | Generate migration suggestion |
| Non-breaking change | Ignore during suggestion generation |
| Multiple breaking changes | Generate multiple suggestions |
| Unsupported change type | Report unsupported change |
| Invalid changes input | Reject invalid input |
| Empty changes input | Return empty suggestions |

## 3. Running Automated Tests

Run the complete backend test suite from the backend directory:

```bash
node --test
```

The command executes the available Node.js test files.

## 4. Latest Automated Test Results

The latest recorded execution produced the following results:

| Metric | Result |
|---|---:|
| Total tests | 39 |
| Passed | 39 |
| Failed | 0 |
| Skipped | 0 |
| Cancelled | 0 |

**Status: All 39 backend tests passed.**

The execution completed successfully.

## 5. Manual API Verification

The Consumer Impact Analysis API was also verified using Postman.

A comparison between API versions v2 and v3 identified these breaking changes:

- Removal of the `/products` endpoint.
- Removal of the `GET` method from `/orders`.

A registered consumer named `Products Dashboard` depended on both affected endpoints.

The impact analysis API correctly reported:

| Metric | Result |
|---|---:|
| Total active consumers | 3 |
| Affected consumers | 1 |
| Unaffected consumers | 2 |
| Products Dashboard risk level | HIGH |

Both affected endpoints were associated with the consumer.

## 6. Testing Limitations

- Automated tests primarily cover backend comparison, compatibility, impact analysis, and migration suggestion services.
- Manual Postman verification covers selected API workflows.
- Full end-to-end integration testing has not been completed.
- Consumer impact analysis relies on manually registered endpoint dependencies.
- Impact results indicate potential compatibility risks and do not guarantee actual runtime failures.

## 7. Conclusion

The latest automated test execution successfully passed all 39 backend tests.

The tests cover the core comparison engine, request and response compatibility analysis, consumer impact analysis, and migration suggestion generation.

Manual API verification additionally confirmed the consumer impact analysis workflow using registered API dependencies.