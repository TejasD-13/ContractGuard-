# ContractGuard API Documentation

## Authentication APIs

| Method | Endpoint | Description | Authentication |
|---|---|---|---|
| POST | /api/auth/register | Register user | No |
| POST | /api/auth/login | Login user | No |
| GET | /api/auth/me | Get current user | Yes |

## Project APIs

| Method | Endpoint | Description | Authentication |
|---|---|---|---|
| POST | /api/projects | Create project | Yes |
| GET | /api/projects | Get all projects | Yes |
| GET | /api/projects/:id | Get project | Yes |
| PUT | /api/projects/:id | Update project | Yes |
| DELETE | /api/projects/:id | Delete project | Yes |

## Authentication Header

Protected endpoints require:

Authorization: Bearer <JWT_TOKEN>

## Project Object

{
    "name": "E-commerce API",
    "description": "E-commerce backend project",
    "owner": "MongoDB User ID"
}

## Specification Management APIs

Base URL:
`/api/projects/:projectId/specifications`

All endpoints require JWT authentication.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Upload OpenAPI specification |
| GET | `/` | List specifications |
| GET | `/:specId` | Get specification metadata |
| GET | `/:specId/raw` | Get full OpenAPI document |
| DELETE | `/:specId` | Soft-delete specification |

### Upload Request

Content-Type: multipart/form-data

Fields:

- specification: JSON or YAML file
- version: ContractGuard version label

Maximum file size: 5 MB.

Supported OpenAPI versions: 3.0.x and 3.1.x.

### Upload Response

Returns specification metadata, including:

- Specification ID
- Project ID
- ContractGuard version
- OpenAPI version
- API title
- API document version
- File format
- File size