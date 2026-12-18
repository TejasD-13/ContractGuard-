# ContractGuard
### API Evolution & Compatibility Intelligence Platform

**Catch breaking API changes before they break your applications.**

ContractGuard is a MERN-stack application designed to compare different versions of REST API specifications, detect potentially breaking changes, and help development teams understand their impact on API consumers.

> Project developed as part of the Frigga Cloud Labs Software Developer Intern assessment.

## Problem

When an API changes, applications and services depending on its existing contract may stop working.

Manually reviewing API specifications is time-consuming and can result in missed compatibility issues.

ContractGuard aims to automate this process by comparing OpenAPI specifications and identifying changes that may affect existing consumers.

## Planned Features

- User registration and authentication.
- API project management.
- OpenAPI JSON and YAML specification uploads.
- API version management.
- Automated API version comparison.
- Breaking, non-breaking, and potentially breaking change classification.
- Explanations and migration suggestions.
- Registered API consumer impact analysis.
- Comparison history and downloadable reports.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React.js, Vite |
| Styling | Tailwind CSS |
| Backend | Node.js, Express.js |
| Database | MongoDB, Mongoose |
| Authentication | JWT, bcryptjs |
| Validation | Zod |
| Specification Processing | Swagger Parser, js-yaml |
| HTTP Client | Axios |
| Charts | Recharts |
| Development Tools | Git, GitHub, Code0 |

## Project Structure

```text
ContractGuard/
│
├── backend/
│   └── src/
│       ├── config/
│       ├── controllers/
│       ├── middleware/
│       ├── models/
│       ├── routes/
│       ├── services/
│       ├── utils/
│       └── validators/
│
├── frontend/
│   └── src/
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
- MongoDB connection (MongoDB Atlas can be used)
- Git

### Installation

Clone the repository:

```bash
git clone https://github.com/TejasD-13/ContractGuard-.git
cd ContractGuard-
```

Install backend dependencies:

```bash
cd backend
npm install
```

Install frontend dependencies:

```bash
cd ../frontend
npm install
```

### Environment Configuration

Create `backend/.env`:

```env
PORT=5000
MONGO_URI=your_mongodb_connection_string
JWT_SECRET=your_secret_key
```

Create `frontend/.env`:

```env
VITE_API_URL=http://localhost:5000
```

Use your own environment values. Never commit actual secrets.

### Running the Application

Start the backend in one terminal:

```bash
cd backend
npm run dev
```

Start the frontend in another terminal:

```bash
cd frontend
npm run dev
```

The frontend will be available at:

`http://localhost:5173`

The backend health endpoint will be available at:

`http://localhost:5000/api/health`

*Note: These are the current development setup instructions. Database connection and application features will be completed in subsequent development stages.*

## Documentation

Detailed project documentation is maintained in the `docs/` directory.

- [Project Overview](docs/PROJECT_OVERVIEW.md)
- [Requirements](docs/REQUIREMENTS.md)
- [System Architecture](docs/SYSTEM_ARCHITECTURE.md)
- [Database Design](docs/DATABASE_DESIGN.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
- [Comparison Engine](docs/COMPARISON_ENGINE.md)
- [Testing](docs/TESTING.md)
- [Code0 Usage](docs/CODE0_USAGE.md)

## Current Development Status

- [x] Initial repository setup
- [x] Frontend React + Vite setup
- [x] Backend Express setup
- [x] Initial backend health-check endpoint
- [x] Project overview and requirements documentation
- [x] System architecture and database design documentation
- [ ] MongoDB integration
- [ ] Authentication
- [ ] Project management
- [ ] OpenAPI specification management
- [ ] API comparison engine
- [ ] Consumer impact analysis
- [ ] Comparison history and reports
- [ ] Automated testing
- [ ] Deployment

## Scope and Limitations

The initial version focuses on REST APIs described using OpenAPI specifications. Consumer impact analysis will be based on dependencies registered by users; it does not claim to discover actual runtime API usage automatically.

Compatibility classifications are rule-based assessments and may require consumer-specific context.

## Author

Developed by **Tejas D.**

GitHub: [TejasD-13](https://github.com/TejasD-13)