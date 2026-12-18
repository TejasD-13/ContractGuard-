# ContractGuard – System Architecture

## 1. Architecture Overview

ContractGuard follows a client-server architecture using the MERN stack.

The frontend communicates with the backend through REST APIs. The backend handles authentication, project management, specification processing, version comparison, and impact analysis.

MongoDB stores application data, while the comparison engine processes OpenAPI specifications and identifies compatibility changes.

## 2. High-Level Architecture

```text
              USER
                |
                v
       REACT FRONTEND
        (Vite + React)
                |
                | HTTP / REST API
                | JWT Authentication
                v
       EXPRESS BACKEND
                |
       +--------+---------+
       |        |         |
       v        v         v
 Authentication Project  Specification
  Service     Service    Service
       |        |         |
       +--------+---------+
                |
                v
       COMPARISON ENGINE
                |
       +--------+---------+
       |        |         |
       v        v         v
    Breaking Non-Breaking Potentially
    Changes   Changes    Breaking
                |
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
- Displaying API projects and versions.
- Supporting OpenAPI specification uploads.
- Allowing users to select versions for comparison.
- Displaying compatibility results.
- Showing comparison history and reports.
- Managing registered API consumers.

Frontend communication with the backend will use Axios.

React Router will handle navigation, while Zustand will manage selected application state.

## 4. Backend Architecture

The backend uses Node.js and Express.js.

It is organized into separate modules:

| Module | Responsibility |
|---|---|
| Routes | Define API endpoints |
| Controllers | Handle HTTP requests and responses |
| Services | Implement application business logic |
| Models | Define MongoDB data structures |
| Middleware | Authentication and error handling |
| Validators | Validate incoming data |
| Config | Database and application configuration |
| Utils | Shared helper functions |

The comparison engine will be implemented as an independent service so its business rules can be tested without starting the Express server.

## 5. Database Architecture

MongoDB will store the following main entities:

- Users
- Projects
- API Specifications
- Comparisons
- API Consumers

Relationships between these entities will be maintained through MongoDB document references.

Each project and its associated resources will be protected by user ownership checks.

Detailed database structures will be documented in `DATABASE_DESIGN.md`.

## 6. API Specification Processing

The specification processing workflow will be:

1. Receive an uploaded OpenAPI JSON or YAML file.
2. Validate the file format and contents.
3. Parse the specification using Swagger Parser.
4. Store the validated specification and relevant metadata.
5. Associate it with the selected API project.
6. Make it available for future comparisons.

Uploaded files and parsed specification data will be handled with appropriate validation and storage controls.

## 7. API Comparison Workflow

When a user compares two API versions:

1. The frontend sends the selected version identifiers.
2. The backend verifies project ownership and version availability.
3. The specification service retrieves the corresponding specifications.
4. The comparison engine analyzes their API structures.
5. Detected changes are classified according to compatibility rules.
6. Impact analysis checks registered API consumers.
7. The backend stores the comparison results.
8. The frontend displays the results to the user.

## 8. Security Architecture

The application will implement:

- Password hashing using bcryptjs.
- JWT-based authentication.
- Authentication middleware for protected endpoints.
- Ownership checks for projects and associated resources.
- Input validation using Zod.
- File type and size restrictions for uploads.
- Centralized error handling.

## 9. Deployment Architecture

The initial application will be developed and tested locally.

The planned deployment components are:

- Frontend hosting for the React application.
- Backend hosting for the Express API.
- MongoDB Atlas for cloud database storage.

Deployment configuration will be finalized after the core application is implemented and tested.