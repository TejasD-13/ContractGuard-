# ContractGuard – Software Requirements

## 1. Functional Requirements

### FR-01: User Authentication
- Users can register using their name, email, and password.
- Users can log in using their credentials.
- Passwords must be securely hashed.
- Authenticated routes must be protected using JWT authentication.

### FR-02: Project Management
- Users can create API projects.
- Users can view their existing projects.
- Users can update project details.
- Users can delete their projects.
- Users must only access projects they own.

### FR-03: API Specification Management
- Users can upload OpenAPI specification files.
- The initial supported formats will be JSON and YAML.
- The system must validate uploaded specifications.
- Users can maintain multiple versions of a specification.
- Each version must be associated with its project.

### FR-04: API Version Comparison
- Users can select two versions of an API for comparison.
- The system must compare their API structures.
- The system must identify added, removed, and modified API elements.
- Each detected change must include a description and classification.

### FR-05: Compatibility Classification
The comparison engine must classify changes into three categories:

- **Breaking:** Changes that are likely to affect existing API consumers.
- **Non-breaking:** Changes that generally preserve backward compatibility.
- **Potentially breaking:** Changes whose compatibility depends on how consumers use the API or on additional context.

### FR-06: Impact Analysis
- Users can register services or applications that consume their APIs.
- Users can associate consumers with relevant API projects and endpoints.
- The system must identify registered consumers that may be affected by detected changes.
- Impact results must be presented with clear explanations.

### FR-07: Comparison History
- Users can view previous comparisons.
- Each comparison must store the compared versions and detected changes.
- Users can reopen previous comparison results.

### FR-08: Reports
- Users can view a summary of comparison results.
- Reports must show breaking, non-breaking, and potentially breaking changes.
- Users should be able to download comparison reports.

## 2. Non-Functional Requirements

### NFR-01: Security
- Passwords must never be stored as plain text.
- Protected endpoints must require valid authentication.
- Users must not access another user's project data.
- Uploaded files must be validated before processing.

### NFR-02: Performance
- The system should process reasonably sized OpenAPI specifications efficiently.
- API requests should return appropriate responses without unnecessary delays.

### NFR-03: Reliability
- Invalid specifications must produce understandable error messages.
- Failed comparisons must not create misleading results.
- The application should handle unexpected server errors safely.

### NFR-04: Maintainability
- Backend code should follow a modular structure.
- Comparison logic should be separated from HTTP route handling.
- Important business rules should have automated tests.

### NFR-05: Usability
- The interface should be simple and easy to navigate.
- Comparison results should clearly explain detected changes.
- Users should receive useful validation and error messages.

## 3. Technology Requirements

| Component | Technology |
|---|---|
| Frontend | React.js, Vite |
| Styling | Tailwind CSS |
| Backend | Node.js, Express.js |
| Database | MongoDB |
| ODM | Mongoose |
| Authentication | JWT, bcryptjs |
| Validation | Zod |
| API Specification Parser | Swagger Parser |
| HTTP Client | Axios |
| Charts | Recharts |
| Version Control | Git and GitHub |
| Development Assistant | Code0 |

## 4. Project Constraints

- The initial release focuses on REST APIs using OpenAPI specifications.
- Consumer impact analysis will use manually registered dependencies.
- Compatibility classifications will be based on documented comparison rules.
- The initial version will not perform automatic production traffic monitoring.
- The application will be developed and tested within the assessment timeline.

## 5. Acceptance Criteria

The initial application will be considered functional when:

1. A user can register and log in.
2. A user can create and manage an API project.
3. A user can upload valid OpenAPI JSON or YAML specifications.
4. The system can compare two versions of a specification.
5. Detected changes receive appropriate compatibility classifications.
6. Users can view explanations for detected changes.
7. Registered API consumers can be included in impact analysis.
8. Previous comparisons can be accessed.
9. Automated tests cover important comparison rules.
10. The application and setup instructions are documented in GitHub.