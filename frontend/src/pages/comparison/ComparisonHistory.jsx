import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    History,
    GitCompareArrows,
    Eye,
    ChevronLeft,
    ChevronRight,
    LoaderCircle
} from "lucide-react";

import { getProjects } from "../../services/projectServices";
import { getComparisonHistory } from "../../services/comparisonService";

function ComparisonHistory() {
    const navigate = useNavigate();

    const [projects, setProjects] = useState([]);
    const [projectId, setProjectId] = useState("");

    const [comparisons, setComparisons] = useState([]);

    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [total, setTotal] = useState(0);

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const limit = 10;

    // Load projects
    useEffect(() => {
        const fetchProjects = async () => {
            try {
                setLoading(true);

                const response = await getProjects();

                setProjects(response.projects || []);
            } catch (err) {
                setError(
                    err.response?.data?.message ||
                    "Failed to load projects."
                );
            } finally {
                setLoading(false);
            }
        };

        fetchProjects();
    }, []);

    // Load comparison history
    useEffect(() => {
        const fetchHistory = async () => {
            if (!projectId) {
                setComparisons([]);
                setTotal(0);
                setTotalPages(1);
                return;
            }

            try {
                setLoading(true);
                setError("");

                const response = await getComparisonHistory(
                    projectId,
                    page,
                    limit
                );

                setComparisons(response.comparisons || []);
                setTotal(response.total || 0);
                setTotalPages(response.totalPages || 1);

            } catch (err) {
                setError(
                    err.response?.data?.message ||
                    "Failed to load comparison history."
                );
            } finally {
                setLoading(false);
            }
        };

        fetchHistory();
    }, [projectId, page]);

    const handleProjectChange = (e) => {
        setProjectId(e.target.value);
        setPage(1);
    };

    if (loading && projects.length === 0) {
        return (
            <div className="projects-loading">
                <LoaderCircle size={30} className="spinner" />
                <p>Loading projects...</p>
            </div>
        );
    }

    return (
        <div className="comparison-history-page">

            <div className="page-header">
                <div>
                    <p className="page-eyebrow">API COMPATIBILITY</p>
                    <h1>Comparison History</h1>
                    <p className="page-description">
                        Review previous API comparisons for your projects.
                    </p>
                </div>
            </div>

            <div className="history-filter-card">

                <div>
                    <History size={22} />
                    <div>
                        <h2>Select Project</h2>
                        <p>Choose a project to view its comparison history.</p>
                    </div>
                </div>

                <select
                    value={projectId}
                    onChange={handleProjectChange}
                >
                    <option value="">Choose a project</option>

                    {projects.map((project) => (
                        <option
                            key={project._id}
                            value={project._id}
                        >
                            {project.name}
                        </option>
                    ))}
                </select>

            </div>

            {error && (
                <div className="projects-error">
                    {error}
                </div>
            )}

            {projectId && (
                <div className="history-table-card">

                    <div className="history-table-heading">
                        <div>
                            <h2>Previous Comparisons</h2>
                            <p>{total} comparisons found</p>
                        </div>
                    </div>

                    {loading ? (

                        <div className="projects-loading">
                            <LoaderCircle size={28} className="spinner" />
                            <p>Loading comparison history...</p>
                        </div>

                    ) : comparisons.length === 0 ? (

                        <div className="projects-empty">
                            <GitCompareArrows size={32} />
                            <h2>No comparisons yet</h2>
                            <p>
                                Create your first comparison to see it here.
                            </p>
                        </div>

                    ) : (

                        <>
                            <div className="history-table-wrapper">

                                <table className="history-table">

                                    <thead>
                                        <tr>
                                            <th>Versions</th>
                                            <th>Compatibility</th>
                                            <th>Total Changes</th>
                                            <th>Breaking</th>
                                            <th>Date</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>

                                    <tbody>

                                        {comparisons.map((comparison) => (

                                            <tr key={comparison._id}>

                                                <td>
                                                    <div className="history-version">
                                                        <GitCompareArrows size={17} />
                                                        <strong>
                                                            {comparison.oldVersion}
                                                            {" → "}
                                                            {comparison.newVersion}
                                                        </strong>
                                                    </div>
                                                </td>

                                                <td>
                                                    <span className={`compatibility-badge ${comparison.compatibility?.toLowerCase()}`}>
                                                        {comparison.compatibility}
                                                    </span>
                                                </td>

                                                <td>
                                                    {comparison.totalChanges}
                                                </td>

                                                <td>
                                                    {comparison.summary?.breaking || 0}
                                                </td>

                                                <td>
                                                    {new Date(
                                                        comparison.createdAt
                                                    ).toLocaleDateString()}
                                                </td>

                                                <td>
                                                    <button
                                                        className="project-action-btn"
                                                        title="View report"
                                                        onClick={() => navigate(
                                                            `/projects/${projectId}/comparisons/${comparison._id}`
                                                        )}
                                                    >
                                                        <Eye size={17} />
                                                    </button>
                                                </td>

                                            </tr>

                                        ))}

                                    </tbody>

                                </table>

                            </div>

                            <div className="history-pagination">

                                <span>
                                    Page {page} of {totalPages}
                                </span>

                                <div>
                                    <button
                                        className="secondary-btn"
                                        disabled={page <= 1 || loading}
                                        onClick={() => setPage(page - 1)}
                                    >
                                        <ChevronLeft size={17} />
                                        Previous
                                    </button>

                                    <button
                                        className="secondary-btn"
                                        disabled={page >= totalPages || loading}
                                        onClick={() => setPage(page + 1)}
                                    >
                                        Next
                                        <ChevronRight size={17} />
                                    </button>
                                </div>

                            </div>
                        </>

                    )}

                </div>
            )}

        </div>
    );
}

export default ComparisonHistory;