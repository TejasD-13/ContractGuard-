# ContractGuard
### API Evolution & Compatibility Intelligence Platform

**Catch breaking API changes before they break your applications.**

ContractGuard is a full-stack API evolution and compatibility intelligence platform that helps developers understand how changes to an API can affect existing applications.

## Problem Statement

APIs are constantly evolving as applications grow. Developers introduce new endpoints, modify response structures, rename properties, and remove outdated fields.

However, an API change that appears small can have a significant impact on applications that already depend on it.

For example, consider an API that initially returns a product with the properties `id`, `name`, `category`, and `price`.

In a proposed API version, the developer renames `name` to `productName` and removes `category`.

Although these changes may be valid from the API provider's perspective, existing applications might still contain references to `product.name` and `product.category`. As a result, parts of the application could stop working when the new API version is introduced.

Identifying these dependencies manually requires developers to search through source code, understand API usage, and determine which components might be affected. This process can be time-consuming and error-prone, particularly in larger applications.

**ContractGuard addresses this problem by connecting API specification comparison with source-code impact analysis.**

Developers can provide their existing and proposed OpenAPI specifications along with their application's source code. ContractGuard identifies API changes, analyzes supported JavaScript and TypeScript files, correlates API changes with relevant source-code references, and generates a unified impact report with migration recommendations.

The goal is to help developers understand potential compatibility issues before implementing or releasing API changes.

---

## Key Features

### 1. Authentication and Project Management
- User registration and login.
- JWT-based authentication.
- Protected application routes.
- Session restoration after browser refresh.
- Create, view, update, and delete API projects.

### 2. OpenAPI Specification Management
- Upload OpenAPI specifications in JSON and YAML formats.
- Associate multiple specification versions with projects.
- Validate uploaded specifications.
- View and manage uploaded specifications.
- Soft-delete specifications.

### 3. API Comparison Engine
- Compare two versions of an API specification.
- Detect endpoint and HTTP method changes.
- Identify request and response property changes.
- Analyze nested schemas, arrays, references, and supported schema compositions.
- Classify changes as breaking, non-breaking, or potentially breaking.
- Generate detailed comparison reports.

### 4. Source Code Integration
Developers can provide their existing application source code through:

- ZIP archive upload.
- GitHub repository integration.
- Repository and branch selection.
- Support for private repositories through encrypted GitHub credentials.

Uploaded source code is processed in an isolated temporary workspace. The application code is never executed during analysis.

### 5. Static Source Code Analysis
- JavaScript and TypeScript source-code analysis.
- AST-based parsing using the TypeScript Compiler API.
- API call extraction for supported Fetch and Axios patterns.
- Response-property reference extraction.
- Identification of relevant source-code locations.
- Correlation of API changes with source-code references.
- Confidence-based impact classification.

### 6. Unified Impact Analysis
Combines API comparison results, source-code findings, and registered consumer dependencies.

The unified report provides:
- Breaking and potentially breaking changes.
- Affected API endpoints.
- Affected source files.
- Relevant source-code references.
- Confidence information.
- Ambiguous and unresolved references.
- Registered consumer impact.
- Recommended migration actions.

### 7. Migration Suggestions
- Generate migration suggestions for supported breaking changes.
- Identify potential property rename candidates.
- Provide recommendations for removed or modified response properties.
- Highlight changes requiring manual investigation.

### 8. Consumer Management
- Register API consumers manually.
- Manage consumer details and endpoint dependencies.
- Analyze registered consumers against API changes.
- Identify potentially affected consumers.

### 9. Analysis and Comparison History
- Maintain API comparison history.
- Maintain source-code impact analysis history.
- View detailed analysis reports.
- Access previous compatibility results.
- Cancel running analyses.

### 10. Dashboard
- View project, specification, and comparison statistics.
- Monitor recent projects and comparisons.
- View breaking-change statistics.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React.js, Vite |
| Styling | CSS |
| Backend | Node.js, Express.js |
| Database | MongoDB, Mongoose |
| Authentication | JWT, bcryptjs |
| Validation | Zod |
| Specification Processing | Swagger Parser, js-yaml |
| Static Code Analysis | TypeScript Compiler API |
| ZIP Processing | yauzl |
| Source Storage | MongoDB GridFS |
| Background Processing | Node.js Worker Threads |
| HTTP Client | Axios |
| State Management | Zustand |
| Data Fetching | TanStack Query |
| Charts | Recharts |
| Testing | Node.js Test Runner |
| Development Tools | Git, GitHub, Code0 |

---

## Project Architecture

```text
ContractGuard/
│
├── backend/
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── middleware/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── services/
│   │   │   ├── sourceIngestion/
│   │   │   ├── codeAnalysis/
│   │   │   └── analysis/
│   │   ├── utils/
│   │   ├── validators/
│   │   └── workers/
│   │
│   └── test-specs/
│
├── frontend/
│   └── src/
│       ├── assets/
│       ├── components/
│       ├── hooks/
│       ├── layouts/
│       ├── pages/
│       ├── schemas/
│       ├── services/
│       ├── store/
│       └── utils/
│
├── docs/
│   ├── PROJECT_OVERVIEW.md
│   ├── REQUIREMENTS.md
│   ├── SYSTEM_ARCHITECTURE.md
│   ├── DATABASE_DESIGN.md
│   ├── API_DOCUMENTATION.md
│   ├── COMPARISON_ENGINE.md
│   ├── TESTING.md
│   ├── SOURCE_INGESTION_FOUNDATION.md
│   └── CODE0_USAGE.md
│
├── screenshots/
├── .gitignore
└── README.md
```

---

## Getting Started

### Prerequisites

- Node.js 20 or later.
- npm.
- MongoDB local installation or MongoDB Atlas.
- Git.

### 1. Clone the Repository

```bash
git clone https://github.com/TejasD-13/ContractGuard-.git
cd ContractGuard-
```

### 2. Install Backend Dependencies

```bash
cd backend
npm install
```

### 3. Install Frontend Dependencies

Open another terminal:

```bash
cd frontend
npm install
```

### 4. Environment Configuration

Create `backend/.env`:

```env
PORT=5000
MONGO_URI=your_mongodb_connection_string
JWT_SECRET=your_secret_key
GITHUB_TOKEN_ENCRYPTION_KEY=your_32_byte_encryption_key
```

Create `frontend/.env`:

```env
VITE_API_URL=http://localhost:5000/api
```

Replace the example values with your own configuration.

The GitHub encryption key must be a valid 32-byte key encoded as hexadecimal or Base64.

Never commit actual credentials or environment secrets.

### 5. Run the Application

Start the backend:

```bash
cd backend
npm run dev
```

Start the frontend in another terminal:

```bash
cd frontend
npm run dev
```

### 6. Access the Application

| Service | URL |
|---|---|
| Frontend | http://localhost:5173 |
| Backend | http://localhost:5000 |
| Health Check | http://localhost:5000/api/health |

---

## Demo Application

To demonstrate source-code impact analysis, a separate sample application repository has been created.

**Test Repository:**  
https://github.com/TejasD-13/DemoApp-for-testing

This repository is independent of ContractGuard and is used as an external application for testing API impact analysis.

### Demonstration Scenario

The sample application contains a Products API and a React component that consumes its response.

Two OpenAPI specifications are provided:

**Version 1**
- `id`
- `name`
- `category`
- `price`

**Version 2**
- `id`
- `productName`
- `price`

ContractGuard analyzes these changes against the sample application's source code.

It identifies references to the renamed `name` property and removed `category` property in `ProductList.jsx`, then provides migration recommendations.

This demonstrates how ContractGuard connects API changes with existing application code.

---

## Demo Login

For demonstration purposes:

| Field | Value |
|---|---|
| Email | tejas@gmail.com |
| Password | tejas123 |

**Note:** These are demonstration account credentials only. Do not use this account for sensitive information.

---

## Documentation

Detailed technical documentation is available in the `docs/` directory:

- Project Overview
- Requirements
- System Architecture
- Database Design
- API Documentation
- Comparison Engine
- Source Ingestion Foundation
- Testing
- Code0 Usage

---

## Testing

The project includes automated tests covering:

- Authentication and project authorization.
- OpenAPI specification management.
- API comparison and change classification.
- ZIP validation and secure extraction.
- Source-code ingestion and storage.
- JavaScript and TypeScript AST analysis.
- API call and property reference extraction.
- API change-to-source-code correlation.
- Unified impact report generation.
- GitHub integration and credential encryption.
- Analysis lifecycle, cancellation, and history.
- Finding persistence and pagination.

Latest recorded automated test results:

- Backend tests: 256 passed.
- Failed tests: 0.
- Skipped tests: 3 (platform-specific Windows limitations).

Frontend production build and lint checks completed successfully. Lint reported warnings but no errors.

---

## Scope and Limitations

- The current implementation focuses on REST APIs described using OpenAPI specifications.
- Source-code impact analysis currently supports JavaScript and TypeScript.
- Static analysis focuses on supported Fetch and Axios patterns.
- Code correlation is primarily intra-file and does not provide complete cross-file or runtime dataflow analysis.
- Dynamic expressions and complex application-specific API wrappers may not be fully resolved.
- Registered consumer impact depends on manually provided consumer dependencies.
- Compatibility classifications are rule-based assessments and may require developer review.
- Migration suggestions are generated only for supported change types.
- GitHub integration supports repository retrieval; a complete GitHub App OAuth installation and callback workflow is not implemented.
- Analysis runs use an in-process worker pool rather than a distributed job queue.

---

## Author

**Tejas D.**

Computer Engineering

GitHub: https://github.com/TejasD-13

Developed as part of the **Frigga Cloud Labs Software Developer Intern Assessment**.