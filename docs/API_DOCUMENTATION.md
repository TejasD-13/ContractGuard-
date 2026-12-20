# ContractGuard API Documentation

## 1. Overview

ContractGuard provides REST APIs for managing projects, OpenAPI specifications, API comparisons, registered consumers, and consumer impact analysis.

**Base URL:**

```text
http://localhost:5000/api
```

Protected endpoints require JWT authentication.

## 2. Authentication APIs

| Method | Endpoint | Description | Authentication |
|---|---|---|---|
| POST | `/auth/register` | Register a new user | No |
| POST | `/auth/login` | Authenticate a user | No |
| GET | `/auth/me` | Get the currently authenticated user | Yes |

### Authentication Header

Protected endpoints require:

```http
Authorization: Bearer <JWT_TOKEN>
```

## 3. Project Management APIs

| Method | Endpoint | Description | Authentication |
|---|---|---|---|
| POST | `/projects` | Create a project | Yes |
| GET | `/projects` | Get all projects belonging to the user | Yes |
| GET | `/projects/:id` | Get project details | Yes |
| PUT | `/projects/:id` | Update a project | Yes |
| DELETE | `/projects/:id` | Delete a project | Yes |

### Example Project Request

```json
{
  "name": "E-commerce API",
  "description": "E-commerce backend project"
}
```

Projects are associated with their owner.

## 4. Specification Management APIs

**Base URL:**

```text
/api/projects/:projectId/specifications
```

All endpoints require JWT authentication and project access verification.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Upload an OpenAPI specification |
| GET | `/` | List project specifications |
| GET | `/:specId` | Get specification metadata |
| GET | `/:specId/raw` | Get the full OpenAPI document |
| DELETE | `/:specId` | Soft-delete a specification |

### Upload Specification

**Method:** `POST`

**Content-Type:** `multipart/form-data`

Fields:

| Field | Type | Description |
|---|---|---|
| `file` | File | JSON or YAML OpenAPI document |
| `version` | String | ContractGuard version label |

**Maximum file size:** 5 MB.

Supported file formats:
- JSON
- YAML

Supported OpenAPI versions:
- OpenAPI 3.0.x
- OpenAPI 3.1.x

### Successful Upload Response

**Status:** `201 Created`

The response contains specification information under the `data` property, including:

- Specification ID
- Project ID
- ContractGuard version
- OpenAPI version
- API title
- API document version
- File format
- File size

### Specification Deletion

Specifications are soft-deleted. The record is marked inactive rather than immediately removed from the database.

## 5. API Comparison APIs

**Base URL:**

```text
/api/projects/:projectId/comparisons
```

All endpoints require JWT authentication and project access verification.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Compare two specifications |
| GET | `/` | Get comparison history |
| GET | `/:comparisonId` | Get comparison details |
| GET | `/:comparisonId/impact` | Analyze consumer impact |
| GET | `/:comparisonId/migration-suggestions` | Generate migration suggestions |

### Create Comparison

**Method:** `POST`

**Request Body:**

```json
{
  "oldSpecificationId": "OLD_SPECIFICATION_ID",
  "newSpecificationId": "NEW_SPECIFICATION_ID"
}
```

The comparison engine analyzes the two selected specifications and records the detected changes.

### Comparison History

**Method:** `GET`

Optional query parameters:

| Parameter | Description |
|---|---|
| `page` | Page number |
| `limit` | Number of records per page |

Example:

```text
/api/projects/:projectId/comparisons?page=1&limit=10
```

The response includes pagination information and comparison records.

### Get Comparison Details

**Method:** `GET`

Returns the comparison record, including:

- Old and new specification versions
- Compatibility result
- Change summary
- Detected changes
- Comparison metadata

### Compatibility Results

The comparison engine classifies detected changes using severity categories:

- `BREAKING`
- `NON_BREAKING`
- `POTENTIALLY_BREAKING`

The overall comparison also reports a compatibility classification.

## 6. Consumer Registry APIs

The Consumer Registry allows project owners to register applications or services that depend on specific API endpoints.

**Base URL:**

```text
/api/projects/:projectId/consumers
```

All endpoints require JWT authentication and project access verification.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Register a consumer |
| GET | `/` | List project consumers |
| GET | `/:consumerId` | Get consumer details |
| PUT | `/:consumerId` | Update a consumer |
| DELETE | `/:consumerId` | Soft-delete a consumer |

### Register Consumer

**Method:** `POST`

**Request Body:**

```json
{
  "name": "Products Dashboard",
  "description": "Dashboard consuming product APIs",
  "team": "Dashboard Team",
  "contactEmail": "team@example.com",
  "environment": "PRODUCTION",
  "consumedEndpoints": [
    {
      "path": "/products",
      "method": "GET"
    },
    {
      "path": "/orders",
      "method": "GET"
    }
  ]
}
```

Supported environments:

- `DEVELOPMENT`
- `STAGING`
- `PRODUCTION`

### Consumer Management

- Listing returns active consumers registered under the selected project.
- Individual consumer retrieval is scoped to the selected project.
- Updating allows consumer details and endpoint dependencies to be modified.
- Deleting performs a soft deletion by marking the consumer inactive.

## 7. Consumer Impact Analysis API

The Impact Analysis API identifies registered consumers whose endpoint dependencies match breaking or potentially breaking changes detected in a specification comparison.

**Endpoint:**

```text
GET /api/projects/:projectId/comparisons/:comparisonId/impact
```

**Authentication:** Required.

### Successful Response

**Status:** `200 OK`

```json
{
  "success": true,
  "message": "Consumer impact analysis completed",
  "comparison": {
    "id": "comparison_id",
    "oldVersion": "v2",
    "newVersion": "v3",
    "compatibility": "BREAKING"
  },
  "impactReport": {
    "totalConsumers": 3,
    "affectedConsumers": 1,
    "unaffectedConsumers": 2,
    "impacts": [
      {
        "consumer": "consumer_id",
        "consumerName": "Products Dashboard",
        "team": "Dashboard Team",
        "environment": "PRODUCTION",
        "riskLevel": "HIGH",
        "affectedEndpoints": [
          {
            "path": "/products",
            "method": "GET",
            "changes": [
              {
                "type": "ENDPOINT_REMOVED",
                "severity": "BREAKING",
                "path": "/products",
                "method": null,
                "message": "Endpoint /products was removed"
              }
            ]
          }
        ]
      }
    ]
  }
}
```

### Risk Classification

| Risk Level | Condition |
|---|---|
| HIGH | At least one matching breaking change |
| MEDIUM | Matching potentially breaking changes exist, but no breaking changes |

Consumers without matching breaking or potentially breaking changes are considered unaffected.

### Impact Analysis Rules

1. Only active consumers registered under the selected project are considered.
2. Only `BREAKING` and `POTENTIALLY_BREAKING` changes contribute to impact analysis.
3. An endpoint removal affects consumers registered against that endpoint, regardless of HTTP method.
4. A method removal affects consumers registered against the same endpoint and HTTP method.
5. A consumer can have multiple affected endpoints.
6. Non-breaking changes do not contribute to consumer impact.

## 8. Migration Suggestions API

The Migration Suggestions API generates recommendations for supported breaking changes detected by the comparison engine.

**Endpoint:**

```text
GET /api/projects/:projectId/comparisons/:comparisonId/migration-suggestions
```

**Authentication:** Required.

### Response Information

The response includes:

| Field | Description |
|---|---|
| `totalSuggestions` | Number of generated migration suggestions |
| `totalUnsupportedChanges` | Number of changes without a supported migration rule |
| `suggestions` | Generated recommendations |
| `unsupportedChanges` | Changes for which no migration suggestion is available |

Only changes supported by the migration rules are used to generate suggestions. Non-breaking changes are excluded.

## 8.1 Source Code Ingestion APIs

**Base URL:**

```text
/api/projects/:projectId/source-code
```

All endpoints require JWT authentication and project ownership verification. Middleware ordering is `protect` → `projectAccess` → `uploadSourceZip` → `uploadSourceCode` (metadata validation runs inside the controller so invalid requests clean up temporary disk storage).

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Upload, validate, extract, and persist a JS/TS source ZIP archive |
| GET | `/` | List active source code artifacts for the project (omits `extractedFiles`) |
| GET | `/:artifactId` | Get a single source code artifact including normalized relative `extractedFiles` |
| DELETE | `/:artifactId` | Soft-delete a source code artifact and remove its stored GridFS archive |

### Upload Source Code (`POST /`)

**Content-Type:** `multipart/form-data`

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | File | Yes | `.zip` archive (max 25 MiB compressed, must contain at least one file) |
| `label` / `name` | String | No | Artifact label (max 100 chars; defaults to sanitized filename stem) |
| `version` | String | No | Optional version label (max 50 chars; unique per `{ project, label, version }` among active artifacts when provided) |

**Responses:**
- `201 Created`: returns `{ success: true, message, data }` with metadata, `archiveSha256`, `languageSummary`, `sourceFileCount`, and relative POSIX `extractedFiles` (never exposes filesystem paths or internal GridFS keys).
- `400 Bad Request`: missing file, invalid metadata, disallowed extension/MIME, empty ZIP, invalid signature, malformed/encrypted/symlink/path-traversal archive.
- `401 Unauthorized`: missing or invalid JWT.
- `404 Not Found`: project missing or not owned by caller.
- `409 Conflict`: duplicate active `{ project, label, version }` (`DUPLICATE_SOURCE_VERSION`) or concurrent deletion in progress (`DELETE_IN_PROGRESS`).
- `413 Payload Too Large`: `LIMIT_FILE_SIZE` on `/source-code`, compressed/extracted size limit, entry-count limit, or compression-ratio limit exceeded.
- `500 Internal Server Error`: GridFS deletion failure (`ARCHIVE_DELETE_FAILED`); artifact remains active and retryable rather than returning `200`.

### GitHub Repository Source Ingestion APIs (Phase 4 — Batch 4.6)

**Base URL:**

```text
/api/projects/:projectId/source-code/github
```

All endpoints require JWT authentication (`protect`) and project ownership verification (`projectAccess`). Persistent credentials require `GITHUB_TOKEN_ENCRYPTION_KEY` (32-byte key encoded as 64 hex characters or base64) and are encrypted at rest with AES-256-GCM. Tokens are never logged or returned in API responses.

| Method | Endpoint | Description |
|---|---|---|
| GET | `/status` | Return whether token encryption is configured and project GitHub connection metadata |
| POST | `/connect` | Verify a fine-grained read-only GitHub token, encrypt it at rest, and associate it with the project |
| DELETE | `/disconnect` | Delete the project's stored encrypted GitHub connection |
| GET | `/repositories` | List repositories accessible to the connected GitHub credential |
| GET | `/repositories/:owner/:repo/branches` | List repository branches (uses connection token when configured, or unauthenticated for public repos) |
| POST | `/import` | Stream a branch zipball through the existing ZIP validator/extractor/GridFS pipeline and create a `SourceArtifact` with `sourceType: "GITHUB"` |

**Environment variables:**
- `GITHUB_TOKEN_ENCRYPTION_KEY`: required for persistent private-repository credentials (32 bytes, 64 hex chars or base64). Validated at startup in `server.js`.
- `GITHUB_API_BASE_URL`: optional override (defaults to `https://api.github.com`).

## 8.2 Pre-Change Source-Code Impact Analysis APIs (Phase 4 — Batch 4.3)

**Base URL:**

```text
/api/projects/:projectId/analyses
```

All endpoints require JWT authentication (`protect`) and project ownership verification (`projectAccess`).

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Validate inputs, create a `PENDING` analysis run, and enqueue background worker execution (`202 Accepted`) |
| GET | `/` | List project analysis run summaries with pagination and optional `status` filter |
| GET | `/:analysisId` | Get analysis run details, summary, bounded warnings/diagnostics, and failure metadata |
| GET | `/:analysisId/findings` | List paginated `AnalysisFinding` records with `recordKind`, `confidence`, `severity`, and `filePath` filters |
| DELETE | `/:analysisId` | Cancel a `PENDING` or `PROCESSING` analysis run (aborts active worker/pipeline immediately) |

### Start Analysis (`POST /`)

**Request Body:**
```json
{
  "sourceArtifactId": "6765...",
  "existingSpecificationId": "6765...",
  "proposedSpecificationId": "6765...",
  "options": {
    "includeNonBreaking": false,
    "includeNon2xxStatuses": false,
    "allowUndeclaredApiPrefix": true,
    "includeDeclarationFiles": false,
    "basePaths": ["/api"]
  }
}
```

**Responses:**
- `202 Accepted`: `{ success: true, message, data }` with `id`, `status: "PENDING"`, snapshot versions/labels, and `metadata`.
- `400 Bad Request`: `VALIDATION_ERROR` (invalid ObjectIds, unknown/injected lifecycle fields, or `IDENTICAL_SPECIFICATIONS`).
- `401 Unauthorized`: missing or invalid JWT.
- `404 Not Found`: `ARTIFACT_NOT_FOUND`, `OLD_SPECIFICATION_NOT_FOUND`, or `NEW_SPECIFICATION_NOT_FOUND` (including cross-project resources).
- `409 Conflict`: `ARTIFACT_NOT_READY` or `ANALYSIS_ALREADY_IN_PROGRESS`.

### List History (`GET /`) & Details (`GET /:analysisId`)

- `GET /?page=1&limit=10&status=COMPLETED` returns `{ success: true, total, page, limit, totalPages, data }` (summary objects without embedded findings, warnings, or diagnostics).
- `GET /:analysisId` returns `{ success: true, data }` including bounded `unifiedReport` (`changeBreakdown`, `codeImpact`, `affectedEndpoints`, `consumerImpact`, `migrationPlan`), `summary` metrics, bounded `warnings`/`diagnostics`, and `failure` metadata (`400 INVALID_ANALYSIS_RUN_ID`, `404 ANALYSIS_RUN_NOT_FOUND`). (`GET /` omits `unifiedReport`, `warnings`, and `diagnostics`.)

### Paginated Findings (`GET /:analysisId/findings`)

- Query params: `recordKind` (`CORRELATION`, `EXPLICIT_ROOT_CANDIDATE`, `UNRESOLVED_REFERENCE`, `OUT_OF_SCOPE_CHANGE`, `UNMATCHED_CHANGE`), `confidence` (`HIGH`, `MEDIUM`, `LOW`), `severity` (`BREAKING`, `POTENTIALLY_BREAKING`, `NON_BREAKING`), `filePath`, `page` (`1..10000`), `limit` (`1..100`).
- Returns `{ success: true, total, page, limit, totalPages, data }`.

### Cancel Analysis (`DELETE /:analysisId`)

- `200 OK`: aborts any active/queued worker via `AbortController` and marks the run `CANCELLED`.
- `409 Conflict`: `INVALID_STATUS_TRANSITION` when the run is already `COMPLETED`, `FAILED`, or `CANCELLED`.

## 9. Important Scope Limitations

- Consumer dependencies are registered manually.
- ContractGuard does not automatically discover application dependencies.
- Impact analysis uses registered endpoint information and exact path matching.
- Impact analysis indicates potential compatibility risks; it does not establish actual runtime failures.
- Migration suggestions are rule-based and cover supported change types.
- Advanced OpenAPI constructs may require additional comparison-engine support.

## 10. Authentication and Access Control

- Authentication uses JWT tokens.
- Passwords are handled using password hashing.
- Protected routes require a valid JWT.
- Project-scoped operations verify access to the selected project.
- Consumer and specification operations are scoped to their associated project.