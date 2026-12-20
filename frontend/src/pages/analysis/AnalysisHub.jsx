import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
    Activity,
    ArrowRight,
    FolderKanban,
    LoaderCircle,
    RefreshCw,
    ShieldAlert
} from "lucide-react";

import { getProjects } from "../../services/projectServices";
import { getAnalysisHistory } from "../../services/analysisService";

function AnalysisHub() {
    const [projects, setProjects] = useState([]);
    const [selectedProjectId, setSelectedProjectId] = useState("");
    const [recentRuns, setRecentRuns] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadHubData = async () => {
        try {
            setLoading(true);
            setError("");

            const projectRes = await getProjects();
            const projectList = projectRes.projects || [];
            setProjects(projectList);

            if (projectList.length > 0 && !selectedProjectId) {
                setSelectedProjectId(projectList[0]._id);
            }

            const runLists = await Promise.all(
                projectList.slice(0, 6).map(async (proj) => {
                    try {
                        const res = await getAnalysisHistory(proj._id, {
                            page: 1,
                            limit: 5
                        });
                        return (res.data || []).map((run) => ({
                            ...run,
                            projectName: proj.name
                        }));
                    } catch {
                        return [];
                    }
                })
            );

            const merged = runLists
                .flat()
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

            setRecentRuns(merged);
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load impact analysis workspace."
            );
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadHubData();
    }, []);

    return (
        <div className="dashboard-page">
            <div className="page-heading">
                <div>
                    <p className="page-eyebrow">PRE-CHANGE IMPACT ANALYSIS</p>
                    <h1>Source Impact Analysis</h1>
                    <p className="page-description">
                        Analyze proposed OpenAPI specification changes against uploaded application source code before implementation.
                    </p>
                </div>

                <button
                    className="secondary-btn"
                    onClick={loadHubData}
                    disabled={loading}
                >
                    <RefreshCw size={17} />
                    Refresh
                </button>
            </div>

            {error && <div className="projects-error">{error}</div>}

            {loading ? (
                <div className="projects-loading">
                    <LoaderCircle size={28} className="spinner" />
                    <p>Loading projects and recent analysis runs...</p>
                </div>
            ) : projects.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-icon">
                        <FolderKanban size={30} />
                    </div>
                    <h3>No projects available</h3>
                    <p>
                        Create a project, upload OpenAPI specifications and a source code ZIP archive to run pre-change impact analysis.
                    </p>
                    <Link to="/projects" className="primary-btn">
                        Go to Projects
                    </Link>
                </div>
            ) : (
                <>
                    <div className="dashboard-panel">
                        <div className="panel-heading">
                            <div>
                                <h2>Open Project Analysis Workspace</h2>
                                <p>
                                    Select a project to upload source archives, configure an analysis run, or inspect project history.
                                </p>
                            </div>
                        </div>

                        <div className="analysis-hub-selector">
                            <select
                                value={selectedProjectId}
                                onChange={(e) => setSelectedProjectId(e.target.value)}
                            >
                                {projects.map((proj) => (
                                    <option key={proj._id} value={proj._id}>
                                        {proj.name}
                                    </option>
                                ))}
                            </select>

                            {selectedProjectId && (
                                <Link
                                    to={`/projects/${selectedProjectId}/analyses`}
                                    className="primary-btn"
                                >
                                    Open Project Analyses
                                    <ArrowRight size={17} />
                                </Link>
                            )}
                        </div>
                    </div>

                    <div className="dashboard-panel">
                        <div className="panel-heading">
                            <div>
                                <h2>Recent Analysis Runs</h2>
                                <p>{recentRuns.length} recent run(s) across your projects</p>
                            </div>
                        </div>

                        {recentRuns.length === 0 ? (
                            <div className="empty-state">
                                <div className="empty-icon">
                                    <Activity size={28} />
                                </div>
                                <h3>No analysis runs yet</h3>
                                <p>
                                    Open a project analysis workspace above to start your first source-code impact analysis.
                                </p>
                            </div>
                        ) : (
                            <div className="dashboard-list">
                                {recentRuns.map((run) => (
                                    <div className="dashboard-list-item" key={run.id}>
                                        <div className="dashboard-item-icon">
                                            <ShieldAlert size={20} />
                                        </div>

                                        <div className="dashboard-item-info">
                                            <h3>
                                                {run.projectName} — {run.oldVersion} → {run.newVersion}
                                            </h3>
                                            <p>
                                                Source: {run.sourceLabel || "Archive"}{" "}
                                                {run.sourceVersion ? `(${run.sourceVersion})` : ""} | Status:{" "}
                                                <span className={`analysis-status-pill ${run.status?.toLowerCase()}`}>
                                                    {run.status}
                                                </span>
                                            </p>
                                            <small>
                                                Created: {new Date(run.createdAt).toLocaleString()}
                                            </small>
                                        </div>

                                        <Link
                                            to={`/projects/${run.project}/analyses/${run.id}`}
                                            className="text-link"
                                        >
                                            View Report <ArrowRight size={16} />
                                        </Link>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}

export default AnalysisHub;
