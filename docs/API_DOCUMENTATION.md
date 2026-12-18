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