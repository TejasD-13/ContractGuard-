# Code0 Usage Log

This document records actual activities performed using the CodeZero VS Code extension during ContractGuard development. Each activity distinguishes tool recommendations from independent review, implementation, and verification.

## Activity 1: OpenAPI Module Architecture

**Tool:** CodeZero VS Code Extension

**Task:** Review the architecture for OpenAPI Specification Management.

**Prompt:** Requested recommendations for MongoDB schema, backend structure, API endpoints, upload workflow, validation, security, and edge cases.

**Outcome:**

CodeZero recommended:
- A separate Specification model.
- Nested project-specific specification routes.
- Multer memory storage.
- Swagger Parser for validation.
- A separate specification service.
- Compound unique indexing for project/version.

**Independent Review:**

Reviewed the recommendations and identified additional requirements for safe reference handling, external reference restrictions, soft deletion, and file-content validation.

**Implementation and Verification:**

The specification-management module was subsequently implemented with:
- JSON and YAML specification uploads.
- Multer file handling and upload-size restrictions.
- OpenAPI parsing and validation.
- Project-specific specification retrieval.
- Specification version management.
- Soft deletion using an `isActive` flag.
- Active-version uniqueness using a partial unique index.

The upload workflow was manually tested, including resolving a file-field mismatch and a version uniqueness issue involving soft-deleted specifications.

**Status:** Core specification-management functionality implemented and manually verified.

---

## Additional Activities

Further CodeZero activities will be recorded here only after they are actually performed. Each entry should include the real prompt, relevant output, independent review, implementation changes, and verification results.