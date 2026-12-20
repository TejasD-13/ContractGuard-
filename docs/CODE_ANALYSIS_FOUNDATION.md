# Code Analysis Foundation (Phase 3 — Batches 3.1, 3.2 & 3.3)

This document covers ContractGuard's static JavaScript/TypeScript AST parsing foundation, API call extractor, and property-reference extractor. **OpenAPI comparison correlation, isolated worker-thread orchestration, cross-file analysis, and analysis HTTP routes/persistence are not yet implemented.**

## Architecture & Module Layout

### Configuration
- `backend/src/config/sourceFileRules.js` — Canonical shared `IGNORED_DIRECTORIES`, `IGNORED_DIRECTORY_SET`, `EXTENSION_LANGUAGE_MAP`, `SUPPORTED_SOURCE_EXTENSIONS`, and `DECLARATION_FILE_SUFFIXES` (reused by `sourceStorageService.js` and `sourceFileClassifier.js`).
- `backend/src/config/codeAnalysisConfig.js` — Frozen `CODE_ANALYSIS_LIMITS` (no mutable collections exported):
  - `MAX_PARSE_FILE_BYTES`: `1 MiB` (capped `<= MAX_EXTRACTED_FILE_BYTES`)
  - `MAX_FILES_PER_ANALYSIS`: `2000` (capped `<= MAX_ARCHIVE_ENTRY_COUNT`)
  - `MAX_TOTAL_PARSE_BYTES`: `25 MiB` (capped `<= MAX_EXTRACTED_TOTAL_BYTES`)
  - `MAX_LINE_LENGTH`: `2000`
  - `MAX_AST_DEPTH`: `128`
  - `MAX_AST_NODES_PER_FILE`: `50000`
  - `MAX_DIAGNOSTICS_PER_FILE`: `50`
  - `BINARY_SNIFF_BYTES`: `8192`
  - `MAX_API_CALLS_PER_FILE`: `1000`
  - `MAX_URL_EXPRESSION_LENGTH`: `500`
  - `MAX_INTERPOLATIONS_PER_URL`: `20`
  - `MAX_CONST_BINDINGS_PER_FILE`: `1000`
  - `MAX_PROPERTY_REFS_PER_FILE`: `2000`
  - `MAX_PROPERTY_PATH_DEPTH`: `16`
  - `MAX_RESPONSE_BINDINGS_PER_FILE`: `1000`
  - `MAX_EXPRESSION_TEXT_LENGTH`: `300`

### Batch 3.1 — AST Parsing Foundation (`backend/src/services/codeAnalysis/`)
- `astParserError.js` — `CodeAnalysisError` with `sanitizeRelativeFilePathForError()` (redacts absolute POSIX/Windows paths so temp filesystem paths never leak).
- `sourceFileClassifier.js` — Relative POSIX path normalization, ignored-directory filtering, `.js/.jsx/.ts/.tsx/.mjs/.cjs` mapping to TypeScript `ScriptKind`, and opt-in declaration-file handling (`.d.ts`, `.d.mts`, `.d.cts`).
- `astTraverser.js` — Bounded `ts.forEachChild` walker enforcing `MAX_AST_DEPTH`, `MAX_AST_NODES_PER_FILE`, subtree pruning (`return false`), and `AbortSignal` / `shouldStop`.
- `astParser.js` — Pure `ts.createSourceFile()` parser (`ScriptTarget.Latest`, `setParentNodes: true`). Never invokes `ts.createProgram()`, never reads `tsconfig.json`, never loads plugins, and never executes uploaded code. Syntax errors yield structured diagnostics with 1-based line/column locations without aborting. `serializeParseSummary()` strips the raw `sourceFile` AST so circular AST nodes never enter MongoDB or API responses.
- `sourceFileLoader.js` — Contained UTF-8 file loader reusing `isPathInsideRoot()`, rejecting symlinks/non-regular files via `lstat`, verifying canonical `realpath`, enforcing byte limits, and skipping binary (NUL-byte) and minified (`MAX_LINE_LENGTH`) files.

### Batch 3.2 — API Call Extraction (`backend/src/services/codeAnalysis/apiCalls/`)
- `astExpressionUtils.js` — Pure TS AST helpers: `unwrapExpression()` (parens, `as`, `!`, `<T>`, `satisfies`), `resolvePositiveLimit()` (rejects `0`, negative, non-integer, non-finite, or above-ceiling limits), `getObjectLiteralPropertyInfo()` (JS last-write-wins order accounting for `SpreadAssignment` and dynamic computed keys), `getStaticStringValue()`, `normalizeHttpMethod()`, `isRequireCallForModule()`, `isAbsoluteHttpUrl()`.
- `clientBindingCollector.js` — Two-phase lexical scope collector built on `traverseAst()`:
  - Handles function scopes (with `var` hoisting), block scopes (`let`/`const`/classes), parameters, `catch` bindings, nested functions, and reassignment invalidation for non-`const` bindings.
  - Recognizes ESM default (`import axios from "axios"`), namespace (`import * as ns from "axios"`), explicit `{ default as http }`, CommonJS `require("axios")`, `require("axios").default`, destructured `create`/`default`, `axios.create()` instances, instance/fetch aliases, and destructured helper methods (`get`, `post`, `put`, `patch`, `delete`, `head`, `options`, `request`) from tracked bindings.
  - Does **not** assume unverified named ESM Axios exports (e.g., `import { get } from "axios"`).
  - Retains immutable same-file `const` string/template/concat bindings capped by `MAX_CONST_BINDINGS_PER_FILE`.
- `urlExpressionAnalyzer.js` — Resolves static strings, no-substitution templates, same-file `const` strings, static concatenations, interpolated template literals (preserving static segments with readable `{ident}`/`{paramN}` placeholders), and dynamic/missing expressions. Handles `baseURL` slash joining and ignores `baseURL` for absolute HTTP(S) / protocol-relative URLs.
- `fetchCallExtractor.js` — Extracts global `fetch`, `globalThis.fetch`, `window.fetch`, `self.fetch`, and tracked `const` aliases. Defaults to `GET` only when options are absent or an object literal without `method`/spread override; marks opaque options, spread overrides, dynamic variables, and invalid HTTP method strings as `UNKNOWN` (`isMethodDynamic: true`).
- `axiosCallExtractor.js` — Extracts `axios.<method>(...)`, `axios.request(...)`, `axios(config)`, `axios(url, config)`, inline `axios.create().<method>(...)`, tracked instance calls, and destructured helpers. Tracks `baseURL` and default `method` from `axios.create()` with JS last-write-wins spread override checks across `url`, `method`, and `baseURL`.
- `apiCallExtractor.js` — Public entry points `extractApiCallsFromParsedFile(parseResult, options)` and `extractApiCallsFromSource({ filePath, content, options })`. Validates limits, deduplicates by `filePath:startLine:startColumn:endLine:endColumn:clientType`, enforces `MAX_API_CALLS_PER_FILE` (`metadata.callsTruncated`), and returns strictly JSON-safe output with explainable `confidence` (`HIGH`, `MEDIUM`, `LOW`) and `confidenceReasons`.

## Unsupported Patterns (Batch 3.2)

- Arbitrary untracked `.get()` / `.post()` / `.request()` calls (e.g., `Map.get`, `Headers.get`, `cache.get`, Express `router.get` / `app.post`).
- Cross-file client or constant resolution (e.g., importing `api` from `./http.ts` in another file).
- Unverified named ESM method imports from `"axios"` (only default, namespace, `{ default as ... }`, CJS `create`, and destructuring from tracked bindings are recognized).
- Unbound global `axios` (requires import/require in the file).
- Dynamic method indexing (`axios[method](url)`), higher-order wrapper functions, `new Request(...)` introspection, `XMLHttpRequest`, `superagent`, `got`, `ky`, and GraphQL clients.
- Reassigned `let`/`var` client aliases or URL strings (conservatively treated as `UNKNOWN`).
- Property-reference tracking and OpenAPI change correlation (deferred to subsequent Phase 3 batches).

### Batch 3.3 — Property Reference Extraction (`backend/src/services/codeAnalysis/propertyRefs/`)
Reuses `astExpressionUtils.js` from `apiCalls/` (not moved or duplicated) and integrates directly with Batch 3.1 parsing/traversal and Batch 3.2 `extractApiCallsFromParsedFile()`.

**Approved design decisions:**
- `explicitRoots` defaults to `[]` (strict API-response provenance is required unless the caller opts in; explicit roots are labeled `LOW` confidence).
- Axios envelope metadata properties (`status`, `statusText`, `headers`, `config`, `request`) are excluded from response-body property findings.
- Every finding includes `usage: "READ" | "WRITE"`; pure writes are tracked separately and excluded from `summary.totalReads`.

**Modules:**
- `memberAccessAnalyzer.js` — Unwraps dot access, optional chaining, static/const/dynamic element access, numeric array indices, and TypeScript wrappers; suppresses inner chain duplicates via `isOutermostMemberAccess()`; classifies `READ` vs `WRITE` usage; formats normalized/display paths; enforces `MAX_PROPERTY_PATH_DEPTH`.
- `destructuringAnalyzer.js` — Handles simple, renamed, defaulted, nested, computed-static, computed-dynamic, rest, and array destructuring patterns; unwraps Axios response envelopes while skipping envelope metadata fields.
- `responseBindingCollector.js` — Lexical scope collector (with `var` hoisting, shadowing, and non-`const` reassignment invalidation) tracking `fetch` -> `res.json()`, Axios `res.data` and destructured `{ data }`, same-file aliases and nested property aliases, array indices, array iteration callbacks (including `reduce`/`reduceRight`), `for...of`, `.then()` chains, opt-in `explicitRoots`, and bounded `typeAnnotation` text. Capped by `MAX_RESPONSE_BINDINGS_PER_FILE`.
- `propertyReferenceExtractor.js` — Public entry points `extractPropertyReferencesFromParsedFile(parseResult, options)` and `extractPropertyReferencesFromSource({ filePath, content, options })`. Validates limits via `resolvePositiveLimit()`, deduplicates by `filePath:startLine:startColumn:endLine:endColumn:accessKind:usage:normalizedPath`, enforces `MAX_PROPERTY_REFS_PER_FILE` (`metadata.referencesTruncated`), supports cancellation (`options.signal`), preserves parser diagnostics, and returns strictly JSON-safe findings with relative paths (no raw `ts.Node` AST objects or absolute temp paths).

**Finding fields:** `rootName`, `rootProvenance`, `aliasChain`, `accessKind`, `usage`, `hasOptionalChaining`, `isDynamicKey`, `isArrayElement`, `propertyPath`, `normalizedPath`, `leafProperty`, `localAlias`, `hasDefaultValue`, `segments`, `expressionText`, `typeAnnotation`, `apiCallRef`, `confidence`, `confidenceReasons`, `location`, and UTF-16 `sourceRange`.

**Result summary & metadata:** `summary` reports `totalReferences`, `totalReads`, `totalWrites`, `byAccessKind`, `byProvenance`, `byConfidence`, and `dynamicKeyCount`. `metadata` reports `nodeCount`, `maxDepthReached`, `diagnosticCount`, `diagnosticsTruncated`, `referencesTruncated`, and `trackedResponseBindings`.

## Unsupported Patterns (Batch 3.3)

- Cross-file dataflow or imported response helper tracking.
- Axios response interceptors that unwrap or transform `response.data`.
- Indirect state/store propagation (e.g., React `useState`, Redux/Zustand stores, custom hooks).
- Arbitrary untracked objects/property names without API-response provenance (unless opted in via `explicitRoots`).
- Dynamically computed property names are reported conservatively with `isDynamicKey: true` and `LOW` confidence rather than guessed.
- OpenAPI change correlation, worker-thread execution, and HTTP/DB persistence (deferred to subsequent batches).

### Batch 3.4.3 — Endpoint & Property Path Matchers (`backend/src/services/codeAnalysis/correlation/`)

Pure, deterministic, non-mutating matching primitives connecting enriched `comparisonEngine.js` change records to Batch 3.2 API calls and Batch 3.3 response-property references (orchestrator deferred to Batch 3.4.4).

**Modules & Exports:**
- `endpointMatcher.js`
  - `extractServerBasePaths(specs)` — extracts unique normalized pathname prefixes from OpenAPI `servers[].url` (skipping templated/non-HTTP URLs).
  - `normalizeCallUrl(apiCall, options)` — normalizes `resolvedUrl` / `staticUrl` / `urlTemplate` via `new URL()` (HTTP/HTTPS only) and linear slash/query/hash stripping; rejects `DYNAMIC`, `MISSING`, and non-HTTP schemes.
  - `matchEndpoint(change, apiCall, options)` — returns JSON-safe `{ matched, matchKind, methodMatch, endpointPath, changeMethod, callMethod, normalizedCallPath, strippedBasePath, hasDynamicBaseUrl, urlKind, matchedParams, isAmbiguous, ambiguityReasons, rejectionReason, confidence, confidenceReasons }`.
  - `matchEndpointsForChange(change, apiCalls, options)` — ranks all matched calls deterministically by confidence, file path, and start line.
  - `buildEndpointMatchIndex(changes, options)` — bounded segment-count `Map` index respecting `MAX_PATHS_PER_MATCH_INDEX` via `resolvePositiveLimit()`.
- `propertyPathMatcher.js`
  - `normalizeChangePropertySegments(change)` — prefers `change.propertySegments` with linear fallback parsing for legacy paths.
  - `matchPropertyPath(change, propertyRef, options)` — returns JSON-safe `{ matched, matchKind, direction, impactUsage, isReadImpact, changePropertyPath, refNormalizedPath, hasOptionalChaining, hasDefaultValue, isArrayWildcard, isTruncatedPathSuspected, statusCodeUnverified, compositionContext, provenance, isAmbiguous, ambiguityReasons, rejectionReason, confidence, confidenceReasons }`.

**Confidence & Ambiguity Rules (weakest-link aggregation):**
- `HIGH` — exact endpoint (or declared `servers[].url` prefix), exact HTTP method, `2xx` JSON response, exact static property path, verified provenance (`FETCH_JSON`, `AXIOS_DATA`, `CALLBACK_ELEMENT`), unambiguous, and `HIGH` call/ref confidence.
- `MEDIUM` — undeclared `/api`-only prefix fallback (no arbitrary prefixes stripped), concrete/template param match, dynamic Axios `baseURL`, array wildcard (`[0]`/`CALLBACK_ELEMENT`), `PARENT_PREFIX_MATCH`, or `oneOf`/`anyOf` branch context.
- `LOW` — dynamic/unknown call method, legacy property change missing `method`, `EXPLICIT_ROOT`, `DYNAMIC_KEY_PREFIX`, `REST_DESTRUCTURING`, suspected path truncation at `MAX_PROPERTY_PATH_DEPTH`, non-`2xx` opt-in (`includeNon2xxStatuses: true`), content-type mismatch opt-in, or tied equally ranked OpenAPI paths.
- **Unmatched** — `DYNAMIC`/`MISSING` URL, `METHOD_MISMATCH`, `DIRECTION_MISMATCH`, `BETTER_STATIC_PATH_EXISTS` (e.g., `/products/featured` beats `/products/{id}`), `ARRAY_SHAPE_MISMATCH`, `PROPERTY_PATH_MISMATCH` (leaf-name-only never matches), `NON_2XX_STATUS` (default), `CONTENT_TYPE_MISMATCH` (default), or Axios/Fetch envelope metadata.

**Unsupported Cases (Batch 3.4.3):**
- End-to-end change-to-code orchestration, cross-file correlation, and unified report generation (deferred to Batch 3.4.4).
- Request-body property matching (Batch 3.3 extracts response-body references only; `DIRECTION_MISMATCH` blocks cross-matching).
- Arbitrary undeclared URL prefixes other than the single approved `/api` fallback.
- Runtime discriminator resolution for `oneOf`/`anyOf` branches.

### Batch 3.4.4 — Change-to-Code Correlation Orchestrator (`backend/src/services/codeAnalysis/correlation/changeCodeCorrelator.js`)

Connects enriched `comparisonEngine.js` change records with multi-file Batch 3.2 API-call and Batch 3.3 response-property-reference extraction outputs into a strictly JSON-safe, deterministic report (no timestamps, no raw AST nodes, no absolute filesystem paths).

**Public Exports:**
- `buildApiCallLocationKey(location)` — globally unique cross-file join key formatted as `filePath:startLine:startColumn:endLine:endColumn` (returns `null` for invalid locations).
- `correlateChangesWithCode({ changes, comparison, fileAnalyses, oldSpec, newSpec, options })`

**Input & Output Contracts:**
- Input accepts `comparison` (`comparison.changes`) or `changes[]`, `fileAnalyses[]` (either `{ filePath, apiCallsResult, propertyRefsResult }` or `{ filePath, calls, references }`), optional `oldSpec` / `newSpec` (used for declared `servers[].url` base paths and complete path inventory), and `options` (`basePaths`, `allOpenApiPaths`, `includeNonBreaking`, `includeNon2xxStatuses`, `allowUndeclaredApiPrefix`, `allowContentTypeMismatch`, `maxCorrelations`, `maxFiles`, `maxPaths`, `maxPropertyPathDepth`, `maxUrlExpressionLength`, `signal`).
- Output returns `{ correlations, affectedFiles, unmatchedChanges, outOfScopeChanges, explicitRootCandidates, unresolvedReferences, warnings, summary, metadata }`.

**Two-Pass Join & Correlation Flow:**
1. Validates relative POSIX file paths via `normalizeRelativeSourcePath()` (redacting invalid paths in warnings via `sanitizeRelativeFilePathForError()`).
2. **Pass 1:** collects and indexes all valid API calls across all normalized entries (capped by `MAX_FILES_PER_ANALYSIS`).
3. **Pass 2:** resolves property references strictly against the completed call index in the **same file only** (cross-file `apiCallRef` locations are rejected as `UNRESOLVED_API_CALL_REF`). `EXPLICIT_ROOT` references without `apiCallRef` stay isolated in `explicitRootCandidates[]` (`LOW`, `isAmbiguous: true`).
4. Evaluates each eligible change against full API calls via `matchEndpoint()` (using the union of `oldSpec.paths` and `newSpec.paths`, warning `INCOMPLETE_OPENAPI_PATH_INVENTORY` if missing), then runs `matchPropertyPath()` strictly against references joined to that exact call. If the endpoint matches with no matching response property ref (or the change is endpoint-level), emits `ENDPOINT_ONLY` (`ENDPOINT_CALLSITE_IMPACT`).

**Confidence, Classification, Ambiguity & Deduplication:**
- Weakest-link confidence (`minConfidence`) — never upgraded across endpoint, property, call, or ref evidence.
- Classifications:
  - `CONFIRMED_BREAKING_READ` — `BREAKING`, `ENDPOINT_AND_PROPERTY`, `READ`, `HIGH`, `!isAmbiguous`.
  - `LIKELY_BREAKING_READ` — same with `MEDIUM` confidence and `!isAmbiguous`.
  - `POTENTIALLY_BREAKING_READ` — `POTENTIALLY_BREAKING`, `READ`, `!isAmbiguous`.
  - `AMBIGUOUS_CANDIDATE` — any ambiguous or `LOW`-confidence match.
  - `WRITE_ONLY_REFERENCE` — `WRITE` access (`isReadImpact: false`).
  - `ENDPOINT_CALLSITE_IMPACT` — `ENDPOINT_ONLY` (never classified as a confirmed property impact).
  - `NON_BREAKING_INFO` — when `options.includeNonBreaking: true`.
- Deduplicates by `[changeId, matchScope, filePath, callKey, refLocKey, impactUsage]`, merging unique `confidenceReasons` / `ambiguityReasons`, keeping weakest confidence, recomputing classification, and avoiding summary inflation.
- Deterministic SHA-256 `correlationId` (`corr_<16hex>`), deterministic input iteration order before `maxCorrelations` capping (so truncation is order-independent), and locale-independent sorting.

**Limits, Errors & Cancellation:**
- Validates all limits via `resolvePositiveLimit()` (`MAX_CORRELATIONS_PER_RUN`, `MAX_FILES_PER_ANALYSIS`, `MAX_PATHS_PER_MATCH_INDEX`, `MAX_PROPERTY_PATH_DEPTH`, `MAX_URL_EXPRESSION_LENGTH`).
- Invalid top-level inputs throw `CodeAnalysisError("INVALID_CORRELATION_INPUT", ...)`; malformed individual entries emit warnings and are skipped; aborted `AbortSignal` throws `CodeAnalysisError("ANALYSIS_ABORTED", ..., { statusCode: 408 })`.
- Reaches correlation cap → sets `metadata.correlationsTruncated = true` and emits `MAX_CORRELATIONS_EXCEEDED` without falsely marking unemitted changes as matched.

**Known Limitations (Batch 3.4.4):**
- Single-file call-to-reference joining only; no cross-file dataflow or imported helper resolution.
- `REQUEST` and `PARAMETER` changes are placed in `outOfScopeChanges[]` (Batch 3.3 extracts response-body references only).
- Worker-thread orchestration, database persistence, HTTP routes, GitHub integration, and frontend reporting are deferred to Phase 4.

## Verification

```powershell
Set-Location D:\Frigga_Cloud_assessment\backend
node --test test-specs/codeAnalysis/changeCodeCorrelator.test.js test-specs/codeAnalysis/endpointMatcher.test.js test-specs/codeAnalysis/propertyPathMatcher.test.js
node --test test-specs/comparisonEngine.test.js test-specs/requestCompatibility.test.js test-specs/responseCompatibility.test.js test-specs/unifiedComparison.test.js test-specs/impactAnalysisService.test.js test-specs/migrationSuggestionService.test.js test-specs/comparisonEngineEnriched.test.js
node --test test-specs/codeAnalysis/memberAccessAnalyzer.test.js test-specs/codeAnalysis/destructuringAnalyzer.test.js test-specs/codeAnalysis/responseBindingCollector.test.js test-specs/codeAnalysis/propertyReferenceExtractor.test.js
node --test test-specs/codeAnalysis/urlExpressionAnalyzer.test.js test-specs/codeAnalysis/clientBindingCollector.test.js test-specs/codeAnalysis/apiCallExtractor.test.js
node --test test-specs/codeAnalysis/sourceFileClassifier.test.js test-specs/codeAnalysis/astParser.test.js test-specs/codeAnalysis/astTraverser.test.js test-specs/codeAnalysis/sourceFileLoader.test.js test-specs/codeAnalysis/schemaResolver.test.js
node --test test-specs/source/tempStorage.test.js test-specs/source/sourceUploadMiddleware.test.js test-specs/source/zipValidator.test.js test-specs/source/zipExtractor.test.js test-specs/source/sourceCodeIngestion.test.js
```
