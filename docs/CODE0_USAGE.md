# Code0 Usage Log

## Activity 1: OpenAPI Module Architecture

**Tool:** CodeZero VS Code Extension

**Task:** Review the architecture for OpenAPI Specification Management.

**Prompt:** Requested recommendations for MongoDB schema, backend structure,
API endpoints, upload workflow, validation, security and edge cases.

**Outcome:**
CodeZero recommended:
- A separate Specification model.
- Nested project-specific specification routes.
- Multer memory storage.
- Swagger Parser for validation.
- A separate specification service.
- Compound unique indexing for project/version.

**Independent review:**
Reviewed the recommendations and identified additional requirements
for safe reference handling, external reference restrictions,
soft deletion and file-content validation.

**Implementation:** To be completed and tested.

