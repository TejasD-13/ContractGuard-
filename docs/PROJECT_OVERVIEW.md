# ContractGuard – API Evolution & Compatibility Intelligence Platform

## 1. Introduction

ContractGuard is a web-based platform designed to identify potentially breaking changes between different versions of REST API specifications.

When backend developers modify an API, existing applications and services that consume that API may stop working because of changes to endpoints, request parameters, request bodies, response structures, or other API contract elements.

ContractGuard helps development teams detect these changes before deploying a new API version.

## 2. Problem Statement

API changes can introduce compatibility issues for applications and services that depend on existing API contracts.

Manually reviewing API specifications is time-consuming and can lead to missed changes. These issues may cause unexpected application failures and additional debugging effort.

There is a need for a platform that can compare API specifications, identify compatibility risks, and explain their potential impact.

## 3. Proposed Solution

ContractGuard provides a centralized platform where users can:

- Create and manage API projects.
- Upload and maintain different versions of OpenAPI specifications.
- Compare two API versions.
- Identify breaking, non-breaking, and potentially breaking changes.
- Understand the impact of detected changes.
- Register API consumers and identify potentially affected services.
- Generate migration suggestions for supported changes.
- View previous comparisons and their results.
- Manage their account and authenticated sessions.

## 4. Main Objectives

1. Automate the comparison of API specifications.
2. Detect potentially breaking API contract changes.
3. Provide understandable explanations for detected changes.
4. Help developers identify affected API consumers.
5. Maintain specification version and comparison history.
6. Generate recommendations for supported migration scenarios.
7. Provide a simple interface for managing API compatibility.

## 5. Technology Stack

### Frontend

- React.js
- Vite
- JavaScript
- CSS
- React Router
- Axios
- Zustand
- Recharts

### Backend

- Node.js
- Express.js
- MongoDB
- Mongoose
- JWT Authentication
- bcryptjs
- Zod Validation

### API Specification Processing

- OpenAPI Specification
- Swagger Parser
- YAML Parser

### Testing and Development

- Node.js built-in test runner
- Git and GitHub
- Code0 AI Development Assistant

## 6. Implemented Features

### 6.1 Authentication and User Management

- User registration and login.
- JWT-based authentication.
- Protected API routes.
- Password hashing.
- Current-user retrieval.
- Frontend session restoration after page refresh.
- Logout functionality.

### 6.2 Project Management

- Create API projects.
- Retrieve project lists.
- View individual project details.
- Update project information.
- Delete projects.

### 6.3 OpenAPI Specification Management

- Upload JSON and YAML OpenAPI documents.
- Validate uploaded specifications.
- Support OpenAPI 3.0.x and 3.1.x.
- Associate specifications with projects.
- Maintain ContractGuard version labels.
- Retrieve specification metadata.
- View raw OpenAPI documents.
- Soft-delete specifications.
- Prevent duplicate active specification versions within a project.

### 6.4 API Comparison Engine

- Compare two OpenAPI specification versions.
- Detect added and removed endpoints.
- Detect added and removed HTTP methods.
- Analyze request compatibility.
- Analyze response compatibility.
- Classify detected changes by severity.
- Generate comparison summaries and detailed reports.

### 6.5 Comparison History

- Store comparison results.
- Retrieve project-specific comparison history.
- Support paginated history retrieval.
- View individual comparison reports.

### 6.6 Consumer Registry and Impact Analysis

ContractGuard includes a Consumer Registry that allows project owners to register applications and services that consume their APIs.

Each consumer can maintain a list of API endpoints and HTTP methods it depends on, along with information about its responsible team and deployment environment.

Key capabilities:

- Register applications and services as API consumers.
- Maintain consumer information and endpoint dependencies.
- Retrieve and update registered consumers.
- Soft-delete consumers.
- Associate consumers with individual projects.
- Identify potentially affected consumers.
- Classify impact as HIGH or MEDIUM risk.
- Display affected endpoints and their corresponding API changes.

#### How It Works

1. A user creates or selects a project.
2. The user registers applications that consume the project's APIs.
3. Each application declares its endpoint dependencies.
4. The user compares two OpenAPI specification versions.
5. ContractGuard identifies breaking and potentially breaking changes.
6. The Impact Analysis module matches those changes against registered consumer dependencies.
7. ContractGuard generates an impact report showing affected and unaffected consumers.

#### Example

Suppose a project contains a registered consumer named `Products Dashboard`.

Its dependencies include:

- GET `/products`
- GET `/orders`

A new API version removes `/products` and removes the GET method from `/orders`.

ContractGuard identifies matching breaking changes and reports Products Dashboard as a HIGH-risk consumer.

**Limitation:** Consumer dependencies are manually registered. Impact analysis identifies potential impact based on declared dependencies and does not automatically inspect source code or verify runtime failures.

### 6.7 Migration Suggestions

- Generate migration recommendations for supported breaking changes.
- Exclude non-breaking changes from migration suggestions.
- Identify unsupported changes for which no migration rule is available.
- Display generated suggestions alongside comparison reports.

The migration suggestion engine uses predefined rules and does not automatically modify API specifications or application source code.

### 6.8 Frontend Application

The React frontend provides:

- Dashboard with project and comparison statistics.
- Project management interface.
- Specification management interface.
- API comparison interface, detailed reports, migration suggestions, and history.
- Consumer management and consumer impact analysis.
- Pre-change Source Impact Analysis hub (`/analyses`), project workflow (`/projects/:projectId/analyses`) supporting both ZIP upload and GitHub branch import, live polling/cancellation, unified reports (`/projects/:projectId/analyses/:analysisId`), and paginated findings explorer.
- Account settings.

### 6.9 Pre-Change Source-Code Impact Analysis (Phases 2–4)

- **Language scope:** Static AST analysis of JavaScript and TypeScript files (`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`) using the TypeScript Compiler API. Uploaded or imported code is never executed.
- **Ingestion paths:**
  - Hardened ZIP upload (`sourceType: "ZIP_UPLOAD"`) with magic-byte validation, path-traversal/symlink/zip-bomb guards, isolated temp storage, and GridFS archive persistence.
  - GitHub repository branch import (`sourceType: "GITHUB"`) for public repos and private repos using encrypted (AES-256-GCM) fine-grained read-only credentials or installation tokens (`GITHUB_TOKEN_ENCRYPTION_KEY`), reusing the same ZIP validation, extraction, and GridFS pipeline.
- **Unified workflow:** Background worker-thread execution (`PENDING → PROCESSING → COMPLETED / FAILED / CANCELLED`), OpenAPI change-to-code correlation, consumer impact synthesis, migration suggestions, and paginated `AnalysisFinding` persistence.

## 7. Expected Outcome

The outcome is a functional MERN application that allows development teams to manage API specifications, compare versions, detect compatibility risks, and understand the potential impact of API changes.

The platform provides an organized interface for project management, specification management, comparison reports, and consumer impact information.

## 8. Project Scope

The initial implementation focuses on REST APIs described using OpenAPI specifications.

The platform uses manually registered consumer dependencies and rule-based comparison and migration analysis.

Advanced capabilities such as automated runtime monitoring, real-time production traffic analysis, and automatic source-code dependency discovery are outside the current implementation scope.

## 9. Known Limitations

- Static analysis currently supports JavaScript/TypeScript files only and is single-file intra-procedural (no cross-file dataflow or runtime execution).
- Correlation uses conservative `HIGH` / `MEDIUM` / `LOW` confidence levels; dynamic URLs, dynamic property keys, and ambiguous endpoints are flagged rather than overstated as confirmed impacts.
- Consumer dependencies must be registered manually.
- GitHub private repository access relies on user-supplied read-only credentials (`GITHUB_TOKEN_ENCRYPTION_KEY` required) and has been verified with local mock HTTP tests rather than live GitHub OAuth/App servers.
- Migration suggestions are limited to predefined rules and do not modify specifications or application code automatically.
- The platform does not verify actual runtime compatibility.

## 10. Future Enhancements

Potential improvements include:

1. More comprehensive OpenAPI schema compatibility analysis.
2. Improved support for complex schema references and composition.
3. Expanded migration recommendation rules.
4. Automated source-code dependency discovery.
5. Runtime API monitoring and compatibility validation.
6. Additional reporting and export capabilities.