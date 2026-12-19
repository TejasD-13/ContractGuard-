import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    GitCompareArrows,
    ArrowRight,
    LoaderCircle,
    AlertCircle
} from "lucide-react";

import { getProjects } from "../../services/projectServices";
import { getSpecifications } from "../../services/specificationService";
import { createComparison } from "../../services/comparisonService";

function Comparisons() {
    const navigate = useNavigate();

    const [projects, setProjects] = useState([]);
    const [specifications, setSpecifications] = useState([]);

    const [projectId, setProjectId] = useState("");
    const [oldSpecificationId, setOldSpecificationId] = useState("");
    const [newSpecificationId, setNewSpecificationId] = useState("");

    const [loading, setLoading] = useState(true);
    const [comparing, setComparing] = useState(false);

    const [error, setError] = useState("");
    const [result, setResult] = useState(null);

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

    // Load specifications when project changes
    useEffect(() => {
        const fetchSpecifications = async () => {
            if (!projectId) {
                setSpecifications([]);
                return;
            }

            try {
                setError("");
                setOldSpecificationId("");
                setNewSpecificationId("");
                setResult(null);

                const response = await getSpecifications(projectId);

                setSpecifications(response.data || []);
            } catch (err) {
                setError(
                    err.response?.data?.message ||
                    "Failed to load specifications."
                );
            }
        };

        fetchSpecifications();
    }, [projectId]);

    // Create comparison
    const handleCompare = async () => {
        if (!projectId || !oldSpecificationId || !newSpecificationId) {
            setError("Please select a project and both specification versions.");
            return;
        }

        if (oldSpecificationId === newSpecificationId) {
            setError("Please select two different specification versions.");
            return;
        }

        try {
            setComparing(true);
            setError("");
            setResult(null);

            const response = await createComparison(
                projectId,
                oldSpecificationId,
                newSpecificationId
            );

            setResult(response.comparison);

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Comparison failed."
            );
        } finally {
            setComparing(false);
        }
    };

    if (loading) {
        return (
            <div className="projects-loading">
                <LoaderCircle size={30} className="spinner" />
                <p>Loading projects...</p>
            </div>
        );
    }

    return (
        <div className="comparisons-page">

            <div className="page-header">
                <div>
                    <p className="page-eyebrow">API COMPATIBILITY</p>
                    <h1>API Comparisons</h1>
                    <p className="page-description">
                        Compare OpenAPI versions and identify breaking changes.
                    </p>
                </div>
            </div>

            {error && (
                <div className="projects-error">
                    <AlertCircle size={18} />
                    {error}
                </div>
            )}

            <div className="comparison-builder">

                <div className="comparison-builder-heading">
                    <GitCompareArrows size={24} />
                    <div>
                        <h2>Compare Specifications</h2>
                        <p>Select two versions of the same project.</p>
                    </div>
                </div>

                <div className="comparison-form">

                    <div className="form-group">
                        <label>Select Project</label>

                        <select
                            value={projectId}
                            onChange={(e) => setProjectId(e.target.value)}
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

                    <div className="comparison-selectors">

                        <div className="form-group">
                            <label>Old Specification</label>

                            <select
                                value={oldSpecificationId}
                                onChange={(e) => setOldSpecificationId(e.target.value)}
                                disabled={!projectId}
                            >
                                <option value="">Select old version</option>

                                {specifications.map((spec) => (
                                    <option
                                        key={spec._id}
                                        value={spec._id}
                                        disabled={spec._id === newSpecificationId}
                                    >
                                        {spec.version} - {spec.fileName}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="comparison-arrow">
                            <ArrowRight size={24} />
                        </div>

                        <div className="form-group">
                            <label>New Specification</label>

                            <select
                                value={newSpecificationId}
                                onChange={(e) => setNewSpecificationId(e.target.value)}
                                disabled={!projectId}
                            >
                                <option value="">Select new version</option>

                                {specifications.map((spec) => (
                                    <option
                                        key={spec._id}
                                        value={spec._id}
                                        disabled={spec._id === oldSpecificationId}
                                    >
                                        {spec.version} - {spec.fileName}
                                    </option>
                                ))}
                            </select>
                        </div>

                    </div>

                    <button
                        className="primary-btn compare-btn"
                        onClick={handleCompare}
                        disabled={
                            comparing ||
                            !projectId ||
                            !oldSpecificationId ||
                            !newSpecificationId
                        }
                    >
                        {comparing ? (
                            <>
                                <LoaderCircle size={18} className="spinner" />
                                Comparing...
                            </>
                        ) : (
                            <>
                                <GitCompareArrows size={18} />
                                Compare Versions
                            </>
                        )}
                    </button>

                </div>
            </div>

            {result && (
                <div className="comparison-result">

                    <div className="comparison-result-heading">
                        <div>
                            <p className="page-eyebrow">COMPARISON RESULT</p>
                            <h2>
                                {result.oldVersion} → {result.newVersion}
                            </h2>
                        </div>

                        <span className={`compatibility-badge ${result.compatibility?.toLowerCase()}`}>
                            {result.compatibility}
                        </span>
                    </div>

                    <div className="comparison-stats">

                        <div className="comparison-stat-card">
                            <h3>{result.totalChanges}</h3>
                            <p>Total Changes</p>
                        </div>

                        <div className="comparison-stat-card">
                            <h3>{result.summary?.breaking || 0}</h3>
                            <p>Breaking Changes</p>
                        </div>

                        <div className="comparison-stat-card">
                            <h3>{result.summary?.nonBreaking || 0}</h3>
                            <p>Non-Breaking Changes</p>
                        </div>

                    </div>

                    <button
                        className="secondary-btn"
                        onClick={() => navigate(`/projects/${projectId}/comparisons/${result._id}`)
                        }
                    >
                        View Detailed Report
                        <ArrowRight size={17} />
                    </button>

                </div>
            )}

        </div>
    );
}

export default Comparisons;