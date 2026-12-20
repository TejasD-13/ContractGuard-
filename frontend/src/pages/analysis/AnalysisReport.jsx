import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
    AlertTriangle,
    ArrowLeft,
    ArrowRight,
    CheckCircle2,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    FileCode,
    Info,
    Lightbulb,
    LoaderCircle,
    StopCircle,
    Users,
    XCircle
} from "lucide-react";

import {
    cancelAnalysis,
    getAnalysisById,
    getAnalysisFindings
} from "../../services/analysisService";

const TERMINAL_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const RECORD_KINDS = [
    "ALL",
    "CORRELATION",
    "EXPLICIT_ROOT_CANDIDATE",
    "UNRESOLVED_REFERENCE",
    "OUT_OF_SCOPE_CHANGE",
    "UNMATCHED_CHANGE"
];
const CONFIDENCE_LEVELS = ["ALL", "HIGH", "MEDIUM", "LOW"];
const SEVERITY_LEVELS = ["ALL", "BREAKING", "POTENTIALLY_BREAKING", "NON_BREAKING"];

const BREAKDOWN_METRICS = [
    {
        key: "confirmedStructuralMatches",
        label: "Confirmed Structural Matches",
        description: "High-confidence endpoint match + directly traced response property read."
    },
    {
        key: "likelyImpacts",
        label: "Likely Breaking Reads",
        description: "Medium-confidence endpoint or property match on a breaking change."
    },
    {
        key: "potentiallyBreakingImpacts",
        label: "Potentially Breaking Reads",
        description: "Matched code read on a potentially breaking change (e.g., property became optional)."
    },
    {
        key: "ambiguousMatches",
        label: "Ambiguous Candidates",
        description: "Low-confidence or multi-branch/dynamic matches requiring manual verification."
    },
    {
        key: "writeOnlyReferences",
        label: "Write-Only References",
        description: "Property mutations/writes rather than response reads."
    },
    {
        key: "endpointOnlyMatches",
        label: "Endpoint-Only Impacts",
        description: "API callsite matched, but no statically linked property read was traced (e.g., across React state)."
    },
    {
        key: "explicitRootCandidates",
        label: "Explicit-Root Candidates",
        description: "Property references matched via caller-supplied roots."
    },
    {
        key: "unresolvedReferences",
        label: "Unresolved References",
        description: "Property references whose originating API call could not be resolved."
    },
    {
        key: "outOfScopeChanges",
        label: "Out-of-Scope (Request/Param)",
        description: "Request body or parameter changes not correlated against response-body reads."
    }
];

const formatSeverityLabel = (severity) => {
    if (severity === "BREAKING") {
        return "Breaking";
    }
    if (severity === "POTENTIALLY_BREAKING") {
        return "Potentially Breaking";
    }
    if (severity === "NON_BREAKING") {
        return "Non-Breaking";
    }
    return severity || "Unknown";
};

const buildExecutiveNarrative = ({ summary, affectedEndpoints, suggestions }) => {
    const breaking = summary.breakingChanges ?? 0;
    const potentiallyBreaking = summary.potentiallyBreakingChanges ?? 0;
    const totalRefs = summary.affectedCodeReferences ?? summary.totalCorrelations ?? 0;
    const totalFiles = summary.totalAffectedFiles ?? 0;

    if (breaking === 0 && potentiallyBreaking === 0) {
        return "No breaking or potentially breaking API changes were detected between the selected specifications.";
    }

    const parts = [];
    if (breaking > 0) {
        parts.push(`${breaking} breaking change${breaking === 1 ? "" : "s"} detected.`);
    } else {
        parts.push(
            `${potentiallyBreaking} potentially breaking change${potentiallyBreaking === 1 ? "" : "s"} detected.`
        );
    }

    const epLabels = affectedEndpoints
        .slice(0, 2)
        .map((ep) => `${ep.method ? `${ep.method} ` : ""}${ep.endpoint}`);
    const propLabels = [];
    for (const s of suggestions) {
        const label = s.property || s.propertyPath;
        if (label && !propLabels.includes(label)) {
            propLabels.push(label);
        }
    }

    if (propLabels.length > 0 && epLabels.length > 0) {
        const listedProps = propLabels.slice(0, 3).map((p) => `'${p}'`).join(", ");
        parts.push(
            `The proposed API updates ${listedProps} on ${epLabels.join(", ")}.`
        );
    } else if (epLabels.length > 0) {
        parts.push(`Affected endpoint${epLabels.length === 1 ? "" : "s"}: ${epLabels.join(", ")}.`);
    }

    if (totalRefs > 0) {
        parts.push(
            `ContractGuard identified ${totalRefs} impacted source-code reference${totalRefs === 1 ? "" : "s"} across ${totalFiles} file${totalFiles === 1 ? "" : "s"}.`
        );
    } else {
        parts.push("No matching source-code API callsites were identified in the analyzed files.");
    }

    return parts.join(" ");
};

const buildApiChangeRows = ({ suggestions, unsupportedChanges, findings }) => {
    const rowsByKey = new Map();

    const addRow = (row) => {
        const key = row.changeId || `${row.changeType}::${row.endpoint}::${row.method}::${row.previousValue}`;
        if (!rowsByKey.has(key)) {
            rowsByKey.set(key, row);
        }
    };

    for (const s of suggestions) {
        const prevLabel = s.property || s.propertyPath || s.parameter || s.changeType;
        let nextLabel = "Modified";
        let kind = "modified";

        if (s.renameCandidate?.property || s.renameCandidate?.propertyPath) {
            nextLabel = s.renameCandidate.property || s.renameCandidate.propertyPath;
            kind = "renamed";
        } else if (String(s.changeType || "").includes("REMOVED")) {
            nextLabel = "Removed";
            kind = "removed";
        } else if (String(s.changeType || "").includes("OPTIONAL")) {
            nextLabel = "Optional";
        } else if (String(s.changeType || "").includes("REQUIRED")) {
            nextLabel = "Required";
        }

        addRow({
            changeId: s.changeId,
            changeType: s.changeType,
            endpoint: s.path || "/",
            method: s.method || "ANY",
            previousValue: prevLabel,
            proposedValue: nextLabel,
            kind,
            severity: s.severity || "BREAKING"
        });
    }

    for (const u of unsupportedChanges) {
        addRow({
            changeId: u.changeId,
            changeType: u.type,
            endpoint: u.path || "/",
            method: u.method || "ANY",
            previousValue: u.propertyPath || u.type,
            proposedValue: u.message || "Changed",
            kind: "modified",
            severity: u.severity || "POTENTIALLY_BREAKING"
        });
    }

    for (const f of findings) {
        if (f.recordKind !== "CORRELATION" && f.recordKind !== "OUT_OF_SCOPE_CHANGE") {
            continue;
        }
        const rename = f.payload?.renameCandidate;
        const prevLabel = f.propertyPath || f.changeType || "Endpoint";
        let nextLabel = "Changed";
        let kind = "modified";

        if (rename?.property || rename?.propertyPath) {
            nextLabel = rename.property || rename.propertyPath;
            kind = "renamed";
        } else if (String(f.changeType || "").includes("REMOVED")) {
            nextLabel = "Removed";
            kind = "removed";
        }

        addRow({
            changeId: f.changeId,
            changeType: f.changeType,
            endpoint: f.endpoint || "/",
            method: f.method || "ANY",
            previousValue: prevLabel,
            proposedValue: nextLabel,
            kind,
            severity: f.severity || "BREAKING"
        });
    }

    return Array.from(rowsByKey.values());
};

const groupSourceFindingsByFile = (findings) => {
    const groups = new Map();

    for (const f of findings) {
        if (!f.filePath) {
            continue;
        }
        if (!groups.has(f.filePath)) {
            groups.set(f.filePath, []);
        }
        groups.get(f.filePath).push(f);
    }

    return Array.from(groups.entries()).map(([filePath, items]) => ({
        filePath,
        items
    }));
};

function AnalysisReport() {
    const { projectId, analysisId } = useParams();

    const [run, setRun] = useState(null);
    const [findings, setFindings] = useState([]);
    const [findingsTotal, setFindingsTotal] = useState(0);
    const [findingsPage, setFindingsPage] = useState(1);
    const [findingsTotalPages, setFindingsTotalPages] = useState(1);

    const [recordKind, setRecordKind] = useState("ALL");
    const [confidence, setConfidence] = useState("ALL");
    const [severity, setSeverity] = useState("ALL");
    const [filePathFilter, setFilePathFilter] = useState("");

    const [loading, setLoading] = useState(true);
    const [findingsLoading, setFindingsLoading] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    const [technicalOpen, setTechnicalOpen] = useState(false);
    const [error, setError] = useState("");

    const fetchRun = async () => {
        try {
            const res = await getAnalysisById(projectId, analysisId);
            setRun(res.data);
            return res.data;
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load analysis report."
            );
            return null;
        } finally {
            setLoading(false);
        }
    };

    const fetchFindings = async (page = findingsPage) => {
        try {
            setFindingsLoading(true);
            const params = { page, limit: 15 };
            if (recordKind !== "ALL") params.recordKind = recordKind;
            if (confidence !== "ALL") params.confidence = confidence;
            if (severity !== "ALL") params.severity = severity;
            if (filePathFilter.trim()) params.filePath = filePathFilter.trim();

            const res = await getAnalysisFindings(projectId, analysisId, params);
            setFindings(res.data || []);
            setFindingsTotal(res.total || 0);
            setFindingsPage(res.page || page);
            setFindingsTotalPages(Math.max(1, res.totalPages || 1));
        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Failed to load analysis findings."
            );
        } finally {
            setFindingsLoading(false);
        }
    };

    useEffect(() => {
        let timerId = null;
        let cancelled = false;

        const init = async () => {
            setLoading(true);
            const current = await fetchRun();
            if (cancelled || !current) {
                return;
            }
            if (!TERMINAL_STATUSES.has(current.status)) {
                timerId = setInterval(async () => {
                    const updated = await fetchRun();
                    if (updated && TERMINAL_STATUSES.has(updated.status)) {
                        clearInterval(timerId);
                        timerId = null;
                    }
                }, 2500);
            }
        };

        init();

        return () => {
            cancelled = true;
            if (timerId) {
                clearInterval(timerId);
            }
        };
    }, [projectId, analysisId]);

    useEffect(() => {
        if (run?.status === "COMPLETED") {
            fetchFindings(findingsPage);
        }
    }, [run?.status, findingsPage, recordKind, confidence, severity, filePathFilter]);

    const handleCancel = async () => {
        try {
            setCancelling(true);
            setError("");
            await cancelAnalysis(projectId, analysisId);
            await fetchRun();
        } catch (err) {
            setError(err.response?.data?.message || "Failed to cancel analysis.");
        } finally {
            setCancelling(false);
        }
    };

    if (loading) {
        return (
            <div className="projects-loading">
                <LoaderCircle size={30} className="spinner" />
                <p>Loading analysis report...</p>
            </div>
        );
    }

    if (!run) {
        return (
            <div className="projects-error">
                {error || "Analysis report not found."}
            </div>
        );
    }

    const isRunning = run.status === "PENDING" || run.status === "PROCESSING";
    const summary = run.summary || {};
    const report = run.unifiedReport || {};
    const codeImpact = report.codeImpact || {};
    const affectedEndpoints = report.affectedEndpoints || [];
    const consumerImpact = report.consumerImpact || {};
    const migrationPlan = report.migrationPlan || {};
    const suggestions = migrationPlan.suggestions || [];
    const unsupportedChanges = migrationPlan.unsupportedChanges || [];
    const byConfidence = summary.byConfidence || {};

    const narrative = buildExecutiveNarrative({
        summary,
        affectedEndpoints,
        suggestions
    });
    const apiChangeRows = buildApiChangeRows({
        suggestions,
        unsupportedChanges,
        findings
    });
    const groupedSourceFiles = groupSourceFindingsByFile(findings);

    return (
        <div className="comparison-details-page">
            <Link to={`/projects/${projectId}/analyses`} className="back-link">
                <ArrowLeft size={17} />
                Back to Project Analyses
            </Link>

            {error && <div className="projects-error">{error}</div>}

            <div className="comparison-details-header">
                <div>
                    <p className="page-eyebrow">PRE-CHANGE IMPACT REPORT</p>
                    <h1>
                        {run.oldVersion} → {run.newVersion}
                    </h1>
                    <p className="page-description">
                        Source: {run.sourceLabel || "Archive"}{" "}
                        {run.sourceVersion ? `(${run.sourceVersion})` : ""} •{" "}
                        {run.durationMs !== null && run.durationMs !== undefined
                            ? `Completed in ${run.durationMs} ms`
                            : `Started ${new Date(run.createdAt).toLocaleString()}`}
                    </p>
                </div>

                <div className="analysis-report-badges">
                    <span className={`analysis-status-pill ${run.status?.toLowerCase()}`}>
                        {run.status}
                    </span>
                    {summary.compatibility && (
                        <span className={`compatibility-badge ${summary.compatibility.toLowerCase()}`}>
                            {summary.compatibility}
                        </span>
                    )}
                    {isRunning && (
                        <button
                            type="button"
                            className="danger-btn"
                            disabled={cancelling}
                            onClick={handleCancel}
                        >
                            <StopCircle size={16} />
                            {cancelling ? "Cancelling..." : "Cancel Analysis"}
                        </button>
                    )}
                </div>
            </div>

            {isRunning && (
                <div className="analysis-polling-banner">
                    <LoaderCircle size={20} className="spinner" />
                    <div>
                        <strong>Analysis is {run.status}</strong>
                        <p>
                            Extracting archive, parsing JS/TS ASTs, comparing OpenAPI specs, and synthesizing impact report. Checking automatically...
                        </p>
                    </div>
                </div>
            )}

            {(run.status === "FAILED" || run.status === "CANCELLED") && (
                <div className="analysis-failure-panel">
                    <XCircle size={22} />
                    <div>
                        <h3>
                            Analysis {run.status === "CANCELLED" ? "Cancelled" : "Failed"}
                            {run.failure?.code ? ` (${run.failure.code})` : ""}
                        </h3>
                        <p>{run.failure?.message || "The analysis run did not complete."}</p>
                        {run.failure?.stage && <small>Stage: {run.failure.stage}</small>}
                    </div>
                </div>
            )}

            {run.status === "COMPLETED" && (
                <>
                    {/* 1. EXECUTIVE SUMMARY */}
                    <div className="dashboard-panel analysis-exec-summary">
                        <div className="panel-heading">
                            <div>
                                <h2>Executive Summary</h2>
                                <p className="analysis-exec-narrative">{narrative}</p>
                            </div>
                        </div>

                        <div className="analysis-kpi-grid analysis-kpi-grid-4">
                            <div className="analysis-kpi-card breaking">
                                <span>Breaking Changes</span>
                                <strong>{summary.breakingChanges ?? 0}</strong>
                            </div>
                            <div className="analysis-kpi-card">
                                <span>Affected Endpoints</span>
                                <strong>{summary.affectedEndpointsCount ?? affectedEndpoints.length}</strong>
                            </div>
                            <div className="analysis-kpi-card">
                                <span>Affected Files</span>
                                <strong>{summary.totalAffectedFiles ?? 0}</strong>
                            </div>
                            <div className="analysis-kpi-card">
                                <span>Code References</span>
                                <strong>{summary.affectedCodeReferences ?? summary.totalCorrelations ?? 0}</strong>
                            </div>
                        </div>
                    </div>

                    {/* 2. WHAT CHANGED? */}
                    <div className="dashboard-panel">
                        <div className="panel-heading">
                            <div>
                                <h2>What Changed?</h2>
                                <p>
                                    Side-by-side comparison of changed API contract elements ({summary.totalChanges ?? 0} total change{(summary.totalChanges ?? 0) === 1 ? "" : "s"})
                                </p>
                            </div>
                        </div>

                        {apiChangeRows.length === 0 ? (
                            <p className="page-description">
                                No breaking or potentially breaking API contract changes detected.
                            </p>
                        ) : (
                            <div className="analysis-table-wrap">
                                <table className="analysis-table">
                                    <thead>
                                        <tr>
                                            <th>Endpoint</th>
                                            <th>Previous Version</th>
                                            <th>Proposed Version</th>
                                            <th>Impact</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {apiChangeRows.map((row, idx) => (
                                            <tr key={row.changeId || `chg-${idx}`}>
                                                <td>
                                                    <span className="method-badge">{row.method}</span>{" "}
                                                    <code>{row.endpoint}</code>
                                                </td>
                                                <td>
                                                    <code>{row.previousValue}</code>
                                                </td>
                                                <td>
                                                    {row.kind === "renamed" ? (
                                                        <span className="analysis-diff-badge renamed">
                                                            <code>{row.proposedValue}</code> (Renamed)
                                                        </span>
                                                    ) : row.kind === "removed" ? (
                                                        <span className="analysis-diff-badge removed">
                                                            Removed
                                                        </span>
                                                    ) : (
                                                        <code>{row.proposedValue}</code>
                                                    )}
                                                </td>
                                                <td>
                                                    <span className={`severity-badge ${row.severity.toLowerCase()}`}>
                                                        {formatSeverityLabel(row.severity)}
                                                    </span>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>

                    {/* 3. AFFECTED SOURCE CODE */}
                    <div className="dashboard-panel">
                        <div className="panel-heading">
                            <div>
                                <h2>Affected Source Code</h2>
                                <p>
                                    Source files and locations referencing changed API contracts
                                </p>
                            </div>
                        </div>

                        {groupedSourceFiles.length === 0 ? (
                            (run.affectedFiles || []).length > 0 ? (
                                <ul className="analysis-file-list">
                                    {run.affectedFiles.map((file) => (
                                        <li key={file}>
                                            <FileCode size={15} />
                                            <code>{file}</code>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="page-description">
                                    No source-code references matched the changed endpoints.
                                </p>
                            )
                        ) : (
                            <div className="analysis-source-groups">
                                {groupedSourceFiles.map((group) => (
                                    <div key={group.filePath} className="analysis-file-group">
                                        <div className="analysis-file-group-header">
                                            <div className="analysis-subcard-title">
                                                <FileCode size={16} />
                                                <code>{group.filePath}</code>
                                            </div>
                                            <span className="analysis-class-pill">
                                                {group.items.length} reference{group.items.length === 1 ? "" : "s"}
                                            </span>
                                        </div>

                                        <div className="analysis-file-refs">
                                            {group.items.map((item, idx) => {
                                                const loc = item.payload?.refLocation || item.payload?.callLocation;
                                                const locKind = item.payload?.refLocation
                                                    ? "Property Reference"
                                                    : "API Callsite";
                                                const reasons = item.payload?.confidenceReasons || [];
                                                const snippet =
                                                    item.payload?.matchedPropertyRef?.snippet ||
                                                    item.payload?.snippet ||
                                                    null;
                                                const rename = item.payload?.renameCandidate;

                                                return (
                                                    <div key={item._id || `${group.filePath}-${idx}`} className="analysis-ref-row">
                                                        <div className="analysis-ref-header">
                                                            <div className="analysis-finding-badges">
                                                                <span className="method-badge">{item.method || "ANY"}</span>
                                                                <code>{item.endpoint || "/"}</code>
                                                                {item.propertyPath && (
                                                                    <>
                                                                        <ArrowRight size={13} />
                                                                        <code className="analysis-prop-highlight">{item.propertyPath}</code>
                                                                    </>
                                                                )}
                                                                {rename?.property && (
                                                                    <span className="analysis-diff-badge renamed">
                                                                        Renamed → {rename.property}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="analysis-finding-badges">
                                                                {item.severity && (
                                                                    <span className={`severity-badge ${item.severity.toLowerCase()}`}>
                                                                        {formatSeverityLabel(item.severity)}
                                                                    </span>
                                                                )}
                                                                {item.confidence && (
                                                                    <span className={`confidence-pill ${item.confidence.toLowerCase()}`}>
                                                                        {item.confidence} confidence
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>

                                                        <div className="analysis-ref-meta">
                                                            <span>
                                                                <strong>{locKind}:</strong>{" "}
                                                                {loc?.startLine
                                                                    ? `Line ${loc.startLine}, Column ${loc.startColumn}`
                                                                    : "Location unavailable"}
                                                            </span>
                                                            {reasons.length > 0 && (
                                                                <span>
                                                                    <strong>Why:</strong> {reasons.join(" • ")}
                                                                </span>
                                                            )}
                                                        </div>

                                                        {snippet && (
                                                            <pre className="analysis-code-snippet">
                                                                <code>{snippet}</code>
                                                            </pre>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* 4. RECOMMENDED ACTIONS */}
                    <div className="dashboard-panel">
                        <div className="panel-heading">
                            <div>
                                <h2>Recommended Actions</h2>
                                <p>
                                    Actionable steps derived from detected API changes and matched source locations
                                </p>
                            </div>
                        </div>

                        {suggestions.length === 0 && unsupportedChanges.length === 0 ? (
                            <div className="consumers-empty">
                                <CheckCircle2 size={24} />
                                <p>No migration actions required for this change set.</p>
                            </div>
                        ) : (
                            <div className="analysis-migration-list">
                                {suggestions.map((s, idx) => {
                                    const targetProp = s.property || s.propertyPath;
                                    const renamedTo =
                                        s.renameCandidate?.property || s.renameCandidate?.propertyPath;
                                    const uniqueLocations = [];
                                    const seenLoc = new Set();
                                    for (const loc of s.targetLocations || []) {
                                        const key = `${loc.filePath}:${loc.line}:${loc.column}`;
                                        if (!seenLoc.has(key)) {
                                            seenLoc.add(key);
                                            uniqueLocations.push(loc);
                                        }
                                    }

                                    return (
                                        <div key={s.changeId || idx} className="analysis-subcard">
                                            <div className="analysis-subcard-header">
                                                <div className="analysis-subcard-title">
                                                    <Lightbulb size={16} />
                                                    <strong>
                                                        {renamedTo && targetProp
                                                            ? `Replace '${targetProp}' with '${renamedTo}'`
                                                            : targetProp && String(s.changeType || "").includes("REMOVED")
                                                                ? `Remove or replace references to '${targetProp}'`
                                                                : s.title}
                                                    </strong>
                                                </div>
                                                <span className={`severity-badge ${(s.severity || "BREAKING").toLowerCase()}`}>
                                                    {formatSeverityLabel(s.severity)}
                                                </span>
                                            </div>

                                            <p className="analysis-meta-line">
                                                <span className="method-badge">{s.method || "ANY"}</span>{" "}
                                                <code>{s.path}</code>
                                                {s.statusCode ? ` (${s.statusCode})` : ""}
                                                {uniqueLocations.length > 0 && (
                                                    <>
                                                        {" "}• Location:{" "}
                                                        {uniqueLocations
                                                            .slice(0, 3)
                                                            .map((l) => `${l.filePath}:${l.line}:${l.column}`)
                                                            .join(", ")}
                                                    </>
                                                )}
                                            </p>

                                            <ul className="analysis-action-steps">
                                                {(s.actions || []).map((act, i) => (
                                                    <li key={i}>{act}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    );
                                })}

                                {unsupportedChanges.map((u, idx) => (
                                    <div key={u.changeId || `unsup-${idx}`} className="analysis-subcard">
                                        <div className="analysis-subcard-header">
                                            <div className="analysis-subcard-title">
                                                <AlertTriangle size={16} />
                                                <strong>Manual Review Required: {u.type}</strong>
                                            </div>
                                            <span className={`severity-badge ${(u.severity || "POTENTIALLY_BREAKING").toLowerCase()}`}>
                                                {formatSeverityLabel(u.severity)}
                                            </span>
                                        </div>
                                        <p className="analysis-meta-line">
                                            {u.method ? <span className="method-badge">{u.method}</span> : null}{" "}
                                            <code>{u.path}</code> — {u.message}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* 5. AFFECTED ENDPOINTS AND CONSUMERS */}
                    <div className="analysis-two-col">
                        <div className="dashboard-panel">
                            <div className="panel-heading">
                                <div>
                                    <h2>Affected Endpoints</h2>
                                    <p>Endpoints with contract changes and matched callsites</p>
                                </div>
                            </div>

                            {affectedEndpoints.length === 0 ? (
                                <p className="page-description">No endpoints were affected.</p>
                            ) : (
                                <div className="analysis-table-wrap">
                                    <table className="analysis-table">
                                        <thead>
                                            <tr>
                                                <th>Endpoint</th>
                                                <th>Code Refs</th>
                                                <th>Severity</th>
                                                <th>Confidence</th>
                                                <th>Consumers</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {affectedEndpoints.map((ep, idx) => (
                                                <tr key={`${ep.method}-${ep.endpoint}-${idx}`}>
                                                    <td>
                                                        <span className="method-badge">{ep.method || "ANY"}</span>{" "}
                                                        <code>{ep.endpoint}</code>
                                                    </td>
                                                    <td>{ep.codeCorrelationCount ?? 0}</td>
                                                    <td>
                                                        {(ep.severities || [])
                                                            .filter((sev) => sev !== "NON_BREAKING")
                                                            .map((sev) => (
                                                                <span key={sev} className={`severity-badge ${sev.toLowerCase()}`}>
                                                                    {formatSeverityLabel(sev)}
                                                                </span>
                                                            ))}
                                                    </td>
                                                    <td>
                                                        {ep.highestConfidence ? (
                                                            <span className={`confidence-pill ${ep.highestConfidence.toLowerCase()}`}>
                                                                {ep.highestConfidence}
                                                            </span>
                                                        ) : (
                                                            "—"
                                                        )}
                                                    </td>
                                                    <td>{ep.impactedConsumerCount ?? 0}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        <div className="dashboard-panel">
                            <div className="panel-heading">
                                <div>
                                    <h2>Registered Consumer Impact</h2>
                                    <p>
                                        {consumerImpact.affectedConsumers ?? 0} of {consumerImpact.totalConsumers ?? 0} registered consumer(s) affected
                                    </p>
                                </div>
                            </div>

                            {(consumerImpact.impacts || []).length === 0 ? (
                                <div className="analysis-consumer-note">
                                    <Users size={22} />
                                    <div>
                                        <strong>
                                            {consumerImpact.totalConsumers
                                                ? "No registered consumers depend on the changed endpoints."
                                                : "No registered API consumers found for this project."}
                                        </strong>
                                        <p>
                                            This reflects only manually registered consumers in ContractGuard and does not mean your application source code is unaffected.
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                <div className="analysis-migration-list">
                                    {consumerImpact.impacts.map((imp) => (
                                        <div key={imp.consumerId} className="analysis-subcard">
                                            <div className="analysis-subcard-header">
                                                <strong>{imp.consumerName}</strong>
                                                <span className={`risk-badge ${(imp.riskLevel || "medium").toLowerCase()}`}>
                                                    {imp.riskLevel} RISK
                                                </span>
                                            </div>
                                            <p className="analysis-meta-line">
                                                {(imp.affectedEndpoints || []).length} affected endpoint(s)
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* 6. COLLAPSIBLE TECHNICAL DETAILS */}
                    <div className="dashboard-panel">
                        <div className="panel-heading">
                            <div>
                                <h2>Technical Details</h2>
                                <p>
                                    Confidence distribution, correlation classification breakdown, full paginated findings, and diagnostics
                                </p>
                            </div>
                            <button
                                type="button"
                                className="secondary-btn"
                                onClick={() => setTechnicalOpen((open) => !open)}
                                aria-expanded={technicalOpen}
                            >
                                {technicalOpen ? (
                                    <>
                                        <ChevronUp size={16} />
                                        Hide Technical Details
                                    </>
                                ) : (
                                    <>
                                        <ChevronDown size={16} />
                                        Show Technical Details
                                    </>
                                )}
                            </button>
                        </div>

                        {technicalOpen && (
                            <div className="analysis-technical-body">
                                <div className="analysis-two-col">
                                    <div>
                                        <h3 className="analysis-subheading">Code Impact Breakdown</h3>
                                        <div className="analysis-breakdown-list">
                                            {BREAKDOWN_METRICS.map((metric) => (
                                                <div key={metric.key} title={metric.description}>
                                                    <div className="analysis-metric-label">
                                                        <span>{metric.label}</span>
                                                        <small>{metric.description}</small>
                                                    </div>
                                                    <strong>{codeImpact[metric.key] ?? 0}</strong>
                                                </div>
                                            ))}
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="analysis-subheading">
                                            Confidence Distribution ({summary.totalFilesAnalyzed ?? 0} files analyzed)
                                        </h3>
                                        <div className="analysis-confidence-bars">
                                            <div className="confidence-chip high">
                                                <span>HIGH</span>
                                                <strong>{byConfidence.HIGH ?? 0}</strong>
                                            </div>
                                            <div className="confidence-chip medium">
                                                <span>MEDIUM</span>
                                                <strong>{byConfidence.MEDIUM ?? 0}</strong>
                                            </div>
                                            <div className="confidence-chip low">
                                                <span>LOW</span>
                                                <strong>{byConfidence.LOW ?? 0}</strong>
                                            </div>
                                        </div>

                                        <h3 className="analysis-subheading">Warnings & Parser Diagnostics</h3>
                                        {(run.warnings || []).length === 0 && (run.diagnostics || []).length === 0 ? (
                                            <p className="page-description">No warnings or syntax diagnostics recorded.</p>
                                        ) : (
                                            <ul className="analysis-warnings-list">
                                                {(run.warnings || []).slice(0, 30).map((w, i) => (
                                                    <li key={`w-${i}`}>
                                                        <AlertTriangle size={14} />
                                                        <span>
                                                            <strong>{w.code || "WARNING"}</strong>: {w.message}
                                                            {w.filePath ? ` (${w.filePath})` : ""}
                                                        </span>
                                                    </li>
                                                ))}
                                                {(run.diagnostics || []).slice(0, 20).map((d, i) => (
                                                    <li key={`d-${i}`}>
                                                        <Info size={14} />
                                                        <span>
                                                            <strong>TS{d.code}</strong>: {d.message}{" "}
                                                            {d.location?.filePath ? `(${d.location.filePath}:${d.location.line})` : ""}
                                                        </span>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                </div>

                                <div className="analysis-technical-findings">
                                    <div className="panel-heading">
                                        <div>
                                            <h3 className="analysis-subheading">Detailed Findings Explorer</h3>
                                            <p className="page-description">{findingsTotal} finding(s) matching current filters</p>
                                        </div>
                                    </div>

                                    <div className="analysis-findings-filters">
                                        <select
                                            aria-label="Filter by record kind"
                                            value={recordKind}
                                            onChange={(e) => {
                                                setFindingsPage(1);
                                                setRecordKind(e.target.value);
                                            }}
                                        >
                                            {RECORD_KINDS.map((kind) => (
                                                <option key={kind} value={kind}>
                                                    Kind: {kind}
                                                </option>
                                            ))}
                                        </select>

                                        <select
                                            aria-label="Filter by confidence"
                                            value={confidence}
                                            onChange={(e) => {
                                                setFindingsPage(1);
                                                setConfidence(e.target.value);
                                            }}
                                        >
                                            {CONFIDENCE_LEVELS.map((c) => (
                                                <option key={c} value={c}>
                                                    Confidence: {c}
                                                </option>
                                            ))}
                                        </select>

                                        <select
                                            aria-label="Filter by severity"
                                            value={severity}
                                            onChange={(e) => {
                                                setFindingsPage(1);
                                                setSeverity(e.target.value);
                                            }}
                                        >
                                            {SEVERITY_LEVELS.map((s) => (
                                                <option key={s} value={s}>
                                                    Severity: {s}
                                                </option>
                                            ))}
                                        </select>

                                        <input
                                            type="text"
                                            placeholder="Filter by file path..."
                                            value={filePathFilter}
                                            onChange={(e) => {
                                                setFindingsPage(1);
                                                setFilePathFilter(e.target.value);
                                            }}
                                        />
                                    </div>

                                    {findingsLoading ? (
                                        <div className="projects-loading">
                                            <LoaderCircle size={24} className="spinner" />
                                            <p>Loading findings...</p>
                                        </div>
                                    ) : findings.length === 0 ? (
                                        <p className="page-description">No findings match the selected filters.</p>
                                    ) : (
                                        <>
                                            <div className="analysis-findings-list">
                                                {findings.map((f, idx) => {
                                                    const loc = f.payload?.refLocation || f.payload?.callLocation;
                                                    const reasons = f.payload?.confidenceReasons || f.payload?.ambiguityReasons || [];
                                                    return (
                                                        <div key={f._id || idx} className="analysis-finding-card">
                                                            <div className="analysis-finding-top">
                                                                <div className="analysis-finding-badges">
                                                                    <span className="analysis-kind-pill">{f.recordKind}</span>
                                                                    {f.impactClassification && (
                                                                        <span className="analysis-class-pill">
                                                                            {f.impactClassification}
                                                                        </span>
                                                                    )}
                                                                    {f.severity && (
                                                                        <span className={`severity-badge ${f.severity.toLowerCase()}`}>
                                                                            {f.severity}
                                                                        </span>
                                                                    )}
                                                                    {f.confidence && (
                                                                        <span className={`confidence-pill ${f.confidence.toLowerCase()}`}>
                                                                            {f.confidence}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                {f.changeId && (
                                                                    <code className="analysis-change-id">{f.changeId}</code>
                                                                )}
                                                            </div>

                                                            <div className="analysis-finding-grid">
                                                                <div>
                                                                    <span>Endpoint</span>
                                                                    <strong>
                                                                        {f.method ? `${f.method} ` : ""}
                                                                        {f.endpoint || "N/A"}
                                                                    </strong>
                                                                </div>
                                                                <div>
                                                                    <span>
                                                                        {f.matchScope === "ENDPOINT_ONLY"
                                                                            ? "Changed API Property"
                                                                            : "Matched Property Path"}
                                                                    </span>
                                                                    <strong>{f.propertyPath || "N/A"}</strong>
                                                                </div>
                                                                <div>
                                                                    <span>
                                                                        {f.payload?.refLocation
                                                                            ? "Property Ref Location"
                                                                            : "API Callsite Location"}
                                                                    </span>
                                                                    <strong>
                                                                        {f.filePath || "N/A"}
                                                                        {loc?.startLine ? `:${loc.startLine}:${loc.startColumn}` : ""}
                                                                    </strong>
                                                                </div>
                                                                <div>
                                                                    <span>Ambiguity</span>
                                                                    <strong>{f.isAmbiguous ? "Yes — Verify Manually" : "No"}</strong>
                                                                </div>
                                                            </div>

                                                            {reasons.length > 0 && (
                                                                <p className="analysis-finding-reasons">
                                                                    {reasons.join(" • ")}
                                                                </p>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>

                                            <div className="analysis-pagination">
                                                <button
                                                    type="button"
                                                    className="secondary-btn"
                                                    disabled={findingsPage <= 1}
                                                    onClick={() => setFindingsPage((p) => Math.max(1, p - 1))}
                                                >
                                                    <ChevronLeft size={16} />
                                                    Previous
                                                </button>
                                                <span>
                                                    Page {findingsPage} of {findingsTotalPages}
                                                </span>
                                                <button
                                                    type="button"
                                                    className="secondary-btn"
                                                    disabled={findingsPage >= findingsTotalPages}
                                                    onClick={() =>
                                                        setFindingsPage((p) => Math.min(findingsTotalPages, p + 1))
                                                    }
                                                >
                                                    Next
                                                    <ChevronRight size={16} />
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}

export default AnalysisReport;
