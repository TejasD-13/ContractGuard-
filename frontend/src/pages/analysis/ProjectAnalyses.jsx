import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
    Activity,
    ArrowLeft,
    ArrowRight,
    FileArchive,
    FileCode,
    GitBranch,
    LoaderCircle,
    Play,
    RefreshCw,
    StopCircle,
    Upload
} from "lucide-react";

import { getProjectById } from "../../services/projectServices";
import {
    getSpecifications,
    uploadSpecification
} from "../../services/specificationService";
import {
    connectGitHub,
    disconnectGitHub,
    getGitHubBranches,
    getGitHubRepositories,
    getGitHubStatus,
    getSourceArtifacts,
    importGitHubRepository,
    uploadSourceArtifact
} from "../../services/sourceCodeService";
import {
    cancelAnalysis,
    getAnalysisHistory,
    startAnalysis
} from "../../services/analysisService";

const STATUS_OPTIONS = ["ALL", "PENDING", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"];

function ProjectAnalyses() {
    const { projectId } = useParams();
    const navigate = useNavigate();

    const [project, setProject] = useState(null);
    const [specifications, setSpecifications] = useState([]);
    const [artifacts, setArtifacts] = useState([]);

    const [runs, setRuns] = useState([]);
    const [historyTotal, setHistoryTotal] = useState(0);
    const [historyPage, setHistoryPage] = useState(1);
    const [historyTotalPages, setHistoryTotalPages] = useState(1);
    const [statusFilter, setStatusFilter] = useState("ALL");

    const [existingSpecId, setExistingSpecId] = useState("");
    const [proposedSpecId, setProposedSpecId] = useState("");
    const [sourceArtifactId, setSourceArtifactId] = useState("");
    const [includeNonBreaking, setIncludeNonBreaking] = useState(false);

    const [loading, setLoading] = useState(true);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [cancellingId, setCancellingId] = useState("");
    const [error, setError] = useState("");
    const [successMsg, setSuccessMsg] = useState("");

    // Inline proposed spec upload state
    const [specUploadOpen, setSpecUploadOpen] = useState(false);
    const [specVersion, setSpecVersion] = useState("");
    const [specFile, setSpecFile] = useState(null);
    const [specUploading, setSpecUploading] = useState(false);

    // Inline source ZIP upload state
    const [zipUploadOpen, setZipUploadOpen] = useState(false);
    const [zipLabel, setZipLabel] = useState("");
    const [zipVersion, setZipVersion] = useState("");
    const [zipFile, setZipFile] = useState(null);
    const [zipUploading, setZipUploading] = useState(false);

    // Inline GitHub import state
    const [githubOpen, setGithubOpen] = useState(false);
    const [githubStatus, setGithubStatus] = useState({
        encryptionConfigured: false,
        connected: false,
        connection: null
    });
    const [githubToken, setGithubToken] = useState("");
    const [githubConnecting, setGithubConnecting] = useState(false);
    const [githubRepos, setGithubRepos] = useState([]);
    const [githubReposLoading, setGithubReposLoading] = useState(false);
    const [githubSelectedRepo, setGithubSelectedRepo] = useState("");
    const [githubOwner, setGithubOwner] = useState("");
    const [githubRepo, setGithubRepo] = useState("");
    const [githubBranches, setGithubBranches] = useState([]);
    const [githubBranchesLoading, setGithubBranchesLoading] = useState(false);
    const [githubBranch, setGithubBranch] = useState("");
    const [githubLabel, setGithubLabel] = useState("");
    const [githubVersion, setGithubVersion] = useState("");
    const [githubImporting, setGithubImporting] = useState(false);

    const loadResources = async () => {
        try {
            setLoading(true);
            setError("");

            const [projRes, specRes, artRes] = await Promise.all([
                getProjectById(projectId),
                getSpecifications(projectId),
                getSourceArtifacts(projectId)
            ]);

            const specs = specRes.data || [];
            const arts = (artRes.data || []).filter((a) => a.status === "READY");

            setProject(projRes.project);
            setSpecifications(specs);
            setArtifacts(arts);

            if (specs.length >= 1 && !existingSpecId) {
                setExistingSpecId(specs[0]._id);
            }
            if (specs.length >= 2 && !proposedSpecId) {
                setProposedSpecId(specs[1]._id);
            }
            if (arts.length >= 1 && !sourceArtifactId) {
                setSourceArtifactId(arts[0].id);
            }
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load project analysis resources."
            );
        } finally {
            setLoading(false);
        }
    };

    const loadHistory = async (page = historyPage, status = statusFilter) => {
        try {
            setHistoryLoading(true);
            const params = { page, limit: 8 };
            if (status && status !== "ALL") {
                params.status = status;
            }
            const res = await getAnalysisHistory(projectId, params);
            setRuns(res.data || []);
            setHistoryTotal(res.total || 0);
            setHistoryPage(res.page || page);
            setHistoryTotalPages(Math.max(1, res.totalPages || 1));
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load analysis history."
            );
        } finally {
            setHistoryLoading(false);
        }
    };

    useEffect(() => {
        loadResources();
    }, [projectId]);

    useEffect(() => {
        loadHistory(historyPage, statusFilter);
    }, [projectId, historyPage, statusFilter]);

    const handleUploadProposedSpec = async (e) => {
        e.preventDefault();
        if (!specFile || !specVersion.trim()) {
            setError("Please choose an OpenAPI JSON/YAML file and enter a version label.");
            return;
        }

        const formData = new FormData();
        formData.append("file", specFile);
        formData.append("version", specVersion.trim());

        try {
            setSpecUploading(true);
            setError("");
            const res = await uploadSpecification(projectId, formData);
            const uploadedSpec = res.data;
            const refreshed = await getSpecifications(projectId);
            setSpecifications(refreshed.data || []);
            if (uploadedSpec?._id) {
                setProposedSpecId(uploadedSpec._id);
            }
            setSpecUploadOpen(false);
            setSpecVersion("");
            setSpecFile(null);
            setSuccessMsg("Proposed OpenAPI specification uploaded.");
        } catch (err) {
            setError(err.response?.data?.message || "Specification upload failed.");
        } finally {
            setSpecUploading(false);
        }
    };

    const handleUploadSourceZip = async (e) => {
        e.preventDefault();
        if (!zipFile) {
            setError("Please select a .zip source archive.");
            return;
        }

        const formData = new FormData();
        formData.append("file", zipFile);
        if (zipLabel.trim()) {
            formData.append("label", zipLabel.trim());
        }
        if (zipVersion.trim()) {
            formData.append("version", zipVersion.trim());
        }

        try {
            setZipUploading(true);
            setError("");
            const res = await uploadSourceArtifact(projectId, formData);
            const uploadedArt = res.data;
            const refreshed = await getSourceArtifacts(projectId);
            setArtifacts((refreshed.data || []).filter((a) => a.status === "READY"));
            if (uploadedArt?.id) {
                setSourceArtifactId(uploadedArt.id);
            }
            setZipUploadOpen(false);
            setZipLabel("");
            setZipVersion("");
            setZipFile(null);
            setSuccessMsg("Source code ZIP archive uploaded and validated.");
        } catch (err) {
            setError(err.response?.data?.message || "Source ZIP upload failed.");
        } finally {
            setZipUploading(false);
        }
    };

    const handleStartAnalysis = async (e) => {
        e.preventDefault();
        setError("");
        setSuccessMsg("");

        if (!existingSpecId || !proposedSpecId || !sourceArtifactId) {
            setError("Please select an existing specification, a proposed specification, and a source code ZIP artifact.");
            return;
        }

        if (existingSpecId === proposedSpecId) {
            setError("Existing and proposed specifications must be different.");
            return;
        }

        try {
            setSubmitting(true);
            const res = await startAnalysis(projectId, {
                sourceArtifactId,
                existingSpecificationId: existingSpecId,
                proposedSpecificationId: proposedSpecId,
                options: {
                    includeNonBreaking
                }
            });

            const runId = res.data?.id;
            if (runId) {
                navigate(`/projects/${projectId}/analyses/${runId}`);
                return;
            }
            await loadHistory(1, statusFilter);
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to start source-code impact analysis."
            );
        } finally {
            setSubmitting(false);
        }
    };

    const handleCancelRun = async (runId) => {
        try {
            setCancellingId(runId);
            setError("");
            await cancelAnalysis(projectId, runId);
            await loadHistory(historyPage, statusFilter);
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to cancel analysis run."
            );
        } finally {
            setCancellingId("");
        }
    };

    const loadGitHubContext = async () => {
        try {
            const statusRes = await getGitHubStatus(projectId);
            const data = statusRes.data || {
                encryptionConfigured: false,
                connected: false,
                connection: null
            };
            setGithubStatus(data);

            if (data.connected) {
                setGithubReposLoading(true);
                const repoRes = await getGitHubRepositories(projectId, { perPage: 50 });
                setGithubRepos(repoRes.data || []);
            } else {
                setGithubRepos([]);
            }
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load GitHub integration status."
            );
        } finally {
            setGithubReposLoading(false);
        }
    };

    const handleToggleGitHub = () => {
        const nextOpen = !githubOpen;
        setGithubOpen(nextOpen);
        if (nextOpen) {
            loadGitHubContext();
        }
    };

    const handleConnectGitHub = async (e) => {
        e.preventDefault();
        if (!githubToken.trim()) {
            setError("Please enter a fine-grained read-only GitHub token.");
            return;
        }
        try {
            setGithubConnecting(true);
            setError("");
            await connectGitHub(projectId, { token: githubToken.trim() });
            setGithubToken("");
            setSuccessMsg("GitHub read-only credentials connected securely.");
            await loadGitHubContext();
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to connect GitHub credentials."
            );
        } finally {
            setGithubConnecting(false);
        }
    };

    const handleDisconnectGitHub = async () => {
        try {
            setGithubConnecting(true);
            setError("");
            await disconnectGitHub(projectId);
            setGithubRepos([]);
            setGithubSelectedRepo("");
            setSuccessMsg("GitHub connection removed.");
            await loadGitHubContext();
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to disconnect GitHub."
            );
        } finally {
            setGithubConnecting(false);
        }
    };

    const handleSelectRepo = (fullName) => {
        setGithubSelectedRepo(fullName);
        if (!fullName) {
            return;
        }
        const [owner, repo] = fullName.split("/");
        setGithubOwner(owner || "");
        setGithubRepo(repo || "");
        setGithubBranches([]);
        setGithubBranch("");
    };

    const handleLoadBranches = async () => {
        if (!githubOwner.trim() || !githubRepo.trim()) {
            setError("Enter both repository owner and repository name to load branches.");
            return;
        }
        try {
            setGithubBranchesLoading(true);
            setError("");
            const res = await getGitHubBranches(
                projectId,
                githubOwner.trim(),
                githubRepo.trim()
            );
            const list = res.data || [];
            setGithubBranches(list);
            if (list.length > 0 && !githubBranch) {
                const mainBranch = list.find((b) => b.name === "main" || b.name === "master");
                setGithubBranch((mainBranch || list[0]).name);
            }
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load branches from GitHub."
            );
        } finally {
            setGithubBranchesLoading(false);
        }
    };

    const handleImportGitHub = async (e) => {
        e.preventDefault();
        if (!githubOwner.trim() || !githubRepo.trim() || !githubBranch.trim()) {
            setError("Repository owner, repository name, and branch are required.");
            return;
        }
        try {
            setGithubImporting(true);
            setError("");
            const res = await importGitHubRepository(projectId, {
                owner: githubOwner.trim(),
                repo: githubRepo.trim(),
                branch: githubBranch.trim(),
                label: githubLabel.trim() || undefined,
                version: githubVersion.trim() || undefined,
                useConnection: githubStatus.connected
            });
            const imported = res.data;
            const refreshed = await getSourceArtifacts(projectId);
            const readyArtifacts = (refreshed.data || []).filter((a) => a.status === "READY");
            setArtifacts(readyArtifacts);
            if (imported?.id) {
                setSourceArtifactId(imported.id);
            }
            setGithubOpen(false);
            setGithubLabel("");
            setGithubVersion("");
            setSuccessMsg(
                `Imported ${githubOwner.trim()}/${githubRepo.trim()}@${githubBranch.trim()} from GitHub.`
            );
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to import repository archive from GitHub."
            );
        } finally {
            setGithubImporting(false);
        }
    };

    if (loading) {
        return (
            <div className="projects-loading">
                <LoaderCircle size={30} className="spinner" />
                <p>Loading analysis workspace...</p>
            </div>
        );
    }

    if (!project) {
        return (
            <div className="projects-error">
                {error || "Project not found."}
            </div>
        );
    }

    return (
        <div className="project-details-page">
            <Link to={`/projects/${projectId}`} className="back-link">
                <ArrowLeft size={17} />
                Back to {project.name}
            </Link>

            <div className="page-heading">
                <div>
                    <p className="page-eyebrow">PRE-CHANGE IMPACT ANALYSIS</p>
                    <h1>{project.name} — Source Impact Analysis</h1>
                    <p className="page-description">
                        Compare existing and proposed OpenAPI specifications against your uploaded JavaScript/TypeScript source archive.
                    </p>
                </div>

                <div className="analysis-header-actions">
                    <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => setSpecUploadOpen((v) => !v)}
                    >
                        <Upload size={16} />
                        Upload Spec
                    </button>
                    <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => setZipUploadOpen((v) => !v)}
                    >
                        <FileArchive size={16} />
                        Upload Source ZIP
                    </button>
                    <button
                        type="button"
                        className="secondary-btn"
                        onClick={handleToggleGitHub}
                    >
                        <GitBranch size={16} />
                        Import from GitHub
                    </button>
                </div>
            </div>

            {error && <div className="projects-error">{error}</div>}
            {successMsg && <div className="analysis-success-banner">{successMsg}</div>}

            {specUploadOpen && (
                <div className="dashboard-panel analysis-inline-panel">
                    <div className="panel-heading">
                        <div>
                            <h2>Upload Proposed OpenAPI Specification</h2>
                            <p>JSON or YAML OpenAPI 3.0.x / 3.1.x specification</p>
                        </div>
                    </div>
                    <form className="analysis-inline-form" onSubmit={handleUploadProposedSpec}>
                        <input
                            type="text"
                            placeholder="Version label (e.g., 2.0.0-proposed)"
                            value={specVersion}
                            onChange={(e) => setSpecVersion(e.target.value)}
                            required
                        />
                        <input
                            type="file"
                            accept=".json,.yaml,.yml"
                            onChange={(e) => setSpecFile(e.target.files?.[0] || null)}
                            required
                        />
                        <button type="submit" className="primary-btn" disabled={specUploading}>
                            {specUploading ? "Uploading..." : "Upload Specification"}
                        </button>
                    </form>
                </div>
            )}

            {zipUploadOpen && (
                <div className="dashboard-panel analysis-inline-panel">
                    <div className="panel-heading">
                        <div>
                            <h2>Upload Application Source ZIP</h2>
                            <p>Max 25 MiB compressed ZIP archive containing JS/TS source files (never executed)</p>
                        </div>
                    </div>
                    <form className="analysis-inline-form" onSubmit={handleUploadSourceZip}>
                        <input
                            type="text"
                            placeholder="Label (optional, e.g., web-client)"
                            value={zipLabel}
                            onChange={(e) => setZipLabel(e.target.value)}
                        />
                        <input
                            type="text"
                            placeholder="Version (optional, e.g., main)"
                            value={zipVersion}
                            onChange={(e) => setZipVersion(e.target.value)}
                        />
                        <input
                            type="file"
                            accept=".zip,application/zip"
                            onChange={(e) => setZipFile(e.target.files?.[0] || null)}
                            required
                        />
                        <button type="submit" className="primary-btn" disabled={zipUploading}>
                            {zipUploading ? "Uploading..." : "Upload Source ZIP"}
                        </button>
                    </form>
                </div>
            )}

            {githubOpen && (
                <div className="dashboard-panel analysis-inline-panel">
                    <div className="panel-heading">
                        <div>
                            <h2>Import Source Code from GitHub</h2>
                            <p>
                                Import a public repository branch directly, or connect a fine-grained read-only token for private repositories.
                                Archives are validated through the same secure ZIP pipeline and never executed.
                            </p>
                        </div>
                        {githubStatus.connected && (
                            <div className="analysis-header-actions">
                                <span className="analysis-status-pill completed">
                                    Connected: {githubStatus.connection?.githubLogin || "GitHub"} ({githubStatus.connection?.tokenFingerprint})
                                </span>
                                <button
                                    type="button"
                                    className="danger-btn"
                                    disabled={githubConnecting}
                                    onClick={handleDisconnectGitHub}
                                >
                                    Disconnect
                                </button>
                            </div>
                        )}
                    </div>

                    {!githubStatus.connected && (
                        <form className="analysis-github-connect" onSubmit={handleConnectGitHub}>
                            <p className="analysis-meta-line">
                                {githubStatus.encryptionConfigured
                                    ? "Optional: Connect a read-only GitHub token (encrypted with AES-256-GCM at rest) to list and import private repositories."
                                    : "Public repositories can be imported without connecting. Set GITHUB_TOKEN_ENCRYPTION_KEY on the backend to enable encrypted private repository credentials."}
                            </p>
                            {githubStatus.encryptionConfigured && (
                                <div className="analysis-inline-form">
                                    <input
                                        type="password"
                                        placeholder="Fine-grained read-only GitHub token"
                                        value={githubToken}
                                        onChange={(e) => setGithubToken(e.target.value)}
                                        autoComplete="off"
                                    />
                                    <button
                                        type="submit"
                                        className="secondary-btn"
                                        disabled={githubConnecting}
                                    >
                                        {githubConnecting ? "Connecting..." : "Connect Token"}
                                    </button>
                                </div>
                            )}
                        </form>
                    )}

                    <form className="analysis-create-form" onSubmit={handleImportGitHub}>
                        {githubStatus.connected && (
                            <div className="analysis-field">
                                <label htmlFor="github-repo-select">
                                    Select Accessible Repository {githubReposLoading ? "(Loading...)" : ""}
                                </label>
                                <select
                                    id="github-repo-select"
                                    value={githubSelectedRepo}
                                    onChange={(e) => handleSelectRepo(e.target.value)}
                                >
                                    <option value="">Choose a repository or enter owner/repo below...</option>
                                    {githubRepos.map((r) => (
                                        <option key={r.id || r.fullName} value={r.fullName}>
                                            {r.fullName} {r.private ? "(Private)" : "(Public)"}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="analysis-form-grid">
                            <div className="analysis-field">
                                <label htmlFor="github-owner">Repository Owner</label>
                                <input
                                    id="github-owner"
                                    type="text"
                                    placeholder="e.g., octocat"
                                    value={githubOwner}
                                    onChange={(e) => setGithubOwner(e.target.value)}
                                    required
                                />
                            </div>
                            <div className="analysis-field">
                                <label htmlFor="github-repo">Repository Name</label>
                                <input
                                    id="github-repo"
                                    type="text"
                                    placeholder="e.g., hello-world"
                                    value={githubRepo}
                                    onChange={(e) => setGithubRepo(e.target.value)}
                                    required
                                />
                            </div>
                            <div className="analysis-field">
                                <label htmlFor="github-branch">Branch</label>
                                <div className="analysis-github-branch-row">
                                    {githubBranches.length > 0 ? (
                                        <select
                                            id="github-branch"
                                            value={githubBranch}
                                            onChange={(e) => setGithubBranch(e.target.value)}
                                            required
                                        >
                                            <option value="">Select branch...</option>
                                            {githubBranches.map((b) => (
                                                <option key={b.name} value={b.name}>
                                                    {b.name}
                                                </option>
                                            ))}
                                        </select>
                                    ) : (
                                        <input
                                            id="github-branch"
                                            type="text"
                                            placeholder="e.g., main"
                                            value={githubBranch}
                                            onChange={(e) => setGithubBranch(e.target.value)}
                                            required
                                        />
                                    )}
                                    <button
                                        type="button"
                                        className="secondary-btn"
                                        disabled={githubBranchesLoading}
                                        onClick={handleLoadBranches}
                                    >
                                        {githubBranchesLoading ? "Loading..." : "Load Branches"}
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div className="analysis-inline-form">
                            <input
                                type="text"
                                placeholder="Label (optional, defaults to owner/repo)"
                                value={githubLabel}
                                onChange={(e) => setGithubLabel(e.target.value)}
                            />
                            <input
                                type="text"
                                placeholder="Version (optional, defaults to branch@sha)"
                                value={githubVersion}
                                onChange={(e) => setGithubVersion(e.target.value)}
                            />
                            <button
                                type="submit"
                                className="primary-btn"
                                disabled={githubImporting}
                            >
                                {githubImporting ? "Importing..." : "Import Repository Branch"}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            <div className="dashboard-panel">
                <div className="panel-heading">
                    <div>
                        <h2>Start New Impact Analysis</h2>
                        <p>
                            Select the existing specification, proposed specification, and uploaded source archive.
                        </p>
                    </div>
                </div>

                <form className="analysis-create-form" onSubmit={handleStartAnalysis}>
                    <div className="analysis-form-grid">
                        <div className="analysis-field">
                            <label htmlFor="existing-spec">Existing OpenAPI Specification</label>
                            <select
                                id="existing-spec"
                                value={existingSpecId}
                                onChange={(e) => setExistingSpecId(e.target.value)}
                            >
                                <option value="">Select existing specification...</option>
                                {specifications.map((spec) => (
                                    <option key={spec._id} value={spec._id}>
                                        {spec.version} — {spec.fileName}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="analysis-field">
                            <label htmlFor="proposed-spec">Proposed OpenAPI Specification</label>
                            <select
                                id="proposed-spec"
                                value={proposedSpecId}
                                onChange={(e) => setProposedSpecId(e.target.value)}
                            >
                                <option value="">Select proposed specification...</option>
                                {specifications.map((spec) => (
                                    <option key={spec._id} value={spec._id}>
                                        {spec.version} — {spec.fileName}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="analysis-field">
                            <label htmlFor="source-artifact">Source Code Artifact (ZIP or GitHub)</label>
                            <select
                                id="source-artifact"
                                value={sourceArtifactId}
                                onChange={(e) => setSourceArtifactId(e.target.value)}
                            >
                                <option value="">Select source archive...</option>
                                {artifacts.map((art) => (
                                    <option key={art.id} value={art.id}>
                                        [{art.sourceType === "GITHUB" ? "GitHub" : "ZIP"}] {art.label}
                                        {art.version ? ` (${art.version})` : ""} — {art.sourceFileCount} JS/TS files
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="analysis-form-footer">
                        <label className="analysis-checkbox">
                            <input
                                type="checkbox"
                                checked={includeNonBreaking}
                                onChange={(e) => setIncludeNonBreaking(e.target.checked)}
                            />
                            <span>Include non-breaking API changes in code correlation</span>
                        </label>

                        <button
                            type="submit"
                            className="primary-btn"
                            disabled={
                                submitting ||
                                specifications.length < 2 ||
                                artifacts.length === 0
                            }
                        >
                            {submitting ? (
                                <>
                                    <LoaderCircle size={17} className="spinner" />
                                    Starting...
                                </>
                            ) : (
                                <>
                                    <Play size={17} />
                                    Run Impact Analysis
                                </>
                            )}
                        </button>
                    </div>
                </form>
            </div>

            <div className="dashboard-panel">
                <div className="panel-heading">
                    <div>
                        <h2>Analysis History</h2>
                        <p>{historyTotal} analysis run(s) recorded</p>
                    </div>

                    <div className="analysis-history-controls">
                        <select
                            aria-label="Filter by status"
                            value={statusFilter}
                            onChange={(e) => {
                                setHistoryPage(1);
                                setStatusFilter(e.target.value);
                            }}
                        >
                            {STATUS_OPTIONS.map((opt) => (
                                <option key={opt} value={opt}>
                                    {opt === "ALL" ? "All Statuses" : opt}
                                </option>
                            ))}
                        </select>

                        <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => loadHistory(historyPage, statusFilter)}
                            disabled={historyLoading}
                        >
                            <RefreshCw size={16} />
                            Refresh
                        </button>
                    </div>
                </div>

                {historyLoading ? (
                    <div className="projects-loading">
                        <LoaderCircle size={24} className="spinner" />
                        <p>Loading analysis history...</p>
                    </div>
                ) : runs.length === 0 ? (
                    <div className="empty-state">
                        <div className="empty-icon">
                            <Activity size={28} />
                        </div>
                        <h3>No analysis runs found</h3>
                        <p>
                            Start a pre-change analysis above to inspect affected files, callsites, consumers, and migration actions.
                        </p>
                    </div>
                ) : (
                    <>
                        <div className="dashboard-list">
                            {runs.map((run) => {
                                const isActive =
                                    run.status === "PENDING" || run.status === "PROCESSING";
                                return (
                                    <div className="dashboard-list-item" key={run.id}>
                                        <div className="dashboard-item-icon">
                                            <FileCode size={20} />
                                        </div>

                                        <div className="dashboard-item-info">
                                            <h3>
                                                {run.oldVersion} → {run.newVersion}
                                            </h3>
                                            <p>
                                                Source: {run.sourceLabel || "Archive"}{" "}
                                                {run.sourceVersion ? `(${run.sourceVersion})` : ""} |{" "}
                                                <span className={`analysis-status-pill ${run.status?.toLowerCase()}`}>
                                                    {run.status}
                                                </span>
                                            </p>
                                            <small>
                                                {new Date(run.createdAt).toLocaleString()}
                                                {run.status === "COMPLETED" && run.summary
                                                    ? ` • ${run.summary.breakingChanges ?? 0} breaking • ${run.summary.totalAffectedFiles ?? 0} affected files • ${run.summary.impactedConsumers ?? 0} impacted consumers`
                                                    : ""}
                                            </small>
                                        </div>

                                        <div className="analysis-run-actions">
                                            {isActive && (
                                                <button
                                                    type="button"
                                                    className="danger-btn"
                                                    disabled={cancellingId === run.id}
                                                    onClick={() => handleCancelRun(run.id)}
                                                >
                                                    <StopCircle size={15} />
                                                    {cancellingId === run.id ? "Cancelling..." : "Cancel"}
                                                </button>
                                            )}

                                            <Link
                                                to={`/projects/${projectId}/analyses/${run.id}`}
                                                className="text-link"
                                            >
                                                Open Report <ArrowRight size={16} />
                                            </Link>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        <div className="analysis-pagination">
                            <button
                                type="button"
                                className="secondary-btn"
                                disabled={historyPage <= 1}
                                onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                            >
                                Previous
                            </button>
                            <span>
                                Page {historyPage} of {historyTotalPages}
                            </span>
                            <button
                                type="button"
                                className="secondary-btn"
                                disabled={historyPage >= historyTotalPages}
                                onClick={() =>
                                    setHistoryPage((p) => Math.min(historyTotalPages, p + 1))
                                }
                            >
                                Next
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

export default ProjectAnalyses;
