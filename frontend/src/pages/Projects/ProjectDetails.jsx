import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";

import {
    ArrowLeft,
    FolderKanban,
    FileCode,
    Plus,
    Trash2,
    Eye,
    Upload,
    X,
    LoaderCircle,
    CalendarDays,
    GitBranch,
    Activity
} from "lucide-react";

import { getProjectById } from "../../services/projectServices.js";

import {
    getSpecifications,
    uploadSpecification,
    deleteSpecification,
    getRawSpecification
} from "../../services/specificationService";

function ProjectDetails() {
    const { projectId } = useParams();

    const [project, setProject] = useState(null);
    const [specifications, setSpecifications] = useState([]);

    const [loading, setLoading] = useState(true);
    const [uploading, setUploading] = useState(false);

    const [error, setError] = useState("");

    const [modalOpen, setModalOpen] = useState(false);

    const [version, setVersion] = useState("");
    const [file, setFile] = useState(null);

    const [selectedSpec, setSelectedSpec] = useState(null);
    const [rawDocument, setRawDocument] = useState(null);

    const fetchData = async () => {
        try {
            setLoading(true);
            setError("");

            const [projectResponse, specificationResponse] =
                await Promise.all([
                    getProjectById(projectId),
                    getSpecifications(projectId)
                ]);

            setProject(projectResponse.project);
            setSpecifications(specificationResponse.data || []);

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load project details."
            );
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchData();
    }, [projectId]);

    const handleUpload = async (e) => {
        e.preventDefault();

        if (!file || !version.trim()) {
            setError("Please select a file and enter a version.");
            return;
        }

        const formData = new FormData();

        formData.append("file", file);
        formData.append("version", version.trim());

        try {
            setUploading(true);
            setError("");

            await uploadSpecification(projectId, formData);

            setModalOpen(false);
            setVersion("");
            setFile(null);

            await fetchData();

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Specification upload failed."
            );
        } finally {
            setUploading(false);
        }
    };

    const handleDelete = async (specId) => {
        const confirmed = window.confirm(
            "Are you sure you want to delete this specification?"
        );

        if (!confirmed) return;

        try {
            await deleteSpecification(projectId, specId);
            await fetchData();
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to delete specification."
            );
        }
    };

    const handleView = async (spec) => {
        try {
            setError("");

            const response = await getRawSpecification(
                projectId,
                spec._id
            );

            setSelectedSpec(spec);
            setRawDocument(response.data);

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load specification."
            );
        }
    };

    if (loading) {
        return (
            <div className="projects-loading">
                <LoaderCircle size={30} className="spinner" />
                <p>Loading project...</p>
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

            <Link to="/projects" className="back-link">
                <ArrowLeft size={17} />
                Back to Projects
            </Link>

            {error && (
                <div className="projects-error">
                    {error}
                </div>
            )}

            <div className="project-details-heading">

                <div className="project-title-section">

                    <div className="project-icon large">
                        <FolderKanban size={28} />
                    </div>

                    <div>
                        <p className="page-eyebrow">PROJECT DETAILS</p>
                        <h1>{project.name}</h1>
                        <p className="page-description">
                            {project.description || "No description provided."}
                        </p>
                    </div>

                </div>

                <div className="analysis-header-actions">
                    <Link
                        to={`/projects/${projectId}/analyses`}
                        className="secondary-btn"
                    >
                        <Activity size={18} />
                        Impact Analysis
                    </Link>

                    <button
                        className="primary-btn"
                        onClick={() => setModalOpen(true)}
                    >
                        <Plus size={18} />
                        Upload Specification
                    </button>
                </div>

            </div>

            <div className="project-info-grid">

                <div className="project-info-card">
                    <FolderKanban size={21} />
                    <div>
                        <h3>Project</h3>
                        <p>{project.name}</p>
                    </div>
                </div>

                <div className="project-info-card">
                    <FileCode size={21} />
                    <div>
                        <h3>Specifications</h3>
                        <p>{specifications.length} uploaded</p>
                    </div>
                </div>

                <div className="project-info-card">
                    <CalendarDays size={21} />
                    <div>
                        <h3>Created</h3>
                        <p>
                            {project.createdAt
                                ? new Date(project.createdAt).toLocaleDateString()
                                : "N/A"}
                        </p>
                    </div>
                </div>

            </div>

            <div className="specifications-section">

                <div className="section-heading">
                    <div>
                        <h2>API Specifications</h2>
                        <p>
                            Manage your OpenAPI specification versions.
                        </p>
                    </div>

                    <span className="spec-count">
                        {specifications.length} Versions
                    </span>
                </div>

                {specifications.length === 0 ? (

                    <div className="projects-empty">

                        <div className="empty-icon">
                            <FileCode size={32} />
                        </div>

                        <h2>No specifications uploaded</h2>

                        <p>
                            Upload your first OpenAPI JSON or YAML file.
                        </p>

                        <button
                            className="primary-btn"
                            onClick={() => setModalOpen(true)}
                        >
                            <Upload size={17} />
                            Upload Specification
                        </button>

                    </div>

                ) : (

                    <div className="specifications-table-wrapper">

                        <table className="specifications-table">

                            <thead>
                                <tr>
                                    <th>Version</th>
                                    <th>Specification</th>
                                    <th>Format</th>
                                    <th>OpenAPI</th>
                                    <th>Uploaded</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>

                            <tbody>

                                {specifications.map((spec) => (

                                    <tr key={spec._id}>

                                        <td>
                                            <span className="version-badge">
                                                <GitBranch size={14} />
                                                {spec.version}
                                            </span>
                                        </td>

                                        <td>
                                            <div className="spec-file-name">
                                                <FileCode size={18} />
                                                <div>
                                                    <strong>
                                                        {spec.title || spec.fileName}
                                                    </strong>
                                                    <p>{spec.fileName}</p>
                                                </div>
                                            </div>
                                        </td>

                                        <td>
                                            <span className="format-badge">
                                                {spec.format?.toUpperCase()}
                                            </span>
                                        </td>

                                        <td>{spec.openApiVersion}</td>

                                        <td>
                                            {new Date(
                                                spec.createdAt
                                            ).toLocaleDateString()}
                                        </td>

                                        <td>
                                            <div className="spec-actions">

                                                <button
                                                    className="project-action-btn"
                                                    title="View specification"
                                                    onClick={() => handleView(spec)}
                                                >
                                                    <Eye size={17} />
                                                </button>

                                                <button
                                                    className="project-action-btn delete-action"
                                                    title="Delete specification"
                                                    onClick={() => handleDelete(spec._id)}
                                                >
                                                    <Trash2 size={17} />
                                                </button>

                                            </div>
                                        </td>

                                    </tr>

                                ))}

                            </tbody>

                        </table>

                    </div>

                )}

            </div>

            {/* Upload Modal */}

            {modalOpen && (

                <div
                    className="modal-overlay"
                    onClick={() => setModalOpen(false)}
                >

                    <div
                        className="project-modal"
                        onClick={(e) => e.stopPropagation()}
                    >

                        <div className="modal-header">

                            <div>
                                <h2>Upload Specification</h2>
                                <p>
                                    Upload an OpenAPI JSON or YAML document.
                                </p>
                            </div>

                            <button
                                className="modal-close"
                                onClick={() => setModalOpen(false)}
                            >
                                <X size={20} />
                            </button>

                        </div>

                        <form onSubmit={handleUpload}>

                            <label>Specification Version</label>

                            <input
                                type="text"
                                placeholder="e.g. v1"
                                value={version}
                                onChange={(e) => setVersion(e.target.value)}
                                required
                            />

                            <label>OpenAPI File</label>

                            <input
                                type="file"
                                accept=".json,.yaml,.yml"
                                onChange={(e) =>
                                    setFile(e.target.files[0] || null)
                                }
                                required
                            />

                            <p className="upload-help">
                                Supported formats: JSON, YAML. Maximum size: 5 MB.
                            </p>

                            <div className="modal-actions">

                                <button
                                    type="button"
                                    className="secondary-btn"
                                    onClick={() => setModalOpen(false)}
                                >
                                    Cancel
                                </button>

                                <button
                                    type="submit"
                                    className="primary-btn"
                                    disabled={uploading}
                                >
                                    {uploading
                                        ? "Uploading..."
                                        : "Upload"}
                                </button>

                            </div>

                        </form>

                    </div>

                </div>

            )}

            {/* Specification Viewer */}

            {selectedSpec && (

                <div
                    className="modal-overlay"
                    onClick={() => {
                        setSelectedSpec(null);
                        setRawDocument(null);
                    }}
                >

                    <div
                        className="spec-viewer-modal"
                        onClick={(e) => e.stopPropagation()}
                    >

                        <div className="modal-header">

                            <div>
                                <h2>{selectedSpec.title || selectedSpec.fileName}</h2>
                                <p>
                                    Version: {selectedSpec.version}
                                </p>
                            </div>

                            <button
                                className="modal-close"
                                onClick={() => {
                                    setSelectedSpec(null);
                                    setRawDocument(null);
                                }}
                            >
                                <X size={20} />
                            </button>

                        </div>

                        <pre className="spec-json-viewer">
                            {JSON.stringify(rawDocument, null, 2)}
                        </pre>

                    </div>

                </div>

            )}

        </div>
    );
}

export default ProjectDetails;