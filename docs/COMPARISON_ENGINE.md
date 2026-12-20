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

- External `$ref` references (`http`, `https`, `file`, relative files) are intentionally rejected with structured warnings.
- OpenAPI 3.1 `prefixItems` tuple schemas emit `UNSUPPORTED_PREFIX_ITEMS` and are not flattened.
- Advanced schema constraints (`enum`, `pattern`, `minLength`, `additionalProperties`, `discriminator`, `not`, `if`/`then`/`else`) are not yet compared.
- Duplicate/ambiguous normalized paths within a single specification emit `AMBIGUOUS_NORMALIZED_PATH` and only exact raw-path pairs are matched across specs.
- Heuristic `renameCandidate` annotations are strictly uncertain (`isHeuristic: true`) and must be verified manually.
- Newly emitted change types (e.g., `RESPONSE_PROPERTY_OPTIONAL`, `*_PROPERTY_NULLABILITY_CHANGED`, `*_COMPOSITION_CHANGED`, `PATH_TEMPLATE_PARAMETER_RENAMED`) fall into `unsupportedChanges` inside `migrationSuggestionService.js` until matching rules are added.
- Circular, unresolved, or depth/ref-truncated subtrees are skipped rather than compared to avoid false property removals.

These limitations mean that comparison results should be reviewed before using them as the sole basis for API compatibility decisions.

## 7. OpenAPI Schema Resolver (Phase 3, Batch 3.4.1)

A standalone, non-mutating OpenAPI schema resolver and normalizer is implemented at:

`backend/src/services/codeAnalysis/correlation/schemaResolver.js`

As of Batch 3.4.2, `comparisonEngine.js` reuses `createSchemaResolver()` (separate instances per specification) and `ARRAY_ELEMENT_SEGMENT`.

### Public Exports
- `ARRAY_ELEMENT_SEGMENT` — Frozen `{ kind: "ARRAY_ELEMENT", name: null, placeholder: "[]" }` path segment used consistently across array traversals.
- `decodeJsonPointer(ref)` — Validates local RFC 6901 pointers (`#` and `#/...`), percent-decodes segments, and unescapes `~1` → `/` before `~0` → `~`. Rejects `http://`, `https://`, `file://`, `ftp://`, `data:`, protocol-relative `//`, and non-`#` external references (`EXTERNAL_REF_REJECTED`).
- `resolveLocalRef(spec, ref)` — Resolves decoded local pointers against `spec` using `Object.hasOwn()` at every step and array bounds checks (never fetches external resources or traverses prototypes).
- `normalizeSchemaType(schema)` — Normalizes OpenAPI 3.0 `nullable: true`, OpenAPI 3.1 `type` arrays (including `"null"`), scalar `"null"`, and implicit objects (when `properties` exists without `type`).
- `normalizeSchema(schema, options)` — Returns strictly JSON-safe `{ schema, warnings, metadata }`.
  - Options: `{ spec, maxDepth, maxRefExpansions, signal, pathSegments, startDepth }`.
  - Limits validated via `resolvePositiveLimit()` against frozen `CODE_ANALYSIS_LIMITS` (`MAX_OPENAPI_SCHEMA_DEPTH: 16`, `MAX_OPENAPI_REF_EXPANSIONS: 1000`; `MAX_CORRELATIONS_PER_RUN: 5000` and `MAX_PATHS_PER_MATCH_INDEX: 2000` are also reserved for subsequent Batch 3.4 sub-batches).
  - Circular protection tracks both active `$ref` pointer strings and active raw object references on the current recursion path so cycles terminate safely (`CIRCULAR_SCHEMA_REFERENCE`) while repeated non-cyclic references resolve normally.
  - `allOf` merges compatible object properties and unions `required` arrays, emitting `ALL_OF_TYPE_CONFLICT` / `ALL_OF_PROPERTY_TYPE_CONFLICT` warnings on incompatible scalar types.
  - `oneOf` and `anyOf` retain separate indexed branches (`{ branchIndex, ref, schema }`) without flattening.
  - Arrays normalize `items` using `ARRAY_ELEMENT_SEGMENT`; `prefixItems` tuple schemas are not flattened and emit `UNSUPPORTED_PREFIX_ITEMS`.
  - Uses `Object.defineProperty()` when building output `properties` objects so arbitrary keys (e.g., `__proto__`) remain own data properties and serialize cleanly with `JSON.stringify()`.
- `createSchemaResolver(spec, defaultOptions)` — Returns `{ resolveRef, normalize }` bound to a specification document and pre-validated limits.

### Structured Warning Codes
- `EXTERNAL_REF_REJECTED`
- `INVALID_JSON_POINTER`
- `MISSING_REF_TARGET`
- `CIRCULAR_SCHEMA_REFERENCE`
- `MAX_SCHEMA_DEPTH_EXCEEDED`
- `REF_EXPANSION_LIMIT_EXCEEDED`
- `UNSUPPORTED_PREFIX_ITEMS`
- `ALL_OF_TYPE_CONFLICT` / `ALL_OF_PROPERTY_TYPE_CONFLICT`

### Unsupported Cases (Batch 3.4.1)
- External `$ref` fetching (`http`, `https`, `file`, relative external files).
- OpenAPI 3.1 `prefixItems` tuple flattening (emits warning only).
- Full schema-constraint normalization (e.g., `enum`, `pattern`, `minLength`, `additionalProperties`, `discriminator`, `not`, `if`/`then`/`else`).
- Integration into `comparisonEngine.js`, endpoint/property correlation, and persistence (deferred to later Batch 3.4 sub-batches).

### Schema Resolver Tests
```powershell
Set-Location D:\Frigga_Cloud_assessment\backend
node --test test-specs/codeAnalysis/schemaResolver.test.js
```

## 8. Enriched Comparison Engine (Phase 3, Batch 3.4.2)

- **Endpoint normalization & ambiguity:** `buildPathIndex()` collapses duplicate slashes, trims trailing slashes, normalizes `{param}` names to positional `{}` placeholders, respects `MAX_PATHS_PER_MATCH_INDEX`, preserves raw paths, and emits `AMBIGUOUS_NORMALIZED_PATH` warnings on duplicates within a spec. Parameter-name changes emit `PATH_TEMPLATE_PARAMETER_RENAMED` (`NON_BREAKING`) with `oldPath`, `newPath`, `oldValue`, and `newValue`.
- **Immutable `change.path` & full metadata:** `change.path` always holds the endpoint path. Operation-scoped changes always carry `method`. Deterministic SHA-256 `changeId` (`chg_<16hex>`), `direction`, `propertyPath`, `normalizedPropertyPath`, `propertySegments`, `oldValue`, `newValue`, `statusCode`, `contentType`, and `compositionContext` are attached additively while preserving every legacy field.
- **Schema resolver integration:** Separate `createSchemaResolver()` instances resolve local `$ref`s for schemas, parameters, request bodies, and responses, rejecting external references with warnings. `diffNormalizedSchemas()` compares implicit objects, `items` arrays (`ARRAY_ELEMENT_SEGMENT`), `allOf` merged objects, separate `oneOf`/`anyOf` branches (never flattened), type sets, nullability, and required flips (response required → optional is `POTENTIALLY_BREAKING`). Circular, unresolved, and truncated subtrees are skipped to prevent false removals.
- **Path-item parameters:** Path-level parameters are merged with operation-level overrides keyed by `in:name`.
- **Heuristic rename candidates:** `annotateRenameCandidates()` preserves original removal and addition records and attaches `renameCandidate: { property, propertyPath, isHeuristic: true, confidence, reasons }` only within the exact same `(direction, path, method, statusCode, contentType, parentPropertyPath, compositionContext)` scope when types are compatible and names match strongly.
- **`Comparison` model:** `backend/src/models/Comparison.js` now defines optional `newSpecification` (`ObjectId` ref to `Specification`), keeping legacy documents valid.
- **Verification:**
  ```powershell
  Set-Location D:\Frigga_Cloud_assessment\backend
  node --test test-specs/comparisonEngine.test.js test-specs/requestCompatibility.test.js test-specs/responseCompatibility.test.js test-specs/unifiedComparison.test.js test-specs/impactAnalysisService.test.js test-specs/migrationSuggestionService.test.js test-specs/comparisonEngineEnriched.test.js
  ```

## 9. Future Improvements

1. Add `migrationSuggestionService.js` rules for newly emitted change types (`RESPONSE_PROPERTY_OPTIONAL`, `*_PROPERTY_NULLABILITY_CHANGED`, `*_COMPOSITION_CHANGED`, `PATH_TEMPLATE_PARAMETER_RENAMED`).
2. Support additional schema constraints (`enum`, `additionalProperties`, `discriminator`, `prefixItems`).
3. Implement endpoint/property source-code correlation (Batch 3.4.3+).