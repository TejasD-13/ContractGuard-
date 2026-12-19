# ContractGuard – API Evolution & Compatibility Intelligence Platform

## 1. Introduction

ContractGuard is a web-based platform designed to identify potentially breaking changes between different versions of REST API specifications.

When backend developers modify an API, existing applications and services that consume that API may stop working because of changes to endpoints, request parameters, request bodies, response structures, or authentication requirements.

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
- View previous comparisons and their results.

## 4. Main Objectives

1. Automate the comparison of API specifications.
2. Detect potentially breaking API contract changes.
3. Provide understandable explanations for detected changes.
4. Help developers identify affected API consumers.
5. Maintain version and comparison history.
6. Provide a simple interface for managing API compatibility.

## 5. Technology Stack

### Frontend
- React.js
- Vite
- Tailwind CSS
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
- Zod Validation

### API Specification Processing
- OpenAPI Specification
- Swagger Parser
- YAML Parser

### Testing and Development
- Git and GitHub
- Jest and Supertest (planned)
- Code0 AI Development Assistant

## 6. Expected Outcome

The expected outcome is a functional MERN application that allows development teams to manage API specifications, compare versions, detect compatibility risks, and understand the potential impact of API changes.

The platform will provide an organized dashboard, comparison reports, and API consumer impact information.

## 7. Project Scope

The initial implementation focuses on REST APIs described using OpenAPI specifications.

Advanced capabilities such as automated runtime monitoring and real-time production traffic analysis are outside the initial project scope.

## Implementated Features


## Consumer Registry and Impact Analysis

ContractGuard includes a Consumer Registry that allows project owners to register applications and services that consume their APIs.

Each consumer can maintain a list of API endpoints and HTTP methods it depends on, along with information about its responsible team and deployment environment.

### Key Features

- Register applications and services as API consumers.
- Maintain consumer information and endpoint dependencies.
- Retrieve and update registered consumers.
- Soft-delete consumers without permanently removing their records.
- Associate consumers with individual projects.
- Identify consumers affected by breaking API changes.
- Classify consumer impact as HIGH or MEDIUM risk.
- Display affected endpoints and their corresponding API changes.

### How It Works

1. A user creates or selects a project.
2. The user registers applications that consume the project's APIs.
3. Each application declares its endpoint dependencies.
4. The user compares two OpenAPI specification versions.
5. ContractGuard identifies breaking and potentially breaking changes.
6. The Impact Analysis module matches those changes against registered consumer dependencies.
7. ContractGuard generates an impact report showing affected and unaffected consumers.

### Example

Suppose a project contains a registered consumer named `Products Dashboard`.

Its dependencies include:

- GET `/products`
- GET `/orders`

A new API version removes `/products` and removes the GET method from `/orders`.

ContractGuard identifies both changes as breaking and reports Products Dashboard as a HIGH-risk consumer.

### Implementation Details

The module is implemented using:

- MongoDB and Mongoose for consumer storage.
- Express.js for REST API endpoints.
- JWT authentication and project ownership middleware.
- A rule-based impact analysis service.
- Node.js built-in test runner for automated testing.

**Limitation:** Consumer dependencies are manually registered. Impact analysis identifies potential impact based on declared dependencies and does not automatically inspect source code or verify runtime failures.