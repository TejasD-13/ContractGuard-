# ContractGuard – Database Design

## 1. Database Overview

ContractGuard uses MongoDB as its primary database and Mongoose as its Object Data Modeling (ODM) library.

The database stores:

- User accounts
- API projects
- Uploaded OpenAPI specifications
- API comparison results
- Registered API consumers

MongoDB ObjectIds are used to maintain relationships between collections.

## 2. Main Collections

### 2.1 Users

Stores registered user information.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique user identifier |
| `name` | String | User's full name |
| `email` | String | User's email address |
| `password` | String | Hashed password |
| `createdAt` | Date | Account creation date |
| `updatedAt` | Date | Last update date |

**Relationship:** A user can own multiple projects.

### 2.2 Projects

Stores API projects created by users.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique project identifier |
| `name` | String | Project name |
| `description` | String | Project description |
| `owner` | ObjectId | Reference to the owning user |
| `createdAt` | Date | Project creation date |
| `updatedAt` | Date | Last update date |

**Relationship:** A project belongs to one user and can contain multiple specifications, comparisons, and consumers.

### 2.3 Specifications

Stores uploaded API specification versions and their metadata.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique specification identifier |
| `project` | ObjectId | Reference to Projects |
| `version` | String | ContractGuard version label |
| `fileName` | String | Original uploaded filename |
| `format` | String | JSON or YAML |
| `specification` | Mixed/Object | Parsed OpenAPI document |
| `openApiVersion` | String | OpenAPI specification version |
| `title` | String | API title |
| `specVersion` | String | Version declared inside the OpenAPI document |
| `uploadedBy` | ObjectId | Reference to Users |
| `fileSize` | Number | Uploaded file size |
| `isActive` | Boolean | Indicates whether the specification is active |
| `createdAt` | Date | Upload date |
| `updatedAt` | Date | Last update date |

**Relationships:**

- Each specification belongs to one project.
- A project can contain multiple specification versions.
- The `uploadedBy` field references the user who uploaded the specification.

#### Specification Version Uniqueness

Active specification versions must be unique within a project.

The database uses a partial unique index on `project` and `version`, restricted to documents where `isActive` is `true`.

This allows a previously soft-deleted version label to be reused.

#### Soft Deletion

Specifications are soft-deleted by setting `isActive` to `false`.

Inactive specifications are excluded from normal specification retrieval and comparison workflows.

### 2.4 Comparisons

Stores the results of comparing two API specification versions.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique comparison identifier |
| `project` | ObjectId | Reference to Projects |
| `oldSpecification` | ObjectId | Reference to the older specification |
| `newSpecification` | ObjectId | Reference to the newer specification |
| `oldVersion` | String | Older ContractGuard version label |
| `newVersion` | String | Newer ContractGuard version label |
| `compatibility` | String | Overall compatibility classification |
| `totalChanges` | Number | Total detected changes |
| `summary` | Object | Breaking, non-breaking, and potentially breaking counts |
| `changes` | Array | Detected API changes |
| `comparedBy` | ObjectId | Reference to the user who performed the comparison |
| `createdAt` | Date | Comparison creation date |
| `updatedAt` | Date | Last update date |

Each change can contain information such as:

- Change type
- Severity
- API path
- HTTP method
- Descriptive message

**Relationships:**

- A comparison belongs to one project.
- A comparison references two specifications.
- A comparison records the user who performed it.

### 2.5 Consumers

Stores applications and services that consume APIs managed by a ContractGuard project.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique consumer identifier |
| `project` | ObjectId | Reference to Projects |
| `name` | String | Consumer application name |
| `description` | String | Consumer description |
| `team` | String | Responsible team |
| `contactEmail` | String | Consumer contact email |
| `environment` | String | Deployment environment |
| `consumedEndpoints` | Array | Registered API endpoint dependencies |
| `isActive` | Boolean | Indicates whether the consumer is active |
| `registeredBy` | ObjectId | Reference to the registering user |
| `createdAt` | Date | Registration date |
| `updatedAt` | Date | Last update date |

#### Consumed Endpoint Structure

Each entry in `consumedEndpoints` contains:

| Field | Type | Description |
|---|---|---|
| `path` | String | API endpoint path |
| `method` | String | HTTP method used by the consumer |

Supported HTTP methods:

- GET
- POST
- PUT
- PATCH
- DELETE
- OPTIONS
- HEAD
- TRACE

#### Supported Environments

- DEVELOPMENT
- STAGING
- PRODUCTION

#### Consumer Relationships

**Project → Consumer**

One project can have multiple registered consumers. Each consumer belongs to one project.

**User → Consumer**

The `registeredBy` field references the user who registered the consumer.

#### Consumer Indexes

| Index | Purpose |
|---|---|
| `{ project: 1, name: 1 }` — unique | Prevents duplicate consumer names within a project |
| `{ project: 1, isActive: 1 }` | Supports retrieval of active consumers belonging to a project |

#### Consumer Soft Deletion

Consumers are not permanently removed during normal deletion.

Instead, the `isActive` field is set to `false`.

Inactive consumers are excluded from active consumer retrieval and impact analysis.

### 2.6 SourceArtifacts

Stores metadata for ingested source code archives (currently `ZIP_UPLOAD`; schema reserves `GITHUB` for future integration). Validated ZIP archives are stored in MongoDB GridFS bucket `sourceArchives` (`sourceArchives.files` / `sourceArchives.chunks`) rather than embedded in documents or left in temporary disk directories.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique artifact identifier |
| `project` | ObjectId | Reference to Projects |
| `sourceType` | String | `ZIP_UPLOAD` or `GITHUB` |
| `status` | String | `READY`, `DELETING`, `FAILED`, or `DELETED` |
| `label` | String | Artifact label (max 100 chars) |
| `version` | String | Optional version label (max 50 chars; omitted when unset) |
| `originalFileName` | String | Sanitized archive basename |
| `compressedSizeBytes` | Number | Uploaded compressed ZIP size |
| `archiveSha256` | String | Lowercase SHA-256 hex digest of the validated ZIP |
| `extractedFileCount` | Number | Number of extracted files |
| `extractedDirectoryCount` | Number | Number of extracted directories |
| `totalExtractedBytes` | Number | Cumulative uncompressed size of extracted files |
| `sourceFileCount` | Number | Count of analyzable JS/TS files (excluding build/vendor directories) |
| `languageSummary` | Object | Counts for `js`, `jsx`, `ts`, `tsx`, `mjs`, `cjs` |
| `extractedFiles` | String[] | Normalized relative POSIX file paths (`select: false` on list endpoints) |
| `storage` | Object | `{ backend: "GRIDFS", key: "<ObjectId>" }` (`select: false`, stripped from JSON responses) |
| `uploadedBy` | ObjectId | Reference to Users |
| `isActive` | Boolean | Soft-delete flag |
| `createdAt` | Date | Upload date |
| `updatedAt` | Date | Last update date |

### 2.7 AnalysisRuns (Phase 4 — Batches 4.1 & 4.2)

Stores lifecycle metadata, summary statistics, bounded warnings/diagnostics, and failure state for unified pre-change impact analysis runs. **Unbounded correlation findings are intentionally NOT embedded inside `AnalysisRun`** (they reside in `AnalysisFindings` below, written idempotently by `analysisFindingPersistence.js` in bounded batches of `500` with rollback on batch failure).

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Unique analysis run identifier |
| `project` | ObjectId | Reference to Projects |
| `sourceArtifact` | ObjectId | Reference to SourceArtifacts |
| `oldSpecification` | ObjectId | Reference to existing Specification |
| `newSpecification` | ObjectId | Reference to proposed Specification |
| `comparison` | ObjectId | Optional reference to Comparisons (Batch 4.2) |
| `requestedBy` | ObjectId | Reference to Users |
| `sourceLabel` / `sourceVersion` | String | Snapshot metadata from SourceArtifact |
| `oldVersion` / `newVersion` | String | Snapshot version labels from Specifications |
| `status` | String | `PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`, or `CANCELLED` |
| `options` | Object | Bounded analysis flags (`includeNonBreaking`, `includeNon2xxStatuses`, `allowUndeclaredApiPrefix`, `includeDeclarationFiles`, `basePaths`) |
| `startedAt` / `completedAt` / `cancelledAt` | Date | Lifecycle timestamps |
| `durationMs` | Number | Elapsed processing duration |
| `summary` | Object | Counts across changes, files, correlations, confidences, severities, and classifications |
| `affectedFiles` | String[] | Relative POSIX file paths (capped at `500`) |
| `warnings` / `diagnostics` | Array | Bounded structured entries (capped at `200` each) |
| `failure` | Object | Sanitized `{ code, message, stage, occurredAt, recoverable }` |
| `metadata` | Object | Truncation flags, `declaredBasePaths`, `workerTimeoutMs`, `sourceArchiveSha256` |

### 2.8 AnalysisFindings (Phase 4 — Batch 4.1 Foundation)

Stores individual analysis records emitted by an `AnalysisRun` (`CORRELATION`, `EXPLICIT_ROOT_CANDIDATE`, `UNRESOLVED_REFERENCE`, `OUT_OF_SCOPE_CHANGE`, `UNMATCHED_CHANGE`) with indexed scalar fields (`analysisRun`, `project`, `recordKind`, `confidenceRank`, `severityRank`, `filePath`, `endpoint`, `method`, `propertyPath`) and JSON-safe `payload`.

### 2.9 GitHubConnections (Phase 4 — Batch 4.6)

Stores optional project-scoped GitHub credentials for private repository listing and archive imports. `encryptedToken` (`{ ciphertext, iv, authTag, keyVersion }`, AES-256-GCM) is marked `select: false` and stripped in `toJSON` / `toObject` transforms and `serializeGitHubConnection()`. `SourceArtifact` also stores optional `githubMetadata` (`owner`, `repo`, `fullName`, `branch`, `commitSha`, `archiveUrl`, `visibility`, `importedAt`) for `sourceType: "GITHUB"` records.

## 3. Entity Relationships

```text
USER
 |
 +----------------------+
 |                      |
 | 1 : Many             | 1 : Many
 v                      v
PROJECT              CONSUMER
 |
 +---------------------------+
 |                           |
 | 1 : Many                  | 1 : Many
 v                           v
SPECIFICATIONS           COMPARISONS
                              |
                              |
                     References two
                     specifications
```

A comparison belongs to a project and references two specification documents from that project.

## 4. Data Integrity and Security

The application enforces the following data integrity rules:

1. Email addresses must be unique.
2. Passwords must be stored as secure hashes.
3. Every project must have an owner.
4. Users can only access projects they own.
5. Specifications must belong to their associated project.
6. Comparisons must reference valid specifications from the same project.
7. Consumer records must belong to their associated project.
8. Consumer names must be unique within a project.
9. Active specification version labels must be unique within a project.
10. Soft-deleted specifications and consumers must be excluded from active workflows.

## 5. Indexing Strategy

The implemented indexes include:

| Collection | Index | Purpose |
|---|---|---|
| Users | Email (unique) | Enforces email uniqueness |
| Consumers | `{ project: 1, name: 1 }` (unique) | Enforces project-level consumer name uniqueness |
| Consumers | `{ project: 1, isActive: 1 }` | Supports active consumer retrieval |
| Specifications | `{ project: 1, version: 1 }` (partial unique) | Enforces uniqueness among active specification versions |
| SourceArtifacts | `{ project: 1, createdAt: -1 }` | Supports project artifact history listing |
| SourceArtifacts | `{ project: 1, isActive: 1 }` | Supports active artifact retrieval |
| SourceArtifacts | `{ project: 1, label: 1, version: 1 }` (partial unique where `isActive: true` and `version` is a string) | Enforces versioned artifact uniqueness while permitting unversioned uploads and version reuse after soft-delete |
| AnalysisRuns | `{ project: 1, createdAt: -1 }` | Supports project analysis history listing |
| AnalysisRuns | `{ project: 1, status: 1, createdAt: -1 }` | Supports filtering runs by status |
| AnalysisRuns | `{ project: 1, sourceArtifact: 1, oldSpecification: 1, newSpecification: 1, status: 1 }` | Detects duplicate in-flight (`PENDING`/`PROCESSING`) runs |
| AnalysisRuns | `{ status: 1, startedAt: 1 }` | Supports stale `PROCESSING` recovery |
| AnalysisFindings | `{ analysisRun: 1, recordKind: 1, confidenceRank: -1, severityRank: -1, filePath: 1 }` | Supports paginated, ranked findings retrieval |
| AnalysisFindings | `{ project: 1, analysisRun: 1, filePath: 1 }` | Supports project-scoped file filtering |

Other query indexes should be documented according to their actual Mongoose schema definitions.

## 6. Implementation Notes

- MongoDB ObjectIds are used for document references.
- Mongoose schemas define data structures and validation.
- Timestamps are enabled for relevant records.
- Password hashes are not intended to be exposed in API responses.
- Project ownership and access checks protect project-associated resources.
- Soft deletion preserves specification and consumer records.
- Comparison results are persisted for later retrieval.
- Migration suggestions are generated from stored comparison changes and predefined rules; they do not require a separate database collection.