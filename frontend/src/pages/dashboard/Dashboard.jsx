import { useEffect, useState } from "react";

import {
    FolderKanban,
    FileCode,
    GitCompareArrows,
    AlertTriangle,
    Plus,
    ArrowUpRight,
    ArrowRight,
    CheckCircle2,
    Clock
} from "lucide-react";

import { Link } from "react-router-dom";

import { getProjects } from "../../services/projectServices";
import { getSpecifications } from "../../services/specificationService";
import { getComparisonHistory } from "../../services/comparisonService";

function Dashboard() {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const [projects, setProjects] = useState([]);
    const [recentComparisons, setRecentComparisons] = useState([]);

    const [stats, setStats] = useState({
        totalProjects: 0,
        totalSpecifications: 0,
        totalComparisons: 0,
        breakingChanges: 0
    });

    useEffect(() => {
        const loadDashboard = async () => {
            try {
                setLoading(true);
                setError("");

                const projectResponse = await getProjects();
                const projectList = projectResponse.projects || [];

                setProjects(
                    [...projectList]
                        .sort(
                            (a, b) =>
                                new Date(b.createdAt) - new Date(a.createdAt)
                        )
                        .slice(0, 5)
                );

                const projectData = await Promise.all(
                    projectList.map(async (project) => {
                        try {
                            const [specResponse, historyResponse] =
                                await Promise.all([
                                    getSpecifications(project._id),
                                    getComparisonHistory(project._id, 1, 10)
                                ]);

                            return {
                                specifications: specResponse.count || 0,
                                totalComparisons: historyResponse.total || 0,
                                comparisons: historyResponse.comparisons || []
                            };
                        } catch (err) {
                            console.error(
                                `Dashboard data failed for project ${project._id}:`,
                                err
                            );

                            return {
                                specifications: 0,
                                totalComparisons: 0,
                                comparisons: []
                            };
                        }
                    })
                );

                const totalSpecifications = projectData.reduce(
                    (total, item) => total + item.specifications,
                    0
                );

                const totalComparisons = projectData.reduce(
                    (total, item) => total + item.totalComparisons,
                    0
                );

                const breakingChanges = projectData.reduce(
                    (total, item) =>
                        total +
                        item.comparisons.reduce(
                            (count, comparison) =>
                                count + (comparison.summary?.breaking || 0),
                            0
                        ),
                    0
                );

                const comparisonList = projectData
                    .flatMap((item) => item.comparisons)
                    .sort(
                        (a, b) =>
                            new Date(b.createdAt) - new Date(a.createdAt)
                    )
                    .slice(0, 5);

                setRecentComparisons(comparisonList);

                setStats({
                    totalProjects: projectList.length,
                    totalSpecifications,
                    totalComparisons,
                    breakingChanges
                });
            } catch (err) {
                console.error("Dashboard loading error:", err);
                setError("Unable to load dashboard data.");
            } finally {
                setLoading(false);
            }
        };

        loadDashboard();
    }, []);

    const statCards = [
        {
            title: "Total Projects",
            value: stats.totalProjects,
            description: "Manage your API projects",
            icon: FolderKanban,
            color: "blue"
        },
        {
            title: "Specifications",
            value: stats.totalSpecifications,
            description: "Uploaded API versions",
            icon: FileCode,
            color: "purple"
        },
        {
            title: "Comparisons",
            value: stats.totalComparisons,
            description: "Total API comparisons",
            icon: GitCompareArrows,
            color: "green"
        },
        {
            title: "Breaking Changes",
            value: stats.breakingChanges,
            description: "Across the latest 10 comparisons per project",
            icon: AlertTriangle,
            color: "orange"
        }
    ];

    return (
        <div className="dashboard-page">

            <div className="page-heading">
                <div>
                    <p className="page-eyebrow">WORKSPACE OVERVIEW</p>
                    <h1>Dashboard</h1>
                    <p className="page-description">
                        Monitor your API contracts and compatibility.
                    </p>
                </div>

                <Link to="/projects" className="primary-btn">
                    <Plus size={18} />
                    New Project
                </Link>
            </div>

            {error && (
                <div className="error-message">
                    {error}
                </div>
            )}

            {/* Statistics */}

            <div className="stats-grid">
                {statCards.map((stat) => {
                    const Icon = stat.icon;

                    return (
                        <div className="stat-card" key={stat.title}>
                            <div className="stat-card-top">
                                <div className={`stat-icon ${stat.color}`}>
                                    <Icon size={22} />
                                </div>

                                <ArrowUpRight
                                    size={18}
                                    className="stat-arrow"
                                />
                            </div>

                            <h2>
                                {loading ? "..." : stat.value}
                            </h2>

                            <h3>{stat.title}</h3>
                            <p>{stat.description}</p>
                        </div>
                    );
                })}
            </div>

            {/* Main Dashboard Content */}

            <div className="dashboard-grid">

                {/* Recent Projects */}

                <section className="dashboard-panel projects-panel">
                    <div className="panel-heading">
                        <div>
                            <h2>Recent Projects</h2>
                            <p>Your recently created API projects</p>
                        </div>

                        <Link to="/projects" className="text-link">
                            View all <ArrowRight size={16} />
                        </Link>
                    </div>

                    {loading ? (
                        <p>Loading projects...</p>
                    ) : projects.length === 0 ? (
                        <div className="empty-state">
                            <div className="empty-icon">
                                <FolderKanban size={30} />
                            </div>

                            <h3>No projects yet</h3>

                            <p>
                                Create your first project to start managing
                                API specifications.
                            </p>

                            <Link to="/projects" className="primary-btn">
                                <Plus size={17} />
                                Create Project
                            </Link>
                        </div>
                    ) : (
                        <div className="dashboard-list">
                            {projects.map((project) => (
                                <Link
                                    to={`/projects/${project._id}`}
                                    className="dashboard-list-item"
                                    key={project._id}
                                >
                                    <div className="dashboard-item-icon">
                                        <FolderKanban size={20} />
                                    </div>

                                    <div className="dashboard-item-info">
                                        <h3>{project.name}</h3>
                                        <p>
                                            {project.description ||
                                                "No description provided"}
                                        </p>
                                    </div>

                                    <ArrowRight size={18} />
                                </Link>
                            ))}
                        </div>
                    )}
                </section>

                {/* Recent Comparison Activity */}

                <section className="dashboard-panel activity-panel">
                    <div className="panel-heading">
                        <div>
                            <h2>Recent Comparisons</h2>
                            <p>Latest API compatibility checks</p>
                        </div>

                        <Link to="/history" className="text-link">
                            History <ArrowRight size={16} />
                        </Link>
                    </div>

                    {loading ? (
                        <p>Loading comparisons...</p>
                    ) : recentComparisons.length === 0 ? (
                        <div className="health-empty">
                            <div className="health-icon">
                                <CheckCircle2 size={30} />
                            </div>

                            <h3>Ready to analyze</h3>

                            <p>
                                Your comparison activity will appear here
                                after your first API comparison.
                            </p>
                        </div>
                    ) : (
                        <div className="dashboard-list">
                            {recentComparisons.map((comparison) => (
                                <div
                                    className="dashboard-list-item"
                                    key={comparison._id}
                                >
                                    <div className="dashboard-item-icon">
                                        <GitCompareArrows size={20} />
                                    </div>

                                    <div className="dashboard-item-info">
                                        <h3>
                                            {comparison.oldVersion} →{" "}
                                            {comparison.newVersion}
                                        </h3>

                                        <p>
                                            {comparison.compatibility}
                                        </p>

                                        <small>
                                            <Clock size={12} />{" "}
                                            {new Date(
                                                comparison.createdAt
                                            ).toLocaleDateString()}
                                        </small>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

            </div>

            {/* Getting Started */}

            <section className="dashboard-panel getting-started">
                <div className="panel-heading">
                    <div>
                        <h2>Getting Started</h2>
                        <p>Follow these steps to use ContractGuard.</p>
                    </div>
                </div>

                <div className="getting-started-grid">

                    <div className="getting-started-item">
                        <div className="step-icon">
                            <FolderKanban size={21} />
                        </div>

                        <div>
                            <h3>Create a project</h3>
                            <p>Organize your APIs into projects.</p>
                        </div>
                    </div>

                    <div className="getting-started-item">
                        <div className="step-icon">
                            <FileCode size={21} />
                        </div>

                        <div>
                            <h3>Upload specification</h3>
                            <p>Upload your OpenAPI JSON or YAML file.</p>
                        </div>
                    </div>

                    <div className="getting-started-item">
                        <div className="step-icon">
                            <GitCompareArrows size={21} />
                        </div>

                        <div>
                            <h3>Compare versions</h3>
                            <p>Identify breaking API changes.</p>
                        </div>
                    </div>

                </div>
            </section>

        </div>
    );
}

export default Dashboard;