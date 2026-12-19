# ContractGuard – Software Requirements

## 1. Functional Requirements

### FR-01: User Authentication

- Users can register using their name, email, and password.
- Users can log in using their credentials.
- Passwords must be securely hashed.
- Authenticated routes must be protected using JWT authentication.
- Users can retrieve their current authenticated user information.
- Frontend sessions should be restored after page refresh.

**Status:** Implemented.

### FR-02: Project Management

- Users can create API projects.
- Users can view their existing projects.
- Users can update project details.
- Users can delete their projects.
- Users must only access projects they own.

**Status:** Implemented.

### FR-03: API Specification Management

- Users can upload OpenAPI specification files.
- Supported formats include JSON and YAML.
- The system validates uploaded specifications.
- Users can maintain multiple versions of a specification.
- Each version is associated with its project.
- Users can retrieve specification metadata and raw documents.
- Users can soft-delete specifications.

**Status:** Implemented.

### FR-04: API Version Comparison

- Users can select two versions of an API for comparison.
- The system compares their API structures.
- The system identifies added, removed, and modified API elements within its supported comparison rules.
- Each detected change includes a description and classification.
- Users can view detailed comparison results.

**Status:** Implemented, with known comparison-engine limitations.

### FR-05: Compatibility Classification

The comparison engine classifies changes into three categories:

- **Breaking:** Changes that are likely to affect existing API consumers.
- **Non-breaking:** Changes that generally preserve backward compatibility.
- **Potentially breaking:** Changes whose compatibility depends on consumer usage or additional context.

**Status:** Implemented for supported change types.

### FR-06: Impact Analysis

- Users can register services or applications that consume their APIs.
- Users can associate consumers with relevant API projects and endpoints.
- The system identifies registered consumers that may be affected by detected changes.
- Impact results include risk classifications and affected endpoint information.

**Status:** Implemented using manually registered consumer dependencies.

### FR-07: Comparison History

- Users can view previous comparisons.
- Each comparison stores the compared specification versions and detected changes.
- Users can reopen previous comparison results.
- Comparison history supports pagination.

**Status:** Implemented.

### FR-08: Reports

- Users can view summaries of comparison results.
- Reports show breaking, non-breaking, and potentially breaking changes.
- Users can view detailed comparison information.
- Migration suggestions are available for supported changes.

**Status:** Comparison reports and migration suggestions implemented. Downloadable report export is not currently implemented.

### FR-09: Migration Suggestions

- The system generates migration recommendations for supported breaking changes.
- Non-breaking changes are excluded from migration suggestions.
- Unsupported changes are identified separately.
- Users can view suggestions alongside comparison reports.

**Status:** Implemented using predefined migration rules.

### FR-10: Consumer Management

- Users can register API consumers.
- Users can retrieve consumer information.
- Users can update consumer details and endpoint dependencies.
- Users can soft-delete consumers.
- Consumers are associated with individual projects.

**Status:** Implemented.

## 2. Non-Functional Requirements

### NFR-01: Security

- Passwords must never be stored as plain text.
- Protected endpoints must require valid authentication.
- Users must not access another user's project data.
- Uploaded files must be validated before processing.
- Project-scoped operations must verify project access.

### NFR-02: Performance

- The system should process reasonably sized OpenAPI specifications efficiently.
- API requests should return appropriate responses without unnecessary delays.
- Comparison history should support paginated retrieval.

### NFR-03: Reliability

- Invalid specifications must produce understandable error messages.
- Failed comparisons must not create misleading results.
- The application should handle unexpected server errors safely.
- Important API operations should return appropriate HTTP status codes.

### NFR-04: Maintainability

- Backend code should follow a modular structure.
- Comparison logic should be separated from HTTP route handling.
- Important business rules should have automated tests.
- Documentation should describe implemented functionality and known limitations.

### NFR-05: Usability

- The interface should be simple and easy to navigate.
- Comparison results should clearly explain detected changes.
- Users should receive useful validation and error messages.
- Project and consumer management should be accessible through the application interface.

## 3. Technology Requirements

| Component | Technology |
|---|---|
| Frontend | React.js, Vite |
| Styling | CSS |
| Backend | Node.js, Express.js |
| Database | MongoDB |
| ODM | Mongoose |
| Authentication | JWT, bcryptjs |
| Validation | Zod |
| API Specification Parser | Swagger Parser |
| YAML Processing | js-yaml |
| HTTP Client | Axios |
| State Management | Zustand |
| Data Fetching | TanStack Query |
| Charts | Recharts |
| Routing | React Router |
| Testing | Node.js built-in test runner |
| Version Control | Git and GitHub |
| Development Assistant | Code0 |

## 4. Project Constraints

- The initial release focuses on REST APIs using OpenAPI specifications.
- Consumer impact analysis uses manually registered dependencies.
- Compatibility classifications are based on implemented comparison rules.
- Migration suggestions are limited to supported predefined rules.
- The initial version does not perform automatic production traffic monitoring.
- The application does not automatically discover consumer dependencies from source code.
- Advanced OpenAPI schema constructs require further comparison-engine improvements.
- The application is developed within the assessment timeline.

## 5. Acceptance Criteria

The application is considered functionally implemented when:

1. A user can register and log in.
2. A user can create and manage an API project.
3. A user can upload valid OpenAPI JSON or YAML specifications.
4. The system can compare two specification versions.
5. Supported detected changes receive compatibility classifications.
6. Users can view explanations for detected changes.
7. Registered API consumers can be included in impact analysis.
8. Previous comparisons can be accessed.
9. Migration suggestions can be generated for supported changes.
10. Automated tests cover important comparison and migration rules.
11. The application and setup instructions are documented in GitHub.

### Outstanding Items

- Downloadable comparison report export.
- Full integration testing.
- Deployment and production validation.