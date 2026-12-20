# Source Ingestion Foundation (Phase 2 — Batches 2.2, 2.3 & 2.4)

This document covers the foundational source-ingestion infrastructure, hardened ZIP validation/extraction, and Express/MongoDB GridFS integration. **GitHub integration, AST analysis, and isolated analysis workers are not yet implemented.**

## Directory Layout

- `backend/src/config/sourceIngestionConfig.js` — Frozen limits, temp-storage defaults, and ZIP upload constraints.
- `backend/src/utils/source/tempStorage.js` — Isolated temporary directory creation and safe cleanup utility.
- `backend/src/middleware/sourceUploadMiddleware.js` — Standalone disk-backed Multer middleware for `.zip` uploads (separate from `uploadMiddleware.js`, not yet mounted on any route).
- `backend/src/services/sourceIngestion/zipValidator.js` — ZIP signature, size, EOCD, and structure validation.
- `backend/src/services/sourceIngestion/zipExtractor.js` — Hardened lazy/streaming `yauzl` extractor with path, metadata, byte-limit, and symlink protections.
- `backend/src/services/sourceIngestion/sourceStorageService.js` — MongoDB GridFS persistence (`sourceArchives` bucket), streaming SHA-256 hashing, and JS/TS extension summary.
- `backend/src/validators/sourceCodeValidator.js` — Zod metadata schema (`label`, `name`, `version`).
- `backend/src/models/SourceArtifact.js` — Mongoose schema, partial unique index, and response serializer.
- `backend/src/controllers/sourceCodeController.js` — Ingestion, list, detail, and soft-delete handlers.
- `backend/src/routes/sourceCodeRoutes.js` — Authenticated `/api/projects/:projectId/source-code` router (returns `413` for `LIMIT_FILE_SIZE` on this route only).
- `backend/src/services/codeAnalysis/` — Reserved for upcoming AST analyzer and correlator (`.gitkeep` only).
- `backend/src/workers/` — Reserved for upcoming isolated analysis worker(s) (`.gitkeep` only).
- `backend/test-specs/source/tempStorage.test.js` — `node:test` suite for config and temporary storage.
- `backend/test-specs/source/sourceUploadMiddleware.test.js` — HTTP-level `node:test` suite for ZIP upload middleware.
- `backend/test-specs/source/zipValidator.test.js` — `node:test` suite for ZIP validation.
- `backend/test-specs/source/zipExtractor.test.js` — `node:test` suite for safe ZIP extraction and security controls.
- `backend/test-specs/source/sourceCodeIngestion.test.js` — End-to-end Express + MongoDB GridFS integration tests using an isolated temporary database (including delete-failure recovery, concurrent deletion, and partial chunk rollback).

## Configuration Limits (`SOURCE_INGESTION_LIMITS`)

| Constant | Value | Purpose |
| --- | --- | --- |
| `MAX_COMPRESSED_ZIP_BYTES` | `26214400` (25 MiB) | Max uploaded compressed ZIP size |
| `MAX_EXTRACTED_TOTAL_BYTES` | `104857600` (100 MiB) | Max cumulative extracted archive size |
| `MAX_EXTRACTED_FILE_BYTES` | `2097152` (2 MiB) | Max extracted size of any single file |
| `MAX_ARCHIVE_ENTRY_COUNT` | `5000` | Max archive entry count |
| `MAX_DIRECTORY_DEPTH` | `16` | Max directory nesting depth inside archive (`segments.length - 1` for files, `segments.length` for directories) |
| `MAX_COMPRESSION_RATIO` | `50` | Max uncompressed-to-compressed ratio per entry |

All modules read limits directly from `SOURCE_INGESTION_LIMITS` and permissions from `SOURCE_TEMP_STORAGE` (`DIR_MODE: 0o700`, `FILE_MODE: 0o600`).

## Temporary Storage Guarantees (`tempStorage.js`)

- Default root: `path.join(os.tmpdir(), "contractguard-source-ingestion")`, overrideable via `SOURCE_TEMP_ROOT` env var or `options.root`.
- Rejects any root that is a filesystem root, symlink, non-directory, or located inside the repository or backend directory.
- Creates directories with `mode: 0o700` (and calls `chmod(0o700)` on non-Windows platforms).
- Names directories using a validated prefix plus 24 cryptographically random bytes (48 hex chars) with `recursive: false`.
- `cleanupTempDirectory` verifies both lexical containment and post-`lstat` canonical `realpath` containment strictly inside the root, rejects symlinks and non-directories, refuses to delete the root itself, and handles missing directories inside the root gracefully.
- `createTempDirectory` rolls back a newly created directory if post-`mkdir` steps (`chmod`/`realpath`) fail, but refuses to recursively delete it unless its identity and ownership were verified via `lstat` (`dev`/`ino`, non-symlink directory, and POSIX `uid`). If `createdStats` is unavailable, rollback throws `TempStorageError("IDENTITY_UNVERIFIED")` and attaches it as `error.cleanupError` without masking the original creation error.
- `withTempDirectory` throws `TempStorageError("CLEANUP_FAILED")` (with `cause`, `cleanupError`, and `tempDir`) if the callback succeeds but cleanup fails. If both fail, the original callback error is rethrown with `cleanupError` attached and logged.

## Upload Separation (`sourceUploadMiddleware.js`)

`sourceUploadMiddleware.js` uses `multer.diskStorage` (writing to an isolated per-request temp directory with a random `.zip` filename) and cleans up the temp directory automatically when Multer reports an error. If a request settles while `createTempDirectory()` is still in flight, the late-created directory is cleaned up immediately; if that cleanup fails, the failure is logged and attached to `UPLOAD_ABORTED` and propagated onto the primary upload error as `cleanupError` without unhandled promise rejections. `req.sourceUploadDir` is cleared only after cleanup succeeds. It is intentionally separate from `uploadMiddleware.js`, which continues to handle OpenAPI JSON/YAML uploads in memory.

## ZIP Validation Strategy (`zipValidator.js`)

Filename extension and MIME type are never trusted as proof of ZIP validity.

- Rejects symbolic links and non-regular files via `lstat`.
- Enforces `compressedSizeBytes <= MAX_COMPRESSED_ZIP_BYTES` and minimum 22-byte EOCD size.
- Reads the first 4 bytes to verify magic signature:
  - Accepts `0x04034b50` (`PK\x03\x04` local file header) and `0x06054b50` (`PK\x05\x06` valid empty ZIP EOCD).
  - Rejects `0x08074b50` (`PK\x07\x08` spanned/split archives) and any non-ZIP signature.
- Locates and validates the End of Central Directory (EOCD) record from the file tail:
  - Ensures comment length ends exactly at EOF (rejects truncated archives and trailing garbage).
  - Rejects multi-disk archives, ZIP64 sentinel archives, inconsistent entry counts, empty archives with non-zero central directory metadata, central directory bounds past EOCD, and archives exceeding `MAX_ARCHIVE_ENTRY_COUNT`.

## Hardened ZIP Extraction Architecture (`zipExtractor.js`)

- Extracts directly into the caller-supplied existing `destinationDir` (e.g., `req.sourceUploadDir`); does not create a second independent temporary directory.
- Opens archives with `yauzl.openPromise` using `lazyEntries: true`, `autoClose: false`, `decodeStrings: true`, `validateEntrySizes: true`, and `strictFileNames: true`.
- Closes `zipfile` reliably in `finally`.
- **Path validation (`validateAndNormalizeEntryPath`)**: rejects empty strings, NUL bytes, control characters, backslashes (`\`), leading `/`, Windows drive letters (`C:/`), UNC paths, empty segments (`//`), `.` and `..` traversal, colons (`:`), trailing spaces/dots, Windows reserved device names (`CON`, `NUL`, etc.), and entries exceeding `MAX_DIRECTORY_DEPTH`.
- **Collision protection**: rejects exact duplicate paths, case-colliding paths (e.g., `App.js` vs `app.js`), and file/directory prefix collisions.
- **Metadata & entry-type checks**: rejects encrypted entries (`generalPurposeBitFlag` `0x01` and strong encryption `0x40`), unsupported compression methods (only STORED `0` and DEFLATED `8` allowed), POSIX symlinks (`0o120000`), FIFOs/devices/sockets/other special file types, directory/file type mismatches, non-zero directory sizes, invalid/negative/mismatched sizes, and pre-declared compression ratios above `MAX_COMPRESSION_RATIO`.
- **Streaming enforcement**: pipes each file through a byte-counting `Transform` stream into `fs.createWriteStream(targetFilePath, { flags: "wx", mode: SOURCE_TEMP_STORAGE.FILE_MODE })`. Enforces actual extracted bytes per file, cumulative total bytes, zero-compressed-size anomalies, and live compression ratio during streaming. Exclusive `wx` creation prevents overwriting existing files.
- **Directory creation**: creates directories segment-by-segment with `mkdir({ recursive: false, mode: DIR_MODE })` and verifies existing segments via `lstat` (no symlink traversal).
- **Post-stream verification**: confirms actual extracted byte count equals declared `entry.uncompressedSize` and applies `chmod(FILE_MODE)` on non-Windows.
- **Error & cleanup behavior**: all-or-nothing from the caller's perspective. On any failure (when `cleanupOnFailure !== false`), invokes `cleanupTempDirectory(canonicalDest, { root: tempRoot })`. If cleanup also fails, logs it and attaches `primaryError.cleanupError` without masking the original extraction error.
- **Return value**: returns only `{ extractedFileCount, extractedDirectoryCount, totalExtractedBytes, extractedFiles }` using normalized relative POSIX paths (no absolute temporary filesystem paths).

## Test Coverage

- `tempStorage.test.js`: 17 tests (config limits, temp root workspace exclusion, unique naming, prefix validation, valid/missing/outside/symlink cleanup, `createTempDirectory` rollback and `IDENTITY_UNVERIFIED`, `withTempDirectory` error reporting).
- `sourceUploadMiddleware.test.js`: 7 tests (valid upload + cleanup, bad ext/MIME, `LIMIT_FILE_SIZE`, `LIMIT_UNEXPECTED_FILE`/`LIMIT_FILE_COUNT`, storage failure, outside-root cleanup refusal, late directory creation cleanup error propagation).
- `zipValidator.test.js`: 8 tests (valid ZIP, empty ZIP with/without comment, invalid/disguised signature, spanned signature, compressed-size limit, truncated/trailing-garbage/zero-byte archives, EOCD entry-count limit, symlink archive path).
- `zipExtractor.test.js`: 15 tests (path validation suite, nested/multi/empty/binary extraction, empty archive, traversal/backslash/absolute/drive/UNC/NUL entries, duplicate and case-colliding paths, symlinks/FIFOs/sockets, encrypted and unsupported compression methods, entry count and directory depth limits, compression ratio bomb guard, individual 2 MiB file limit, cumulative 100 MiB total limit, misleading/mismatched metadata, non-overwrite of existing file, corrupted stream cleanup).

## Known Limitations

- Project deletion in `projectController.js` does not yet cascade-delete `SourceArtifact` documents or their associated GridFS blobs (intentional deferral to avoid altering existing project CRUD in Batch 2.4).
- If the Node process crashes abruptly while a `SourceArtifact` is in the transitional `DELETING` state, a future stale-lock reaper/recovery job would be needed to reset or resume deletion.
- Windows ignores POSIX permission bits (`0o700`/`0o600`) and `process.getuid()`; ACL hardening is not applied on Windows.
- File symlink creation in `zipValidator.test.js` requires elevated privileges on Windows (`EPERM`, skipped on unprivileged Windows hosts); POSIX `chmod` rollback test in `tempStorage.test.js` is skipped on `win32`.
- ZIP64 archives and multi-disk/spanned archives are intentionally rejected.
- `application/octet-stream` is still allowed by `sourceUploadMiddleware.js` during HTTP upload reception; `zipValidator.js` performs the authoritative magic-byte and EOCD check.
- If `lstat` fails immediately after `mkdir`, the unverified directory is intentionally left on disk (with `IDENTITY_UNVERIFIED` attached as `error.cleanupError`) rather than risking recursive deletion of an unverified path.
- No orphaned-directory reaper runs automatically on server startup/interval yet.
- No code from uploaded archives is executed, and no AST analysis or GitHub integration exists yet.

## Verification

```powershell
Set-Location D:\Frigga_Cloud_assessment\backend
node --test test-specs/source/tempStorage.test.js
node --test test-specs/source/sourceUploadMiddleware.test.js
node --test test-specs/source/zipValidator.test.js
node --test test-specs/source/zipExtractor.test.js
node --test test-specs/source/sourceCodeIngestion.test.js
npm ls yauzl
```
