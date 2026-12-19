import { useEffect, useState } from "react";
import {
    Plus,
    FolderKanban,
    Search,
    Pencil,
    Trash2,
    X,
    LoaderCircle,
    FileCode,
    CalendarDays
} from "lucide-react";

import {
    getProjects,
    createProject,
    updateProject,
    deleteProject
} from "../../services/projectServices.js";

import { useNavigate } from "react-router-dom";

function Projects() {
    const [projects, setProjects] = useState([]);
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState("");
    const [search, setSearch] = useState("");

    const [modalOpen, setModalOpen] = useState(false);
    const [editingProject, setEditingProject] = useState(null);

    const navigate = useNavigate();

    const [formData, setFormData] = useState({
        name: "",
        description: ""
    });

    const fetchProjects = async () => {
        try {
            setLoading(true);
            setError("");

            const data = await getProjects();

            setProjects(data.projects || []);
        } catch (err) {
            setError(
                err.response?.data?.message || "Failed to load projects."
            );
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchProjects();
    }, []);

    const openCreateModal = () => {
        setEditingProject(null);
        setFormData({ name: "", description: "" });
        setModalOpen(true);
    };

    const openEditModal = (project) => {
        setEditingProject(project);

        setFormData({
            name: project.name || "",
            description: project.description || ""
        });

        setModalOpen(true);
    };

    const handleChange = (e) => {
        setFormData({
            ...formData,
            [e.target.name]: e.target.value
        });
    };

    const handleSubmit = async (e) => {
        e.preventDefault();

        try {
            setSubmitting(true);
            setError("");

            if (editingProject) {
                await updateProject(editingProject._id, formData);
            } else {
                await createProject(formData);
            }

            setModalOpen(false);
            await fetchProjects();
        } catch (err) {
            setError(
                err.response?.data?.message || "Unable to save project."
            );
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (id) => {
        const confirmed = window.confirm(
            "Are you sure you want to delete this project?"
        );

        if (!confirmed) return;

        try {
            await deleteProject(id);
            await fetchProjects();
        } catch (err) {
            setError(
                err.response?.data?.message || "Failed to delete project."
            );
        }
    };

    const filteredProjects = projects.filter((project) =>
        `${project.name} ${project.description || ""}`
            .toLowerCase()
            .includes(search.toLowerCase())
    );

    return (
        <div className="projects-page">

            <div className="page-heading">
                <div>
                    <p className="page-eyebrow">WORKSPACE MANAGEMENT</p>
                    <h1>Projects</h1>
                    <p className="page-description">
                        Organize and manage your API projects.
                    </p>
                </div>

                <button className="primary-btn" onClick={openCreateModal}>
                    <Plus size={18} />
                    New Project
                </button>
            </div>

            <div className="projects-toolbar">
                <div className="projects-search">
                    <Search size={18} />
                    <input
                        type="text"
                        placeholder="Search projects..."
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                </div>

                <span className="project-count">
                    {projects.length} Projects
                </span>
            </div>

            {error && (
                <div className="projects-error">
                    {error}
                </div>
            )}

            {loading ? (
                <div className="projects-loading">
                    <LoaderCircle className="spinner" size={30} />
                    <p>Loading projects...</p>
                </div>
            ) : filteredProjects.length === 0 ? (
                <div className="projects-empty">
                    <div className="empty-icon">
                        <FolderKanban size={32} />
                    </div>

                    <h2>
                        {search ? "No matching projects" : "No projects yet"}
                    </h2>

                    <p>
                        {search
                            ? "Try searching with another keyword."
                            : "Create your first project to start managing API specifications."}
                    </p>

                    {!search && (
                        <button
                            className="primary-btn"
                            onClick={openCreateModal}
                        >
                            <Plus size={17} />
                            Create Project
                        </button>
                    )}
                </div>
            ) : (
                <div className="projects-grid">

                    {filteredProjects.map((project) => (
                        <div
                            className="project-card clickable-card"
                            key={project._id}
                            onClick={() => navigate(`/projects/${project._id}`)}
                        >

                            <div className="project-card-top">
                                <div className="project-icon">
                                    <FolderKanban size={22} />
                                </div>

                                <div className="project-actions">
                                    <button
                                        className="project-action-btn"
                                        title="Edit project"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            openEditModal(project)}
                                        }
                                    >
                                        <Pencil size={17} />
                                    </button>

                                    <button
                                        className="project-action-btn delete-action"
                                        title="Delete project"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleDelete(project._id)
                                        }}
                                    >
                                        <Trash2 size={17} />
                                    </button>
                                </div>
                            </div>

                            <h2>{project.name}</h2>

                            <p className="project-description">
                                {project.description || "No description provided."}
                            </p>

                            <div className="project-card-footer">
                                <span>
                                    <FileCode size={15} />
                                    API Project
                                </span>

                                <span>
                                    <CalendarDays size={15} />
                                    {project.createdAt
                                        ? new Date(project.createdAt).toLocaleDateString()
                                        : "Recently created"}
                                </span>
                            </div>

                        </div>
                    ))}

                </div>
            )}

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
                                <h2>
                                    {editingProject ? "Edit Project" : "Create Project"}
                                </h2>
                                <p>
                                    Enter your project information.
                                </p>
                            </div>

                            <button
                                className="modal-close"
                                onClick={() => setModalOpen(false)}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <form onSubmit={handleSubmit}>

                            <label>Project Name</label>
                            <input
                                type="text"
                                name="name"
                                placeholder="e.g. E-commerce API"
                                value={formData.name}
                                onChange={handleChange}
                                required
                            />

                            <label>Description</label>
                            <textarea
                                name="description"
                                placeholder="Describe your project..."
                                value={formData.description}
                                onChange={handleChange}
                                rows="4"
                            />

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
                                    disabled={submitting}
                                >
                                    {submitting
                                        ? "Saving..."
                                        : editingProject
                                            ? "Update Project"
                                            : "Create Project"}
                                </button>
                            </div>

                        </form>
                    </div>
                </div>
            )}

        </div>
    );
}

export default Projects;