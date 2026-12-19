## Consumer Registry and Impact Analysis Testing

### Overview

The Consumer Registry and Impact Analysis module was tested to verify that ContractGuard can identify registered API consumers affected by breaking changes in an API specification.

The tests use Node.js's built-in test runner (`node:test`) and assertion library (`node:assert/strict`).

### Automated Test Coverage

The following scenarios are covered:

| Test Case | Description | Expected Result |
|---|---|---|
| Breaking endpoint removal | Consumer depends on an endpoint that was removed | Consumer identified with HIGH risk |
| Breaking HTTP method removal | Consumer uses an HTTP method that was removed | Consumer identified with HIGH risk |
| Potentially breaking change | Consumer depends on an endpoint with a potentially breaking change | Consumer identified with MEDIUM risk |
| Non-breaking change | Consumer depends on a newly added endpoint | No impact reported |
| Unrelated consumer | Consumer does not depend on the changed endpoint | Consumer remains unaffected |
| Multiple affected endpoints | Consumer depends on multiple endpoints affected by breaking changes | All affected endpoints reported |

### Test File

`backend/tests/impactAnalysisService.test.js`

### Test Execution

Run the following command from the backend directory:

```bash
node --test tests/impactAnalysisService.test.js
```

To execute the complete backend test suite:

```bash
node --test
```

### Test Results

| Metric | Result |
|---|---:|
| Total backend tests | 29 |
| Passed | 29 |
| Failed | 0 |

**Status:** All 29 backend tests passed.

### Manual API Verification

The impact analysis API was also tested using Postman.

A comparison between API versions v2 and v3 identified the following breaking changes:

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

Both affected endpoints were correctly associated with the consumer.

### Conclusion

The automated and manual tests verified that the impact analysis module correctly matches registered consumer dependencies against breaking and potentially breaking API changes.

The analysis is based on manually registered endpoint dependencies and does not guarantee that an application will experience an actual runtime failure.