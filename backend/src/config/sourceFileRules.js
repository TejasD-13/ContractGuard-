export const IGNORED_DIRECTORIES = Object.freeze([
    "node_modules",
    ".git",
    "dist",
    "build",
    "coverage",
    ".next",
    "out"
]);

export const IGNORED_DIRECTORY_SET = new Set(IGNORED_DIRECTORIES);

export const EXTENSION_LANGUAGE_MAP = Object.freeze({
    ".js": "js",
    ".jsx": "jsx",
    ".ts": "ts",
    ".tsx": "tsx",
    ".mjs": "mjs",
    ".cjs": "cjs"
});

export const SUPPORTED_SOURCE_EXTENSIONS = Object.freeze(
    Object.keys(EXTENSION_LANGUAGE_MAP)
);

export const DECLARATION_FILE_SUFFIXES = Object.freeze([
    ".d.ts",
    ".d.mts",
    ".d.cts"
]);
