import { useEffect, useState } from "react";
import { Users, Plus, Trash2, Edit, X } from "lucide-react";

import { getProjects } from "../../services/projectServices.js";

import {
    getConsumers,
    createConsumer,
    updateConsumer,
    deleteConsumer
} from "../../services/consumerService.js";

function Consumers() {
    const [projects, setProjects] = useState([]);
    const [selectedProject, setSelectedProject] = useState("");

    const [consumers, setConsumers] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    const [showForm, setShowForm] = useState(false);
    const [editingConsumer, setEditingConsumer] = useState(null);

    const initialForm = {
        name: "",
        description: "",
        team: "",
        contactEmail: "",
        environment: "DEVELOPMENT",
        consumedEndpoints: [
            { path: "", method: "GET" }
        ]
    };

    const [formData, setFormData] = useState(initialForm);

    // Fetch projects
    useEffect(() => {
        const fetchProjects = async () => {
            try {
                const response = await getProjects();
                setProjects(response.projects || []);

                if (response.projects?.length > 0) {
                    setSelectedProject(response.projects[0]._id);
                }
            } catch (error) {
                setError("Failed to load projects.");
            }
        };

        fetchProjects();
    }, []);

    // Fetch consumers whenever project changes
    useEffect(() => {
        if (!selectedProject) return;

        fetchConsumers();
    }, [selectedProject]);

    const fetchConsumers = async () => {
        try {
            setLoading(true);
            setError("");

            const response = await getConsumers(selectedProject);

            setConsumers(response.consumers || []);
        } catch (error) {
            setError(
                error.response?.data?.message ||
                "Failed to load consumers."
            );
        } finally {
            setLoading(false);
        }
    };

    // Handle form inputs
    const handleChange = (e) => {
        const { name, value } = e.target;

        setFormData((prev) => ({
            ...prev,
            [name]: value
        }));
    };

    // Endpoint input changes
    const handleEndpointChange = (index, field, value) => {
        const updatedEndpoints = [...formData.consumedEndpoints];

        updatedEndpoints[index][field] = value;

        setFormData((prev) => ({
            ...prev,
            consumedEndpoints: updatedEndpoints
        }));
    };

    // Add endpoint
    const addEndpoint = () => {
        setFormData((prev) => ({
            ...prev,
            consumedEndpoints: [
                ...prev.consumedEndpoints,
                { path: "", method: "GET" }
            ]
        }));
    };

    // Remove endpoint
    const removeEndpoint = (index) => {
        setFormData((prev) => ({
            ...prev,
            consumedEndpoints: prev.consumedEndpoints.filter(
                (_, i) => i !== index
            )
        }));
    };

    // Reset form
    const resetForm = () => {
        setFormData(initialForm);
        setEditingConsumer(null);
        setShowForm(false);
    };

    // Open edit form
    const handleEdit = (consumer) => {
        setEditingConsumer(consumer);

        setFormData({
            name: consumer.name || "",
            description: consumer.description || "",
            team: consumer.team || "",
            contactEmail: consumer.contactEmail || "",
            environment: consumer.environment || "DEVELOPMENT",
            consumedEndpoints: consumer.consumedEndpoints?.length
                ? consumer.consumedEndpoints.map(({ path, method }) => ({
                    path,
                    method
                }))
                : [{ path: "", method: "GET" }]
        });

        setShowForm(true);
    };

    // Submit form
    const handleSubmit = async (e) => {
        e.preventDefault();

        try {
            const payload = {
                ...formData,
                consumedEndpoints: formData.consumedEndpoints.filter(
                    (endpoint) => endpoint.path.trim() !== ""
                )
            };

            if (editingConsumer) {
                await updateConsumer(
                    selectedProject,
                    editingConsumer._id,
                    payload
                );
            } else {
                await createConsumer(selectedProject, payload);
            }

            resetForm();
            await fetchConsumers();

        } catch (error) {
            setError(
                error.response?.data?.message ||
                "Failed to save consumer."
            );
        }
    };

    // Delete consumer
    const handleDelete = async (consumerId) => {
        const confirmed = window.confirm(
            "Are you sure you want to delete this consumer?"
        );

        if (!confirmed) return;

        try {
            await deleteConsumer(selectedProject, consumerId);
            await fetchConsumers();
        } catch (error) {
            setError(
                error.response?.data?.message ||
                "Failed to delete consumer."
            );
        }
    };

    return (
        <div className="consumers-page">

            <div className="page-header">
                <div>
                    <p className="page-eyebrow">API MANAGEMENT</p>
                    <h1>Consumers</h1>
                    <p className="page-description">
                        Manage applications and services consuming your APIs.
                    </p>
                </div>

                <button
                    className="primary-btn"
                    onClick={() => {
                        setEditingConsumer(null);
                        setFormData(initialForm);
                        setShowForm(true);
                    }}
                    disabled={!selectedProject}
                >
                    <Plus size={17} />
                    Register Consumer
                </button>
            </div>

            <div className="consumer-toolbar">
                <label>Select Project</label>

                <select
                    value={selectedProject}
                    onChange={(e) => setSelectedProject(e.target.value)}
                >
                    {projects.map((project) => (
                        <option key={project._id} value={project._id}>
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

            <div className="consumer-summary">
                <Users size={22} />
                <div>
                    <h2>{consumers.length}</h2>
                    <p>Registered Consumers</p>
                </div>
            </div>

            {loading ? (
                <div className="projects-loading">
                    Loading consumers...
                </div>
            ) : consumers.length === 0 ? (
                <div className="projects-empty">
                    <Users size={35} />
                    <h2>No Consumers Registered</h2>
                    <p>Register an application to start tracking API dependencies.</p>
                </div>
            ) : (
                <div className="consumer-grid">

                    {consumers.map((consumer) => (
                        <div className="consumer-card" key={consumer._id}>

                            <div className="consumer-card-header">
                                <div>
                                    <h3>{consumer.name}</h3>
                                    <span className={`environment-badge ${consumer.environment?.toLowerCase()}`}>
                                        {consumer.environment}
                                    </span>
                                </div>

                                <div className="consumer-actions">
                                    <button
                                        className="icon-btn"
                                        onClick={() => handleEdit(consumer)}
                                        title="Edit consumer"
                                    >
                                        <Edit size={17} />
                                    </button>

                                    <button
                                        className="icon-btn delete-icon"
                                        onClick={() => handleDelete(consumer._id)}
                                        title="Delete consumer"
                                    >
                                        <Trash2 size={17} />
                                    </button>
                                </div>
                            </div>

                            <p className="consumer-description">
                                {consumer.description || "No description provided."}
                            </p>

                            <div className="consumer-information">
                                <p>
                                    <strong>Team:</strong> {consumer.team || "N/A"}
                                </p>

                                <p>
                                    <strong>Email:</strong> {consumer.contactEmail || "N/A"}
                                </p>
                            </div>

                            <div className="consumer-endpoints">
                                <h4>
                                    API Dependencies ({consumer.consumedEndpoints?.length || 0})
                                </h4>

                                {consumer.consumedEndpoints?.length > 0 ? (
                                    consumer.consumedEndpoints.map((endpoint, index) => (
                                        <div className="endpoint-item" key={endpoint._id || index}>
                                            <span className={`method-badge ${endpoint.method.toLowerCase()}`}>
                                                {endpoint.method}
                                            </span>

                                            <code>{endpoint.path}</code>
                                        </div>
                                    ))
                                ) : (
                                    <p>No endpoint dependencies registered.</p>
                                )}
                            </div>

                        </div>
                    ))}

                </div>
            )}

            {/* Consumer Form */}

            {showForm && (
                <div className="consumer-modal-overlay">
                    <div className="consumer-modal">

                        <div className="consumer-modal-header">
                            <h2>
                                {editingConsumer ? "Edit Consumer" : "Register Consumer"}
                            </h2>

                            <button
                                className="icon-btn"
                                onClick={resetForm}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <form onSubmit={handleSubmit}>

                            <label>Consumer Name *</label>
                            <input
                                name="name"
                                value={formData.name}
                                onChange={handleChange}
                                required
                                maxLength={100}
                            />

                            <label>Description</label>
                            <textarea
                                name="description"
                                value={formData.description}
                                onChange={handleChange}
                                maxLength={500}
                            />

                            <label>Team</label>
                            <input
                                name="team"
                                value={formData.team}
                                onChange={handleChange}
                            />

                            <label>Contact Email</label>
                            <input
                                type="email"
                                name="contactEmail"
                                value={formData.contactEmail}
                                onChange={handleChange}
                            />

                            <label>Environment</label>
                            <select
                                name="environment"
                                value={formData.environment}
                                onChange={handleChange}
                            >
                                <option value="DEVELOPMENT">Development</option>
                                <option value="STAGING">Staging</option>
                                <option value="PRODUCTION">Production</option>
                            </select>

                            <div className="endpoint-form-heading">
                                <h3>Consumed Endpoints</h3>

                                <button
                                    type="button"
                                    className="secondary-btn"
                                    onClick={addEndpoint}
                                >
                                    <Plus size={15} />
                                    Add Endpoint
                                </button>
                            </div>

                            {formData.consumedEndpoints.map((endpoint, index) => (
                                <div className="endpoint-form-row" key={index}>

                                    <select
                                        value={endpoint.method}
                                        onChange={(e) =>
                                            handleEndpointChange(index, "method", e.target.value)
                                        }
                                    >
                                        {["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD", "TRACE"].map((method) => (
                                            <option key={method} value={method}>
                                                {method}
                                            </option>
                                        ))}
                                    </select>

                                    <input
                                        placeholder="/products"
                                        value={endpoint.path}
                                        onChange={(e) =>
                                            handleEndpointChange(index, "path", e.target.value)
                                        }
                                    />

                                    <button
                                        type="button"
                                        className="icon-btn delete-icon"
                                        onClick={() => removeEndpoint(index)}
                                    >
                                        <Trash2 size={16} />
                                    </button>

                                </div>
                            ))}

                            <div className="consumer-form-actions">
                                <button
                                    type="button"
                                    className="secondary-btn"
                                    onClick={resetForm}
                                >
                                    Cancel
                                </button>

                                <button
                                    type="submit"
                                    className="primary-btn"
                                >
                                    {editingConsumer ? "Save Changes" : "Register Consumer"}
                                </button>
                            </div>

                        </form>
                    </div>
                </div>
            )}

        </div>
    );
}

export default Consumers;