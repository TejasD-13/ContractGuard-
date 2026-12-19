import { useEffect, useState } from "react";
import { FileCode, FolderKanban, ArrowRight, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";

import { getProjects } from "../../services/projectServices";
import { getSpecifications } from "../../services/specificationService";

function Specifications() {
    const [specifications, setSpecifications] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadSpecifications = async () => {
        try {
            setLoading(true);
            setError("");

            const projectResponse = await getProjects();
            const projects = projectResponse.projects || [];

            const results = await Promise.all(
                projects.map(async (project) => {
                    try {
                        const response = await getSpecifications(project._id);

                        return (response.data || []).map((specification) => ({
                            ...specification,
                            projectName: project.name,
                            projectId: project._id
                        }));
                    } catch (err) {
                        console.error(
                            `Could not load specifications for ${project.name}:`,
                            err
                        );

                        return [];
                    }
                })
            );

            setSpecifications(results.flat());
        } catch (err) {
            console.error("Specifications loading error:", err);
            setError("Unable to load specifications. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadSpecifications();
    }, []);

    return (
        <div className="dashboard-page">

            <div className="page-heading">
                <div>
                    <p className="page-eyebrow">API MANAGEMENT</p>
                    <h1>Specifications</h1>
                    <p className="page-description">
                        Manage and explore uploaded API specifications across your projects.
                    </p>
                </div>

                <button
                    className="primary-btn"
                    onClick={loadSpecifications}
                    disabled={loading}
                >
                    <RefreshCw size={17} />
                    Refresh
                </button>
            </div>

            <div className="dashboard-panel">

                <div className="panel-heading">
                    <div>
                        <h2>All Specifications</h2>
                        <p>
                            {loading
                                ? "Loading specifications..."
                                : `${specifications.length} specification(s) found`}
                        </p>
                    </div>
                </div>

                {error && (
                    <div className="error-message">
                        {error}
                    </div>
                )}

                {loading ? (
                    <p>Loading specifications...</p>
                ) : specifications.length === 0 ? (
                    <div className="empty-state">
                        <div className="empty-icon">
                            <FileCode size={30} />
                        </div>

                        <h3>No specifications found</h3>

                        <p>
                            Upload an OpenAPI JSON or YAML specification
                            from one of your projects.
                        </p>

                        <Link to="/projects" className="primary-btn">
                            <FolderKanban size={17} />
                            View Projects
                        </Link>
                    </div>
                ) : (
                    <div className="dashboard-list">

                        {specifications.map((specification) => (
                            <div
                                className="dashboard-list-item"
                                key={specification._id}
                            >
                                <div className="dashboard-item-icon">
                                    <FileCode size={20} />
                                </div>

                                <div className="dashboard-item-info">
                                    <h3>
                                        {specification.fileName ||
                                            specification.title ||
                                            "API Specification"}
                                    </h3>

                                    <p>
                                        Project: {specification.projectName}
                                    </p>

                                    <p>
                                        Version: {specification.version} |
                                        {" "}{specification.format?.toUpperCase()}
                                    </p>

                                    <small>
                                        Uploaded:{" "}
                                        {new Date(
                                            specification.createdAt
                                        ).toLocaleDateString()}
                                    </small>
                                </div>

                                <Link
                                    to={`/projects/${specification.projectId}`}
                                    className="text-link"
                                >
                                    Open Project <ArrowRight size={16} />
                                </Link>
                            </div>
                        ))}

                    </div>
                )}

            </div>

        </div>
    );
}

export default Specifications;