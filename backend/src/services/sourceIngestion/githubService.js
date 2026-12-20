import fs from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { SOURCE_INGESTION_LIMITS } from "../../config/sourceIngestionConfig.js";

const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com";
const MAX_REDIRECTS = 3;
const GITHUB_API_VERSION = "2022-11-28";
const USER_AGENT = "ContractGuard-SourceIngestion/1.0";

const ALLOWED_GITHUB_HOSTS = new Set([
    "api.github.com",
    "codeload.github.com",
    "github.com"
]);

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

export class GitHubIntegrationError extends Error {
    constructor(code, message, statusCode = 400, options = {}) {
        super(message);
        this.name = "GitHubIntegrationError";
        this.code = code;
        this.statusCode = statusCode;
        if (options.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}

export const getGitHubApiBaseUrl = () => {
    const configured = process.env.GITHUB_API_BASE_URL;
    if (typeof configured === "string" && configured.trim().length > 0) {
        return configured.trim().replace(/\/+$/, "");
    }
    return DEFAULT_GITHUB_API_BASE_URL;
};

export const validateGitHubOwner = (owner) => {
    if (typeof owner !== "string" || !OWNER_PATTERN.test(owner.trim())) {
        throw new GitHubIntegrationError(
            "INVALID_GITHUB_OWNER",
            "Invalid GitHub repository owner name",
            400
        );
    }
    return owner.trim();
};

export const validateGitHubRepo = (repo) => {
    const trimmed = typeof repo === "string" ? repo.trim() : "";
    if (
        !trimmed ||
        !REPO_PATTERN.test(trimmed) ||
        trimmed === "." ||
        trimmed === ".." ||
        trimmed.includes("..")
    ) {
        throw new GitHubIntegrationError(
            "INVALID_GITHUB_REPO",
            "Invalid GitHub repository name",
            400
        );
    }
    return trimmed;
};

export const validateGitHubBranch = (branch) => {
    const trimmed = typeof branch === "string" ? branch.trim() : "";
    if (
        !trimmed ||
        trimmed.length > 255 ||
        CONTROL_CHAR_PATTERN.test(trimmed) ||
        trimmed.includes("..") ||
        trimmed.includes("\\") ||
        trimmed.startsWith("/") ||
        trimmed.endsWith("/")
    ) {
        throw new GitHubIntegrationError(
            "INVALID_GITHUB_BRANCH",
            "Invalid GitHub branch name",
            400
        );
    }
    return trimmed;
};

const buildHeaders = (token) => {
    const headers = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": USER_AGENT
    };
    if (typeof token === "string" && token.length > 0) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
};

const parseAllowedHosts = (apiBaseUrl) => {
    const hosts = new Set(ALLOWED_GITHUB_HOSTS);
    try {
        const parsed = new URL(apiBaseUrl);
        if (parsed.hostname) {
            hosts.add(parsed.hostname.toLowerCase());
        }
    } catch {
        // Invalid URL will be rejected on request
    }
    return hosts;
};

const isAllowedUrl = (urlString, allowedHosts, allowHttpForCustomBase) => {
    let parsed;
    try {
        parsed = new URL(urlString);
    } catch {
        return false;
    }

    const host = parsed.hostname.toLowerCase();
    if (!allowedHosts.has(host)) {
        return false;
    }

    if (parsed.protocol === "https:") {
        return true;
    }

    return (
        allowHttpForCustomBase &&
        parsed.protocol === "http:" &&
        (host === "127.0.0.1" || host === "localhost" || host === "::1")
    );
};

const mapGitHubHttpError = (status, contextMessage) => {
    if (status === 401) {
        return new GitHubIntegrationError(
            "GITHUB_AUTH_FAILED",
            "GitHub credentials are invalid, expired, or revoked",
            401
        );
    }
    if (status === 403) {
        return new GitHubIntegrationError(
            "GITHUB_FORBIDDEN",
            "GitHub denied access (insufficient permissions or rate limit exceeded)",
            403
        );
    }
    if (status === 404) {
        return new GitHubIntegrationError(
            "GITHUB_NOT_FOUND",
            `${contextMessage} was not found or is not accessible with the current credentials`,
            404
        );
    }
    return new GitHubIntegrationError(
        "GITHUB_API_ERROR",
        `GitHub API request failed with status ${status}`,
        status >= 500 ? 502 : 400
    );
};

const encodeRefPath = (branch) => branch.split("/").map(encodeURIComponent).join("/");

export const verifyGitHubToken = async (token, { fetchImpl = globalThis.fetch, apiBaseUrl } = {}) => {
    if (typeof token !== "string" || token.trim().length === 0) {
        throw new GitHubIntegrationError(
            "GITHUB_TOKEN_REQUIRED",
            "A GitHub read-only access token is required",
            400
        );
    }

    const baseUrl = (apiBaseUrl || getGitHubApiBaseUrl()).replace(/\/+$/, "");
    let response;
    try {
        response = await fetchImpl(`${baseUrl}/user`, {
            method: "GET",
            headers: buildHeaders(token.trim())
        });
    } catch {
        throw new GitHubIntegrationError(
            "GITHUB_NETWORK_ERROR",
            "Unable to reach GitHub API to verify credentials",
            502
        );
    }

    if (!response.ok) {
        throw mapGitHubHttpError(response.status, "GitHub user");
    }

    const data = await response.json();
    const rawScopes = response.headers?.get?.("x-oauth-scopes") || "";
    const scopes = rawScopes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

    return {
        githubLogin: typeof data?.login === "string" ? data.login : "",
        accountId: data?.id !== undefined ? String(data.id) : "",
        scopes
    };
};

export const listGitHubRepositories = async ({
    token,
    page = 1,
    perPage = 30,
    fetchImpl = globalThis.fetch,
    apiBaseUrl
} = {}) => {
    if (typeof token !== "string" || token.trim().length === 0) {
        throw new GitHubIntegrationError(
            "GITHUB_NOT_CONNECTED",
            "Connect a GitHub account to list accessible repositories",
            400
        );
    }

    const safePage = Math.max(1, Math.min(100, Number.parseInt(page, 10) || 1));
    const safePerPage = Math.max(1, Math.min(100, Number.parseInt(perPage, 10) || 30));
    const baseUrl = (apiBaseUrl || getGitHubApiBaseUrl()).replace(/\/+$/, "");

    let response;
    try {
        response = await fetchImpl(
            `${baseUrl}/user/repos?sort=updated&per_page=${safePerPage}&page=${safePage}`,
            {
                method: "GET",
                headers: buildHeaders(token.trim())
            }
        );
    } catch {
        throw new GitHubIntegrationError(
            "GITHUB_NETWORK_ERROR",
            "Unable to reach GitHub API to list repositories",
            502
        );
    }

    if (!response.ok) {
        throw mapGitHubHttpError(response.status, "GitHub repositories");
    }

    const items = await response.json();
    if (!Array.isArray(items)) {
        return [];
    }

    return items.map((repo) => ({
        id: repo.id,
        owner: repo.owner?.login || "",
        name: repo.name || "",
        fullName: repo.full_name || `${repo.owner?.login || ""}/${repo.name || ""}`,
        defaultBranch: repo.default_branch || "main",
        private: Boolean(repo.private),
        description: typeof repo.description === "string" ? repo.description : "",
        htmlUrl: typeof repo.html_url === "string" ? repo.html_url : "",
        updatedAt: repo.updated_at || null
    }));
};

export const listGitHubBranches = async ({
    owner,
    repo,
    token,
    page = 1,
    perPage = 50,
    fetchImpl = globalThis.fetch,
    apiBaseUrl
} = {}) => {
    const safeOwner = validateGitHubOwner(owner);
    const safeRepo = validateGitHubRepo(repo);
    const safePage = Math.max(1, Math.min(100, Number.parseInt(page, 10) || 1));
    const safePerPage = Math.max(1, Math.min(100, Number.parseInt(perPage, 10) || 50));
    const baseUrl = (apiBaseUrl || getGitHubApiBaseUrl()).replace(/\/+$/, "");

    let response;
    try {
        response = await fetchImpl(
            `${baseUrl}/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/branches?per_page=${safePerPage}&page=${safePage}`,
            {
                method: "GET",
                headers: buildHeaders(token)
            }
        );
    } catch {
        throw new GitHubIntegrationError(
            "GITHUB_NETWORK_ERROR",
            "Unable to reach GitHub API to list repository branches",
            502
        );
    }

    if (!response.ok) {
        throw mapGitHubHttpError(response.status, `Repository ${safeOwner}/${safeRepo}`);
    }

    const items = await response.json();
    if (!Array.isArray(items)) {
        return [];
    }

    return items.map((branch) => ({
        name: branch.name,
        commitSha: branch.commit?.sha || "",
        protected: Boolean(branch.protected)
    }));
};

export const getBranchMetadata = async ({
    owner,
    repo,
    branch,
    token,
    fetchImpl = globalThis.fetch,
    apiBaseUrl
} = {}) => {
    const safeOwner = validateGitHubOwner(owner);
    const safeRepo = validateGitHubRepo(repo);
    const safeBranch = validateGitHubBranch(branch);
    const baseUrl = (apiBaseUrl || getGitHubApiBaseUrl()).replace(/\/+$/, "");

    let response;
    try {
        response = await fetchImpl(
            `${baseUrl}/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/branches/${encodeRefPath(safeBranch)}`,
            {
                method: "GET",
                headers: buildHeaders(token)
            }
        );
    } catch {
        throw new GitHubIntegrationError(
            "GITHUB_NETWORK_ERROR",
            "Unable to reach GitHub API to fetch branch metadata",
            502
        );
    }

    if (!response.ok) {
        throw mapGitHubHttpError(response.status, `Branch ${safeBranch}`);
    }

    const data = await response.json();
    return {
        name: data?.name || safeBranch,
        commitSha: typeof data?.commit?.sha === "string" ? data.commit.sha : ""
    };
};

export const downloadRepositoryArchive = async ({
    owner,
    repo,
    branch,
    token,
    destinationPath,
    maxBytes = SOURCE_INGESTION_LIMITS.MAX_COMPRESSED_ZIP_BYTES,
    fetchImpl = globalThis.fetch,
    apiBaseUrl
} = {}) => {
    const safeOwner = validateGitHubOwner(owner);
    const safeRepo = validateGitHubRepo(repo);
    const safeBranch = validateGitHubBranch(branch);
    const baseUrl = (apiBaseUrl || getGitHubApiBaseUrl()).replace(/\/+$/, "");
    const allowedHosts = parseAllowedHosts(baseUrl);
    const allowHttpForCustomBase = baseUrl.startsWith("http://");

    const archiveUrl = `${baseUrl}/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/zipball/${encodeRefPath(safeBranch)}`;
    let currentUrl = archiveUrl;
    let response;
    let sendAuth = Boolean(token);

    for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt += 1) {
        if (!isAllowedUrl(currentUrl, allowedHosts, allowHttpForCustomBase)) {
            throw new GitHubIntegrationError(
                "GITHUB_DISALLOWED_HOST",
                "GitHub archive download URL points to a disallowed host or insecure protocol",
                502
            );
        }

        try {
            response = await fetchImpl(currentUrl, {
                method: "GET",
                headers: buildHeaders(sendAuth ? token : undefined),
                redirect: "manual"
            });
        } catch {
            throw new GitHubIntegrationError(
                "GITHUB_NETWORK_ERROR",
                "Failed to download repository archive from GitHub",
                502
            );
        }

        if (response.status >= 300 && response.status < 400) {
            const location = response.headers?.get?.("location");
            if (!location) {
                throw new GitHubIntegrationError(
                    "GITHUB_INVALID_REDIRECT",
                    "GitHub returned a redirect without a location header",
                    502
                );
            }
            const nextUrl = new URL(location, currentUrl).toString();
            const nextHost = new URL(nextUrl).hostname.toLowerCase();
            // Do not forward Authorization header to codeload or different host unless api.github.com
            if (nextHost !== "api.github.com") {
                sendAuth = false;
            }
            currentUrl = nextUrl;
            continue;
        }

        break;
    }

    if (!response) {
        throw new GitHubIntegrationError(
            "GITHUB_DOWNLOAD_FAILED",
            "GitHub archive download did not return a response",
            502
        );
    }

    if (response.status >= 300 && response.status < 400) {
        throw new GitHubIntegrationError(
            "GITHUB_TOO_MANY_REDIRECTS",
            "GitHub archive download exceeded maximum allowed redirects",
            502
        );
    }

    if (!response.ok) {
        throw mapGitHubHttpError(response.status, `Repository archive ${safeOwner}/${safeRepo}@${safeBranch}`);
    }

    const declaredLength = Number.parseInt(response.headers?.get?.("content-length") || "", 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        if (response.body?.cancel) {
            await response.body.cancel().catch(() => {});
        }
        throw new GitHubIntegrationError(
            "COMPRESSED_SIZE_LIMIT_EXCEEDED",
            "GitHub repository archive exceeds maximum allowed compressed size",
            413
        );
    }

    if (!response.body) {
        throw new GitHubIntegrationError(
            "GITHUB_EMPTY_BODY",
            "GitHub archive response contained no body stream",
            502
        );
    }

    let bytesDownloaded = 0;
    const sizeGuard = new Transform({
        transform(chunk, encoding, callback) {
            bytesDownloaded += chunk.length;
            if (bytesDownloaded > maxBytes) {
                callback(
                    new GitHubIntegrationError(
                        "COMPRESSED_SIZE_LIMIT_EXCEEDED",
                        "GitHub repository archive exceeds maximum allowed compressed size",
                        413
                    )
                );
                return;
            }
            callback(null, chunk);
        }
    });

    const nodeReadable =
        typeof response.body.pipe === "function"
            ? response.body
            : Readable.fromWeb(response.body);
    const writeStream = fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 });

    try {
        await pipeline(nodeReadable, sizeGuard, writeStream);
    } catch (error) {
        try {
            await fs.promises.unlink(destinationPath);
        } catch {
            // ignore missing partial file
        }
        if (error instanceof GitHubIntegrationError) {
            throw error;
        }
        throw new GitHubIntegrationError(
            "GITHUB_DOWNLOAD_FAILED",
            "Failed while streaming GitHub repository archive",
            502,
            { cause: error }
        );
    }

    return {
        bytesDownloaded,
        archiveUrl
    };
};
