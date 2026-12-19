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


## Consumer Registry API

The Consumer Registry module allows project owners to register applications or services that depend on specific API endpoints.

Consumers are associated with a project and maintain a list of consumed API endpoints.

**Base URL:**

```text
/api/projects/:projectId/consumers
```

All endpoints require JWT authentication and project ownership verification.

### 1. Register Consumer

**Endpoint:** `POST /api/projects/:projectId/consumers`

Registers a new API consumer.

**Request Body:**

```json
{
  "name": "Products Dashboard",
  "description": "Dashboard consuming product APIs",
  "team": "Dashboard Team",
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

**Supported environments:**
- DEVELOPMENT
- STAGING
- PRODUCTION

**Response:** `201 Created`

### 2. Get All Consumers

**Endpoint:** `GET /api/projects/:projectId/consumers`

Returns the consumers registered under a project.

Supports retrieving active consumer records.

### 3. Get Consumer by ID

**Endpoint:** `GET /api/projects/:projectId/consumers/:consumerId`

Returns the details of a specific consumer belonging to the project.

### 4. Update Consumer

**Endpoint:** `PUT /api/projects/:projectId/consumers/:consumerId`

Updates consumer information, including its registered endpoint dependencies.

### 5. Delete Consumer

**Endpoint:** `DELETE /api/projects/:projectId/consumers/:consumerId`

Performs a soft deletion by marking the consumer as inactive.

---

## Comparison Impact Analysis API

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
| HIGH | At least one matching BREAKING change |
| MEDIUM | Matching changes exist, but none are BREAKING |

Consumers with no matching breaking or potentially breaking changes are considered unaffected.

### Impact Analysis Rules

1. Only active consumers registered under the selected project are considered.
2. Only BREAKING and POTENTIALLY_BREAKING changes are considered.
3. An endpoint removal affects consumers registered against that endpoint, regardless of HTTP method.
4. A method removal affects consumers registered against the same endpoint and HTTP method.
5. A consumer can have multiple affected endpoints.
6. Non-breaking changes do not contribute to consumer impact.

**Important:** Impact analysis uses manually registered endpoint dependencies and exact path matching. It does not automatically discover application dependencies or establish actual runtime failures.