# ContractGuard – Database Design

## 1. Database Overview

ContractGuard uses MongoDB as its primary database and Mongoose as its Object Data Modeling (ODM) library.

The database stores user accounts, API projects, uploaded specifications, comparison results, and registered API consumers.

## 2. Main Collections

The initial database design contains five main collections.

### 2.1 Users

Stores registered user information.

| Field | Type | Description |
|---|---|---|
| _id | ObjectId | Unique user identifier |
| name | String | User's full name |
| email | String | Unique email address |
| password | String | Hashed password |
| createdAt | Date | Account creation date |
| updatedAt | Date | Last update date |

**Relationships:** A user can own multiple projects.

### 2.2 Projects

Stores API projects created by users.

| Field | Type | Description |
|---|---|---|
| _id | ObjectId | Unique project identifier |
| name | String | Project name |
| description | String | Project description |
| owner | ObjectId | Reference to Users |
| createdAt | Date | Project creation date |
| updatedAt | Date | Last update date |

**Relationships:** A project belongs to one user and can contain multiple API specifications and consumers.

### 2.3 Specifications

Stores information about uploaded API specification versions.

| Field | Type | Description |
|---|---|---|
| _id | ObjectId | Unique specification identifier |
| project | ObjectId | Reference to Projects |
| version | String | API version label |
| fileName | String | Original uploaded filename |
| format | String | JSON or YAML |
| specification | Mixed/Object | Parsed OpenAPI document |
| uploadedBy | ObjectId | Reference to Users |
| createdAt | Date | Upload date |

**Relationships:** Each specification belongs to one project. A project can contain multiple specification versions.

### 2.4 Comparisons

Stores the results of comparing two API specification versions.

| Field | Type | Description |
|---|---|---|
| _id | ObjectId | Unique comparison identifier |
| project | ObjectId | Reference to Projects |
| oldSpecification | ObjectId | Earlier specification |
| newSpecification | ObjectId | Newer specification |
| changes | Array | Detected API changes |
| summary | Object | Change counts and summary |
| createdBy | ObjectId | Reference to Users |
| createdAt | Date | Comparison date |

Each change may contain:

- Change type
- API endpoint
- HTTP method
- Affected property
- Previous value
- New value
- Compatibility classification
- Explanation
- Suggested migration action

### 2.5 Consumers

Stores information about applications and services that consume an API.

| Field | Type | Description |
|---|---|---|
| _id | ObjectId | Unique consumer identifier |
| project | ObjectId | Reference to Projects |
| name | String | Consumer application name |
| description | String | Consumer description |
| endpoints | Array | Endpoints used by the consumer |
| createdAt | Date | Registration date |
| updatedAt | Date | Last update date |

Consumer information will be manually registered by users. Impact analysis will use these registered dependencies to identify potentially affected consumers.

## 3. Entity Relationships

```text
USER
 |
 | 1 : Many
 v
PROJECT
 |
 +-------------------+
 |                   |
 | 1 : Many          | 1 : Many
 v                   v
SPECIFICATIONS     CONSUMERS
 |
 | Two specifications
 | selected for comparison
 v
COMPARISONS
```

## 4. Data Integrity and Security

The application will enforce the following rules:

1. Email addresses must be unique.
2. Passwords must be stored as secure hashes.
3. Every project must have an owner.
4. Users can only access their own projects.
5. Specifications must belong to an existing project.
6. Comparisons must reference two valid specifications from the same project.
7. Consumer records must belong to an existing project.
8. Deleting a project must be handled carefully to avoid orphaned related records.

## 5. Indexing Strategy

The following indexes are planned:

| Collection | Index | Purpose |
|---|---|---|
| Users | email (unique) | Fast login lookup and uniqueness |
| Projects | owner | Retrieve projects belonging to a user |
| Specifications | project | Retrieve project versions |
| Comparisons | project, createdAt | Retrieve comparison history |
| Consumers | project | Retrieve project consumers |

## 6. Implementation Notes

- MongoDB ObjectIds will be used for document references.
- Mongoose schemas will define validation and relationships.
- Timestamps will be enabled where appropriate.
- Sensitive user information will not be included in API responses.
- The exact schema implementation may evolve as application requirements are implemented.