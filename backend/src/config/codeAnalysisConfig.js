import { SOURCE_INGESTION_LIMITS } from "./sourceIngestionConfig.js";

export const CODE_ANALYSIS_LIMITS = Object.freeze({
    // Maximum byte size for a single file loaded/parsed by the AST analyzer (1 MiB, capped <= MAX_EXTRACTED_FILE_BYTES)
    MAX_PARSE_FILE_BYTES: Math.min(
        1 * 1024 * 1024,
        SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_FILE_BYTES
    ),

    // Maximum number of files analyzed per analysis run (capped <= MAX_ARCHIVE_ENTRY_COUNT)
    MAX_FILES_PER_ANALYSIS: Math.min(
        2000,
        SOURCE_INGESTION_LIMITS.MAX_ARCHIVE_ENTRY_COUNT
    ),

    // Maximum cumulative source bytes parsed per analysis run (25 MiB, capped <= MAX_EXTRACTED_TOTAL_BYTES)
    MAX_TOTAL_PARSE_BYTES: Math.min(
        25 * 1024 * 1024,
        SOURCE_INGESTION_LIMITS.MAX_EXTRACTED_TOTAL_BYTES
    ),

    // Maximum line length before treating a file as likely minified/generated
    MAX_LINE_LENGTH: 2000,

    // Maximum AST recursion depth during bounded traversal
    MAX_AST_DEPTH: 128,

    // Maximum visited AST nodes per file during bounded traversal
    MAX_AST_NODES_PER_FILE: 50000,

    // Maximum syntax diagnostics retained per parsed file
    MAX_DIAGNOSTICS_PER_FILE: 50,

    // Bytes inspected at the start of a file for binary NUL-byte detection
    BINARY_SNIFF_BYTES: 8192,

    // Maximum API call findings emitted per file
    MAX_API_CALLS_PER_FILE: 1000,

    // Maximum length of captured URL / callee AST expression text
    MAX_URL_EXPRESSION_LENGTH: 500,

    // Maximum interpolation expressions captured per template/concat URL
    MAX_INTERPOLATIONS_PER_URL: 20,

    // Maximum immutable same-file const string bindings retained per file
    MAX_CONST_BINDINGS_PER_FILE: 1000,

    // Maximum property reference findings emitted per file
    MAX_PROPERTY_REFS_PER_FILE: 2000,

    // Maximum property path depth tracked across nested accesses/aliases
    MAX_PROPERTY_PATH_DEPTH: 16,

    // Maximum tracked response-provenance bindings retained per file
    MAX_RESPONSE_BINDINGS_PER_FILE: 1000,

    // Maximum length of captured expression text snippets in property findings
    MAX_EXPRESSION_TEXT_LENGTH: 300,

    // Maximum correlation findings emitted per analysis run
    MAX_CORRELATIONS_PER_RUN: 5000,

    // Maximum recursion depth when normalizing/resolving OpenAPI schemas
    MAX_OPENAPI_SCHEMA_DEPTH: 16,

    // Maximum local JSON Pointer $ref expansions per resolution call
    MAX_OPENAPI_REF_EXPANSIONS: 1000,

    // Maximum OpenAPI paths indexed for endpoint matching
    MAX_PATHS_PER_MATCH_INDEX: 2000
});
