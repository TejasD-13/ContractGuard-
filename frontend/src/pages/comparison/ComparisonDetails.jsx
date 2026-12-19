import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import {
    ArrowLeft,
    GitCompareArrows,
    AlertTriangle,
    CheckCircle,
    Info,
    LoaderCircle,
    FileCode,
    Lightbulb,
RefreshCw,
ChevronDown,
ChevronUp,
Users,
ShieldCheck,
ShieldAlert,
} from "lucide-react";

import { getComparisonById, getMigrationSuggestions, getComparisonImpact } from "../../services/comparisonService.js";

function ComparisonDetails() {
    const { projectId, comparisonId } = useParams();

    const [comparison, setComparison] = useState(null);
    const [loading, setLoading] = useState(true);
    const [migrationReport, setMigrationReport] = useState(null);
    const [migrationLoading, setMigrationLoading] = useState(false);
    const [migrationError, setMigrationError] = useState("");
    const [showMigration, setShowMigration] = useState(false);
    const [error, setError] = useState("");
    const [impactReport, setImpactReport] = useState(null);
    const [impactLoading, setImpactLoading] = useState(false);
    const [impactError, setImpactError] = useState("");
    const [showImpact, setShowImpact] = useState(false);

    useEffect(() => {
        const fetchComparison = async () => {
            try {
                setLoading(true);

                const response = await getComparisonById(
                    projectId,
                    comparisonId
                );

                setComparison(response.comparison);
            } catch (err) {
                setError(
                    err.response?.data?.message ||
                    "Failed to load comparison report."
                );
            } finally {
                setLoading(false);
            }
        };

        fetchComparison();
    }, [projectId, comparisonId]);

    if (loading) {
        return (
            <div className="projects-loading">
                <LoaderCircle size={30} className="spinner" />
                <p>Loading comparison report...</p>
            </div>
        );
    }

    if (error || !comparison) {
        return (
            <div className="projects-error">
                {error || "Comparison report not found."}
            </div>
        );
    }

    const getSeverityIcon = (severity) => {
        switch (severity) {
            case "BREAKING":
                return <AlertTriangle size={18} />;

            case "NON_BREAKING":
                return <CheckCircle size={18} />;

            default:
                return <Info size={18} />;
        }
    };

    const handleMigrationSuggestions = async () => {
    if (migrationReport) {
        setShowMigration(!showMigration);
        return;
    }

    try {
        setMigrationLoading(true);
        setMigrationError("");

        const response = await getMigrationSuggestions(
            projectId,
            comparisonId
        );

        setMigrationReport(response.migrationReport);
        setShowMigration(true);

    } catch (err) {
        setMigrationError(
            err.response?.data?.message ||
            "Failed to generate migration suggestions."
        );
    } finally {
        setMigrationLoading(false);
    }
};

   const handleAnalyzeImpact = async () => {
  if (showImpact) {
    setShowImpact(false);
    return;
  }

  setImpactLoading(true);
  setImpactError("");

  try {
    const response = await getComparisonImpact(
      projectId,
      comparisonId
    );

    setImpactReport(response.impactReport);
    setShowImpact(true);
  } catch (error) {
    setImpactError(
      error.response?.data?.message ||
      "Failed to analyze consumer impact"
    );
  } finally {
    setImpactLoading(false);
  }

};

    return (
        <div className="comparison-details-page">

            <Link
                to="/comparisons"
                className="back-link"
            >
                <ArrowLeft size={17} />
                Back to Comparisons
            </Link>

            <div className="comparison-details-header">

                <div>
                    <p className="page-eyebrow">
                        COMPARISON REPORT
                    </p>

                    <h1>
                        {comparison.oldVersion} → {comparison.newVersion}
                    </h1>

                    <p className="page-description">
                        Detailed analysis of API changes between specification versions.
                    </p>
                </div>

                <span className={`compatibility-badge ${comparison.compatibility?.toLowerCase()}`}>
                    {comparison.compatibility}
                </span>

            </div>

            <div className="comparison-overview-grid">

                <div className="comparison-overview-card">
                    <GitCompareArrows size={22} />
                    <h3>{comparison.totalChanges}</h3>
                    <p>Total Changes</p>
                </div>

                <div className="comparison-overview-card breaking-card">
                    <AlertTriangle size={22} />
                    <h3>{comparison.summary?.breaking || 0}</h3>
                    <p>Breaking Changes</p>
                </div>

                <div className="comparison-overview-card nonbreaking-card">
                    <CheckCircle size={22} />
                    <h3>{comparison.summary?.nonBreaking || 0}</h3>
                    <p>Non-Breaking Changes</p>
                </div>

                <div className="comparison-overview-card potential-card">
                    <Info size={22} />
                    <h3>{comparison.summary?.potentiallyBreaking || 0}</h3>
                    <p>Potentially Breaking</p>
                </div>

            </div>

            <div className="comparison-changes-section">

                <div className="section-heading">
                    <div>
                        <h2>Detected Changes</h2>
                        <p>
                            Review each change detected by the comparison engine.
                        </p>
                    </div>

                    <span className="spec-count">
                        {comparison.changes?.length || 0} Changes
                    </span>
                </div>

                {!comparison.changes?.length ? (

                    <div className="projects-empty">
                        <FileCode size={32} />
                        <h2>No Changes Detected</h2>
                        <p>The two API specifications are identical.</p>
                    </div>

                ) : (

                    <div className="comparison-changes-list">

                        {comparison.changes.map((change, index) => (

                            <div
                                className={`comparison-change-card ${change.severity?.toLowerCase()}`}
                                key={`${change.type}-${change.path}-${index}`}
                            >

                                <div className="change-card-top">

                                    <div className="change-type">
                                        {getSeverityIcon(change.severity)}

                                        <span>
                                            {change.type.replaceAll("_", " ")}
                                        </span>
                                    </div>

                                    <span className={`severity-badge ${change.severity?.toLowerCase()}`}>
                                        {change.severity.replaceAll("_", " ")}
                                    </span>

                                </div>

                                <p className="change-message">
                                    {change.message}
                                </p>

                                <div className="change-metadata">

                                    <div>
                                        <span>Endpoint</span>
                                        <strong>{change.path || "N/A"}</strong>
                                    </div>

                                    <div>
                                        <span>HTTP Method</span>
                                        <strong>
                                            {change.method || "All / N/A"}
                                        </strong>
                                    </div>

                                    <div>
                                        <span>Change Type</span>
                                        <strong>{change.type}</strong>
                                    </div>

                                </div>

                            </div>

                        ))}

                    </div>

                )}

                <div className="migration-section">

                <div className="migration-header">

                    <div className="migration-title">
                        <div className="migration-icon">
                            <Lightbulb size={23} />
                        </div>

                        <div>
                            <h2>Migration Suggestions</h2>
                            <p>
                                Recommended actions to resolve detected API changes.
                            </p>
                        </div>
                    </div>

                    <button
                        className="secondary-btn"
                        onClick={handleMigrationSuggestions}
                        disabled={migrationLoading}
                    >
                        {migrationLoading ? (
                            <>
                                <RefreshCw size={17} className="spinner" />
                                Generating...
                            </>
                        ) : (
                            <>
                                {migrationReport ? "Toggle Suggestions" : "Generate Suggestions"}

                                {showMigration ? (
                                    <ChevronUp size={17} />
                                ) : (
                                    <ChevronDown size={17} />
                                )}
                            </>
                        )}
                    </button>

                </div>

                {migrationError && (
                    <div className="projects-error">
                        {migrationError}
                    </div>
                )}

                {showMigration && migrationReport && (

                    <div className="migration-content">

                        <div className="migration-stats">

                            <div>
                                <h3>{migrationReport.totalSuggestions}</h3>
                                <p>Suggestions Generated</p>
                            </div>

                            <div>
                                <h3>{migrationReport.totalUnsupportedChanges}</h3>
                                <p>Unsupported Changes</p>
                            </div>

                        </div>

                        {migrationReport.suggestions?.length > 0 ? (

                            <div className="migration-list">

                                <h3>Recommended Actions</h3>

                                {migrationReport.suggestions.map((suggestion, index) => (

                                    <div
                                        className="migration-card"
                                        key={index}
                                    >

                                        <div className="migration-card-heading">
                                            <Lightbulb size={18} />

                                            <strong>
                                                {suggestion.changeType?.replaceAll("_", " ") ||
                                                    suggestion.type?.replaceAll("_", " ") ||
                                                    "Migration suggestion"}
                                            </strong>
                                        </div>

                                        <p>
                                            {suggestion.path || "Affected API"}
                                        </p>

                                        <p>
                                            {suggestion.suggestion ||
                                                suggestion.recommendation ||
                                                suggestion.message ||
                                                "Review this change and update dependent clients accordingly."}
                                        </p>

                                    </div>

                                ))}

                            </div>

                        ) : (
                            <p>No migration suggestions are available.</p>
                        )}

                        {migrationReport.unsupportedChanges?.length > 0 && (

                            <div className="unsupported-changes">

                                <h3>Changes Requiring Manual Review</h3>

                                {migrationReport.unsupportedChanges.map((change, index) => (

                                    <div className="unsupported-card" key={index}>
                                        <strong>
                                            {change.type || change.changeType || "Unsupported change"}
                                        </strong>

                                        <p>
                                            {change.message || change.path || "Manual investigation required."}
                                        </p>
                                    </div>

                                ))}

                            </div>

                        )}

                    </div>

                )}

                </div>

                <section className="impact-section">
                    <div className="section-heading">
                        <div>
                        <h2>Consumer Impact Analysis</h2>
                        <p>
                            Understand how this API change affects registered consumers.
                        </p>
                        </div>

                        <button
                        className="primary-btn"
                        onClick={handleAnalyzeImpact}
                        disabled={impactLoading}
                        >
                        <Users size={16} />

                        {impactLoading
                            ? "Analyzing..."
                            : showImpact
                            ? "Hide Impact"
                            : "Analyze Consumer Impact"}
                        </button>
                    </div>

                    {impactError && (
                        <p className="error-message">{impactError}</p>
                    )}

                    {showImpact && impactReport && (
                        <>
                        <div className="impact-stats">
                            <div className="impact-stat-card">
                            <Users size={22} />
                            <span>Total Consumers</span>
                            <h3>{impactReport.totalConsumers}</h3>
                            </div>

                            <div className="impact-stat-card">
                            <ShieldAlert size={22} />
                            <span>Affected Consumers</span>
                            <h3>{impactReport.affectedConsumers}</h3>
                            </div>

                            <div className="impact-stat-card">
                            <ShieldCheck size={22} />
                            <span>Unaffected Consumers</span>
                            <h3>{impactReport.unaffectedConsumers}</h3>
                            </div>
                        </div>

                        <div className="impact-results">
                            <h3>Consumer Impact Details</h3>

                            {impactReport.impacts.length === 0 ? (
                            <div className="impact-empty">
                                <ShieldCheck size={32} />
                                <h4>No affected consumers</h4>
                                <p>
                                None of the registered consumers are affected
                                by this API change.
                                </p>
                            </div>
                            ) : (
                            <div className="impact-list">
                                {impactReport.impacts.map((impact, index) => (
                                <div className="impact-item" key={index}>
                                    <h4>
                                    {impact.consumerName || "Registered Consumer"}
                                    </h4>

                                    <pre>
                                    {JSON.stringify(impact, null, 2)}
                                    </pre>
                                </div>
                                ))}
                            </div>
                            )}
                        </div>
                        </>
                    )}
                    </section>
            </div>

        </div>
    );
}

export default ComparisonDetails;