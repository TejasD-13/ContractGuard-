# ContractGuard API Documentation

## 1. Overview

ContractGuard provides REST APIs for managing projects, OpenAPI specifications, API comparisons, registered consumers, and consumer impact analysis.

**Base URL:**

```text
http://localhost:5000/api
```

Protected endpoints require JWT authentication.

## 2. Authentication APIs

| Method | Endpoint | Description | Authentication |
|---|---|---|---|
| POST | `/auth/register` | Register a new user | No |
| POST | `/auth/login` | Authenticate a user | No |
| GET | `/auth/me` | Get the currently authenticated user | Yes |

### Authentication Header

Protected endpoints require:

```http
Authorization: Bearer <JWT_TOKEN>
```

## 3. Project Management APIs

| Method | Endpoint | Description | Authentication |
|---|---|---|---|
| POST | `/projects` | Create a project | Yes |
| GET | `/projects` | Get all projects belonging to the user | Yes |
| GET | `/projects/:id` | Get project details | Yes |
| PUT | `/projects/:id` | Update a project | Yes |
| DELETE | `/projects/:id` | Delete a project | Yes |

### Example Project Request

```json
{
  "name": "E-commerce API",
  "description": "E-commerce backend project"
}
```

Projects are associated with their owner.

## 4. Specification Management APIs

**Base URL:**

```text
/api/projects/:projectId/specifications
```

All endpoints require JWT authentication and project access verification.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Upload an OpenAPI specification |
| GET | `/` | List project specifications |
| GET | `/:specId` | Get specification metadata |
| GET | `/:specId/raw` | Get the full OpenAPI document |
| DELETE | `/:specId` | Soft-delete a specification |

### Upload Specification

**Method:** `POST`

**Content-Type:** `multipart/form-data`

Fields:

| Field | Type | Description |
|---|---|---|
| `file` | File | JSON or YAML OpenAPI document |
| `version` | String | ContractGuard version label |

**Maximum file size:** 5 MB.

Supported file formats:
- JSON
- YAML

Supported OpenAPI versions:
- OpenAPI 3.0.x
- OpenAPI 3.1.x

### Successful Upload Response

**Status:** `201 Created`

The response contains specification information under the `data` property, including:

- Specification ID
- Project ID
- ContractGuard version
- OpenAPI version
- API title
- API document version
- File format
- File size

### Specification Deletion

Specifications are soft-deleted. The record is marked inactive rather than immediately removed from the database.

## 5. API Comparison APIs

**Base URL:**

```text
/api/projects/:projectId/comparisons
```

All endpoints require JWT authentication and project access verification.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Compare two specifications |
| GET | `/` | Get comparison history |
| GET | `/:comparisonId` | Get comparison details |
| GET | `/:comparisonId/impact` | Analyze consumer impact |
| GET | `/:comparisonId/migration-suggestions` | Generate migration suggestions |

### Create Comparison

**Method:** `POST`

**Request Body:**

```json
{
  "oldSpecificationId": "OLD_SPECIFICATION_ID",
  "newSpecificationId": "NEW_SPECIFICATION_ID"
}
```

The comparison engine analyzes the two selected specifications and records the detected changes.

### Comparison History

**Method:** `GET`

Optional query parameters:

| Parameter | Description |
|---|---|
| `page` | Page number |
| `limit` | Number of records per page |

Example:

```text
/api/projects/:projectId/comparisons?page=1&limit=10
```

The response includes pagination information and comparison records.

### Get Comparison Details

**Method:** `GET`

Returns the comparison record, including:

- Old and new specification versions
- Compatibility result
- Change summary
- Detected changes
- Comparison metadata

### Compatibility Results

The comparison engine classifies detected changes using severity categories:

- `BREAKING`
- `NON_BREAKING`
- `POTENTIALLY_BREAKING`

The overall comparison also reports a compatibility classification.

## 6. Consumer Registry APIs

The Consumer Registry allows project owners to register applications or services that depend on specific API endpoints.

**Base URL:**

```text
/api/projects/:projectId/consumers
```

All endpoints require JWT authentication and project access verification.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/` | Register a consumer |
| GET | `/` | List project consumers |
| GET | `/:consumerId` | Get consumer details |
| PUT | `/:consumerId` | Update a consumer |
| DELETE | `/:consumerId` | Soft-delete a consumer |

### Register Consumer

**Method:** `POST`

**Request Body:**

```json
{
  "name": "Products Dashboard",
  "description": "Dashboard consuming product APIs",
  "team": "Dashboard Team",
  "contactEmail": "team@example.com",
  "environment": "PRODUCTION",
  "consumedEndpoints": [
    {
      "path": "/products",
      "method": "GET"
    },
    {
      "path": "/orders",
      "method": "GET"
    }
  ]
}
```

Supported environments:

- `DEVELOPMENT`
- `STAGING`
- `PRODUCTION`

### Consumer Management

- Listing returns active consumers registered under the selected project.
- Individual consumer retrieval is scoped to the selected project.
- Updating allows consumer details and endpoint dependencies to be modified.
- Deleting performs a soft deletion by marking the consumer inactive.

## 7. Consumer Impact Analysis API

The Impact Analysis API identifies registered consumers whose endpoint dependencies match breaking or potentially breaking changes detected in a specification comparison.

**Endpoint:**

```text
GET /api/projects/:projectId/comparisons/:comparisonId/impact
```

**Authentication:** Required.

### Successful Response

**Status:** `200 OK`

```json
{
  "success": true,
  "message": "Consumer impact analysis completed",
  "comparison": {
    "id": "comparison_id",
    "oldVersion": "v2",
    "newVersion": "v3",
    "compatibility": "BREAKING"
  },
  "impactReport": {
    "totalConsumers": 3,
    "affectedConsumers": 1,
    "unaffectedConsumers": 2,
    "impacts": [
      {
        "consumer": "consumer_id",
        "consumerName": "Products Dashboard",
        "team": "Dashboard Team",
        "environment": "PRODUCTION",
        "riskLevel": "HIGH",
        "affectedEndpoints": [
          {
            "path": "/products",
            "method": "GET",
            "changes": [
              {
                "type": "ENDPOINT_REMOVED",
                "severity": "BREAKING",
                "path": "/products",
                "method": null,
                "message": "Endpoint /products was removed"
              }
            ]
          }
        ]
      }
    ]
  }
}
```

### Risk Classification

| Risk Level | Condition |
|---|---|
| HIGH | At least one matching breaking change |
| MEDIUM | Matching potentially breaking changes exist, but no breaking changes |

Consumers without matching breaking or potentially breaking changes are considered unaffected.

### Impact Analysis Rules

1. Only active consumers registered under the selected project are considered.
2. Only `BREAKING` and `POTENTIALLY_BREAKING` changes contribute to impact analysis.
3. An endpoint removal affects consumers registered against that endpoint, regardless of HTTP method.
4. A method removal affects consumers registered against the same endpoint and HTTP method.
5. A consumer can have multiple affected endpoints.
6. Non-breaking changes do not contribute to consumer impact.

## 8. Migration Suggestions API

The Migration Suggestions API generates recommendations for supported breaking changes detected by the comparison engine.

**Endpoint:**

```text
GET /api/projects/:projectId/comparisons/:comparisonId/migration-suggestions
```

**Authentication:** Required.

### Response Information

The response includes:

| Field | Description |
|---|---|
| `totalSuggestions` | Number of generated migration suggestions |
| `totalUnsupportedChanges` | Number of changes without a supported migration rule |
| `suggestions` | Generated recommendations |
| `unsupportedChanges` | Changes for which no migration suggestion is available |

Only changes supported by the migration rules are used to generate suggestions. Non-breaking changes are excluded.

## 9. Important Scope Limitations

- Consumer dependencies are registered manually.
- ContractGuard does not automatically discover application dependencies.
- Impact analysis uses registered endpoint information and exact path matching.
- Impact analysis indicates potential compatibility risks; it does not establish actual runtime failures.
- Migration suggestions are rule-based and cover supported change types.
- Advanced OpenAPI constructs may require additional comparison-engine support.

## 10. Authentication and Access Control

- Authentication uses JWT tokens.
- Passwords are handled using password hashing.
- Protected routes require a valid JWT.
- Project-scoped operations verify access to the selected project.
- Consumer and specification operations are scoped to their associated project.