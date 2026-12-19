# ContractGuard
### API Evolution & Compatibility Intelligence Platform

**Catch breaking API changes before they break your applications.**

ContractGuard is a MERN-stack application that helps development teams manage API specifications, compare different API versions, identify compatibility issues, and understand the potential impact of API changes on registered consumers.

Developed as part of the **Frigga Cloud Labs Software Developer Intern Assessment**.

## Problem Statement

APIs evolve continuously as applications grow. However, changes to existing API contracts can introduce breaking changes that affect applications and services depending on them.

Manually reviewing API specifications is time-consuming and can result in missed compatibility issues.

ContractGuard addresses this problem by providing a centralized platform to manage OpenAPI specifications, compare API versions, classify changes, and analyze their potential impact on registered API consumers.

## Features

### Authentication and Project Management
- User registration and login.
- JWT-based authentication.
- Protected application routes.
- Session restoration after browser refresh.
- Create, view, update, and delete API projects.

### OpenAPI Specification Management
- Upload OpenAPI specifications in JSON and YAML formats.
- Associate multiple specification versions with projects.
- Validate uploaded specifications.
- View and manage uploaded specifications.
- Soft-delete specifications.

### API Comparison Engine
- Compare two versions of an API specification.
- Detect endpoint and HTTP method changes.
- Identify request and response property changes.
- Classify changes as breaking, non-breaking, or potentially breaking.
- Generate comparison reports.

### Migration Suggestions
- Generate migration suggestions for supported breaking changes.
- Identify changes for which automated suggestions are not supported.

### Consumer Management and Impact Analysis
- Register API consumers manually.
- Manage consumer details and endpoint dependencies.
- Analyze registered consumers against API comparison results.
- Identify potentially affected consumers.

### Comparison History
- Maintain comparison history for individual projects.
- View detailed comparison reports.
- Access previous compatibility analysis.

### Dashboard
- View project, specification, and comparison statistics.
- Monitor recent projects and comparisons.
- View breaking-change statistics.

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
| HTTP Client | Axios |
| State Management | Zustand |
| Data Fetching | TanStack Query |
| Charts | Recharts |
| Development Tools | Git, GitHub, Code0 |

## Project Structure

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
│   │   ├── utils/
│   │   └── validators/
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
│   └── CODE0_USAGE.md
│
├── screenshots/
├── .gitignore
└── README.md
```

## Getting Started

### Prerequisites

- Node.js and npm
- MongoDB local installation or MongoDB Atlas
- Git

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
```

Create `frontend/.env`:

```env
VITE_API_URL=http://localhost:5000/api
```

Replace the example values with your own configuration.

**Never commit actual credentials or environment secrets.**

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

## Documentation

Detailed technical documentation is available in the `docs/` directory.

- [Project Overview](docs/PROJECT_OVERVIEW.md)
- [Requirements](docs/REQUIREMENTS.md)
- [System Architecture](docs/SYSTEM_ARCHITECTURE.md)
- [Database Design](docs/DATABASE_DESIGN.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
- [Comparison Engine](docs/COMPARISON_ENGINE.md)
- [Testing](docs/TESTING.md)
- [Code0 Usage](docs/CODE0_USAGE.md)

## Current Development Status

| Module | Status |
|---|---|
| Repository and application setup | Complete |
| MongoDB integration | Implemented |
| Authentication and authorization | Implemented |
| Project management | Implemented |
| OpenAPI specification management | Implemented |
| API comparison engine | Implemented |
| Comparison reports | Implemented |
| Migration suggestions | Implemented |
| Consumer management | Implemented |
| Consumer impact analysis | Implemented |
| Comparison history | Implemented |
| Dashboard integration | Implemented |
| Settings and specifications pages | Implemented |
| Authentication session restoration | Implemented |
| Full integration testing | Pending |
| Deployment | Pending |

## Scope and Limitations

- The current implementation focuses on REST APIs described using OpenAPI specifications.
- Consumer dependencies are registered manually by users. The application does not automatically discover actual runtime API usage.
- Consumer impact analysis identifies potential impacts based on registered endpoint dependencies.
- Compatibility classifications are rule-based assessments and may require additional context.
- Migration suggestions are generated only for supported change types.
- Advanced OpenAPI constructs and complex schema relationships may require further comparison-engine improvements.

## Author

**Tejas D.**

GitHub: [TejasD-13](https://github.com/TejasD-13)