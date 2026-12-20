# ContractGuard – System Architecture

## 1. Architecture Overview

ContractGuard follows a client-server architecture using the MERN stack.

The frontend communicates with the backend through REST APIs. The backend handles authentication, project management, specification processing, API comparison, consumer management, impact analysis, and migration suggestions.

MongoDB stores application data, while the comparison engine processes OpenAPI specifications and identifies compatibility changes.

## 2. High-Level Architecture

```text
                         USER
                           |
                           v
                   REACT FRONTEND
                    (Vite + React)
                           |
                    HTTP / REST API
                    JWT Authentication
                           |
                           v
                   EXPRESS BACKEND
                           |
          +----------------+----------------+
          |                |                |
          v                v                v
   AUTHENTICATION       PROJECT         SPECIFICATION
      MODULE           MANAGEMENT       MANAGEMENT
          |                |                |
          +----------------+----------------+
                           |
                           v
                  COMPARISON ENGINE
                           |
             +-------------+-------------+
             |             |             |
             v             v             v
          BREAKING     NON-BREAKING   POTENTIALLY
           CHANGES       CHANGES       BREAKING
                           |
                           v
                   COMPARISON HISTORY
                           |
              +------------+------------+
              |                         |
              v                         v
        CONSUMER REGISTRY         MIGRATION
              |                  SUGGESTIONS
              v
        IMPACT ANALYSIS
              |
              v
           MONGODB
```

## 3. Frontend Architecture

The frontend is developed using React and Vite.

Its responsibilities include:

- Providing the user interface.
- Handling registration and login.
- Restoring authenticated sessions after page refresh.
- Displaying API projects and specifications.
- Supporting OpenAPI specification uploads.
- Allowing users to select versions for comparison.
- Displaying compatibility results and detailed reports.
- Showing comparison history.
- Managing registered API consumers.
- Displaying consumer impact analysis.
- Displaying migration suggestions.
- Providing account settings.

### Frontend Technologies

| Technology | Responsibility |
|---|---|
| React | Component-based user interface |
| Vite | Development server and build tooling |
| React Router | Application navigation |
| Axios | Backend API communication |
| Zustand | Authentication and application state |
| TanStack Query | Data fetching and server-state management |
| Recharts | Data visualization |
| CSS | Application styling |

## 4. Backend Architecture

The backend uses Node.js and Express.js.

It is organized into separate modules:

| Module | Responsibility |
|---|---|
| Routes | Define API endpoints |
| Controllers | Handle HTTP requests and responses |
| Services | Implement application business logic |
| Models | Define MongoDB data structures |
| Middleware | Authentication, project access, validation, and upload handling |
| Validators | Validate incoming data |
| Config | Database and application configuration |
| Utils | Shared helper functions |

### Main Backend Services

- Authentication and user management.
- Project management.
- OpenAPI specification management.
- API comparison engine.
- Consumer registry.
- Consumer impact analysis.
- Migration suggestion generation.

The comparison engine is implemented as a separate service so its business rules can be tested independently of the Express server.

## 5. Database Architecture

MongoDB stores the following main entities:

- Users
- Projects
- API Specifications
- Comparisons
- API Consumers

Relationships between these entities are maintained through MongoDB document references.

Project ownership and project-scoped access checks are used to protect associated resources.

Detailed database structures are documented in `DATABASE_DESIGN.md`.

## 6. API Specification Processing

The specification processing workflow is:

1. Receive an uploaded OpenAPI JSON or YAML file.
2. Validate the uploaded file format and size.
3. Parse and validate the specification using Swagger Parser.
4. Store the validated specification and relevant metadata.
5. Associate it with the selected API project.
6. Make it available for future comparisons.

The application supports OpenAPI 3.0.x and 3.1.x specifications.

## 7. API Comparison Workflow

When a user compares two API versions:

1. The frontend sends the selected specification identifiers.
2. The backend verifies project access and specification availability.
3. The specification service retrieves the corresponding specifications.
4. The comparison engine analyzes their API structures.
5. Detected changes are classified according to implemented compatibility rules.
6. The comparison result is stored in MongoDB.
7. The frontend displays the comparison report.

## 8. Consumer Impact Analysis Workflow

Consumer impact analysis uses manually registered endpoint dependencies.

1. Users register applications or services under an API project.
2. Each consumer maintains its endpoint and HTTP method dependencies.
3. A user performs an API version comparison.
4. The impact analysis service retrieves the registered consumers.
5. Breaking and potentially breaking changes are matched against declared dependencies.
6. Consumers are classified according to their potential risk.
7. The frontend displays affected and unaffected consumers.

Impact analysis identifies potential compatibility risks. It does not automatically discover application dependencies or verify actual runtime failures.

## 9. Migration Suggestions Workflow

The migration suggestion service processes detected comparison changes.

1. The user requests migration suggestions for a comparison.
2. The backend retrieves the stored comparison.
3. The migration service evaluates changes against predefined migration rules.
4. Supported changes generate recommendations.
5. Unsupported changes are reported separately.
6. The frontend displays the recommendations.

The service does not automatically modify API specifications or consumer application source code.

## 10. Security Architecture

The application implements:

- Password hashing using bcryptjs.
- JWT-based authentication.
- Authentication middleware for protected endpoints.
- Project ownership and access verification.
- Input validation using Zod.
- File type and size restrictions for uploads.
- Soft deletion for specifications and consumers.
- Error handling within application controllers and middleware.

## 11. Pre-Change Source-Code Impact Analysis (Phase 4 — Batches 4.1–4.4)

Implemented backend workflow (frontend UI and GitHub integration remain out of scope):

- **Persistence:** `backend/src/models/AnalysisRun.js` tracks run lifecycle (`PENDING → PROCESSING → COMPLETED / FAILED / CANCELLED`), timestamps, summary statistics, bounded warnings/diagnostics, and sanitized failure metadata. Full correlation findings are separated into `backend/src/models/AnalysisFinding.js` (`analysisFindingPersistence.js`) using idempotent replace-and-batch `insertMany` (with partial-batch rollback) to avoid MongoDB's 16 MB BSON limit and enable pagination.
- **Configuration:** `backend/src/config/analysisConfig.js` defines frozen status transitions and resource limits (`MAX_CONCURRENT_WORKERS: 2`, `MAX_QUEUED_RUNS: 10`, `WORKER_TIMEOUT_MS: 60000`, `WORKER_MAX_OLD_GEN_MB: 256`, `STALE_PROCESSING_MS: 300000`, plus storage caps). No Redis/BullMQ or external queue infrastructure is required at this stage.
- **Lifecycle Service:** `backend/src/services/analysis/analysisRunService.js` provides project-scoped run creation (verifying active `READY` `SourceArtifact` and distinct active `Specification` records), atomic `findOneAndUpdate` status transitions, duplicate in-flight protection, failure message path redaction, and stale `PROCESSING` recovery.
- **End-to-End Pipeline:** `backend/src/services/analysis/analysisPipelineService.js` (`executeAnalysisRun`, `startAndExecuteAnalysisRun`) orchestrates:
  1. `PENDING → PROCESSING` claim.
  2. Project-scoped lookup of `SourceArtifact` (`READY`, `GRIDFS`) and both `Specification` documents.
  3. Isolated temporary workspace (`withTempDirectory`), GridFS download (`openStoredArchiveStream`), hardened extraction (`extractZipArchive`), and bounded source discovery/loading (`classifySourceFile` + `loadAnalyzableSourceFile` enforcing `MAX_FILES_PER_ANALYSIS` and `MAX_TOTAL_PARSE_BYTES`).
  4. Bounded worker execution (`analysisWorkerRunner.js` → `staticAnalysisWorker.js`) running `parseSourceFile`, `extractApiCallsFromParsedFile`, `extractPropertyReferencesFromParsedFile`, `compareSpecifications`, and `correlateChangesWithCode` off the event loop without executing uploaded code.
  5. Guaranteed temporary workspace cleanup before persisting findings (`persistAnalysisFindings`), synthesizing the bounded `unifiedReport` (`unifiedReportService.js` reusing `impactAnalysisService.js` and `migrationSuggestionService.js` against active project `Consumer`s), and finalizing `AnalysisRun` (`COMPLETED` / `FAILED` / `CANCELLED`).
- **HTTP API & Lifecycle Integration (Batch 4.3):**
  - Routes mounted at `/api/projects/:projectId/analyses` (`analysisRoutes.js` → `analysisController.js` → `analysisValidator.js`) behind `protect` and `projectAccess`.
  - `analysisExecutionManager.js` tracks active `AbortController` instances per run so `DELETE /:analysisId` and `deleteProject` abort queued or running workers immediately.
  - `server.js` runs `recoverStaleProcessingRuns()` on startup (recovering runs older than `STALE_PROCESSING_MS`) and shuts down active workers cleanly on `SIGINT`/`SIGTERM`.
- **GitHub Repository Source Input (Batch 4.6):**
  - `credentialCrypto.js` provides AES-256-GCM authenticated encryption, redaction, and startup validation for `GITHUB_TOKEN_ENCRYPTION_KEY`.
  - `githubService.js` validates owner/repo/branch names, restricts archive downloads/redirects to allowed GitHub hosts, strips `Authorization` on cross-host redirects, and enforces `MAX_COMPRESSED_ZIP_BYTES` while streaming.
  - `githubController.js` and `githubRoutes.js` (`/api/projects/:projectId/source-code/github`) reuse `createTempDirectory`, `extractZipArchive`, `summarizeSourceFiles`, `storeValidatedArchive`, and `SourceArtifact` (`sourceType: "GITHUB"`) so GitHub imports feed directly into the existing analysis pipeline with zero duplicate AST or ZIP code.

## 12. Deployment Architecture

The application is developed and tested locally.

The planned deployment components are:

- Frontend hosting for the React application.
- Backend hosting for the Express API.
- MongoDB Atlas for cloud database storage.

Deployment configuration and production validation remain future activities.