import { ANALYSIS_LIMITS } from "../../config/analysisConfig.js";
import { analyzeConsumerImpact } from "../impactAnalysisService.js";
import { generateMigrationSuggestions } from "../migrationSuggestionService.js";

const CONFIDENCE_RANK = Object.freeze({
    HIGH: 3,
    MEDIUM: 2,
    LOW: 1
});

const maxConfidence = (levels) => {
    let best = null;
    for (const level of levels) {
        if (!level || !Object.hasOwn(CONFIDENCE_RANK, level)) {
            continue;
        }
        if (!best || CONFIDENCE_RANK[level] > CONFIDENCE_RANK[best]) {
            best = level;
        }
    }
    return best;
};

const capList = (items, maxCount) => {
    if (!Array.isArray(items)) {
        return { list: [], truncated: false, total: 0 };
    }
    if (items.length <= maxCount) {
        return { list: items, truncated: false, total: items.length };
    }
    return { list: items.slice(0, maxCount), truncated: true, total: items.length };
};

const resolveLimit = (value, fallback) => {
    if (typeof value === "number" && Number.isInteger(value) && value > 0) {
        return value;
    }
    return fallback;
};

/**
 * Synthesizes a bounded, JSON-safe Unified Impact Report combining:
 * - OpenAPI comparison changes & compatibility breakdown
 * - Correlated endpoint & property source-code impacts (preserving confidence & ambiguity)
 * - Registered Consumer impact (via impactAnalysisService)
 * - Actionable Migration recommendations (via migrationSuggestionService) linked by changeId
 *
 * Unbounded per-reference findings remain stored in AnalysisFinding rather than embedded here.
 */
export const synthesizeUnifiedReport = ({
    comparison = {},
    correlation = {},
    consumers = [],
    limits = {}
} = {}) => {
    const maxEndpoints = resolveLimit(
        limits.maxAffectedEndpoints,
        ANALYSIS_LIMITS.MAX_AFFECTED_ENDPOINTS_STORED
    );
    const maxConsumers = resolveLimit(
        limits.maxConsumerImpacts,
        ANALYSIS_LIMITS.MAX_CONSUMER_IMPACTS_STORED
    );
    const maxSuggestions = resolveLimit(
        limits.maxMigrationSuggestions,
        ANALYSIS_LIMITS.MAX_MIGRATION_SUGGESTIONS_STORED
    );

    const changes = Array.isArray(comparison.changes) ? comparison.changes : [];
    const compSummary = comparison.summary || {
        breaking: changes.filter((c) => c?.severity === "BREAKING").length,
        nonBreaking: changes.filter((c) => c?.severity === "NON_BREAKING").length,
        potentiallyBreaking: changes.filter((c) => c?.severity === "POTENTIALLY_BREAKING").length
    };

    const correlations = Array.isArray(correlation.correlations) ? correlation.correlations : [];
    const corrSummary = correlation.summary || {};
    const byCls = corrSummary.byClassification || {};

    // Index correlations by changeId for exact O(1) enrichment of consumers and migration suggestions
    const correlationsByChangeId = new Map();
    for (const item of correlations) {
        if (!item?.changeId) {
            continue;
        }
        if (!correlationsByChangeId.has(item.changeId)) {
            correlationsByChangeId.set(item.changeId, []);
        }
        correlationsByChangeId.get(item.changeId).push(item);
    }

    // 1. Consumer impact via existing impactAnalysisService (never duplicated)
    const safeConsumers = Array.isArray(consumers) ? consumers : [];
    const rawConsumerImpact = analyzeConsumerImpact({ changes }, safeConsumers);

    // Track consumer counts per endpoint+method key
    const consumerCountByEndpointKey = new Map();
    const enrichedImpacts = (rawConsumerImpact.impacts || []).map((impact) => {
        const enrichedEndpoints = (impact.affectedEndpoints || []).map((ep) => {
            const epKey = `${ep.path}::${String(ep.method || "").toUpperCase()}`;
            consumerCountByEndpointKey.set(epKey, (consumerCountByEndpointKey.get(epKey) || 0) + 1);

            const epChanges = Array.isArray(ep.changes) ? ep.changes : [];
            const changeIds = epChanges
                .map((c) => c?.changeId)
                .filter((id) => typeof id === "string" && id.length > 0);

            const matchedCorrs = changeIds.flatMap((id) => correlationsByChangeId.get(id) || []);
            const highestCodeConfidence = maxConfidence(matchedCorrs.map((c) => c.confidence));

            return {
                path: ep.path,
                method: ep.method,
                changeIds,
                codeImpactCount: matchedCorrs.length,
                highestCodeConfidence,
                changes: epChanges.map((c) => ({
                    changeId: c.changeId ?? null,
                    type: c.type,
                    severity: c.severity,
                    propertyPath: c.propertyPath ?? c.property ?? null,
                    message: c.message
                }))
            };
        });

        return {
            consumer: impact.consumer,
            consumerName: impact.consumerName,
            team: impact.team ?? "",
            environment: impact.environment ?? "",
            riskLevel: impact.riskLevel,
            affectedEndpoints: enrichedEndpoints
        };
    });

    const cappedImpacts = capList(enrichedImpacts, maxConsumers);

    // 2. Affected endpoints rollup (bounded)
    const endpointMap = new Map();
    for (const change of changes) {
        if (!change || typeof change.path !== "string") {
            continue;
        }
        const methodKey = change.method ? String(change.method).toUpperCase() : "ALL";
        const key = `${change.path}::${methodKey}`;

        if (!endpointMap.has(key)) {
            endpointMap.set(key, {
                endpoint: change.path,
                method: change.method ? String(change.method).toUpperCase() : null,
                changeIds: new Set(),
                severities: new Set(),
                changeTypes: new Set(),
                matchedCorrs: []
            });
        }

        const bucket = endpointMap.get(key);
        if (change.changeId) {
            bucket.changeIds.add(change.changeId);
            const corrs = correlationsByChangeId.get(change.changeId) || [];
            for (const c of corrs) {
                bucket.matchedCorrs.push(c);
            }
        }
        if (change.severity) {
            bucket.severities.add(change.severity);
        }
        if (change.type) {
            bucket.changeTypes.add(change.type);
        }
    }

    const allAffectedEndpoints = Array.from(endpointMap.values()).map((bucket) => {
        const epKey = `${bucket.endpoint}::${bucket.method || "ALL"}`;
        const confirmedCodeCount = bucket.matchedCorrs.filter(
            (c) => c.impactClassification === "CONFIRMED_BREAKING_READ"
        ).length;
        const ambiguousCodeCount = bucket.matchedCorrs.filter((c) => c.isAmbiguous).length;

        return {
            endpoint: bucket.endpoint,
            method: bucket.method,
            changeIds: Array.from(bucket.changeIds),
            severities: Array.from(bucket.severities),
            changeTypes: Array.from(bucket.changeTypes),
            codeCorrelationCount: bucket.matchedCorrs.length,
            confirmedCodeCount,
            ambiguousCodeCount,
            highestConfidence: maxConfidence(bucket.matchedCorrs.map((c) => c.confidence)),
            hasAmbiguity: ambiguousCodeCount > 0,
            impactedConsumerCount: consumerCountByEndpointKey.get(epKey) || 0
        };
    });

    const cappedEndpoints = capList(allAffectedEndpoints, maxEndpoints);

    // 3. Migration suggestions via existing migrationSuggestionService (1-to-1 per change for exact changeId link)
    const enrichedSuggestions = [];
    const enrichedUnsupported = [];
    let totalActionItems = 0;

    for (const change of changes) {
        if (!change || change.severity === "NON_BREAKING") {
            continue;
        }

        const singleResult = generateMigrationSuggestions([change]);
        const linkedCorrs = change.changeId ? (correlationsByChangeId.get(change.changeId) || []) : [];
        const confirmedCodeCount = linkedCorrs.filter(
            (c) => c.impactClassification === "CONFIRMED_BREAKING_READ"
        ).length;
        const ambiguousCodeCount = linkedCorrs.filter((c) => c.isAmbiguous).length;
        const affectedFiles = Array.from(
            new Set(linkedCorrs.map((c) => c.filePath).filter(Boolean))
        ).slice(0, 20);
        const targetLocations = linkedCorrs.slice(0, 10).map((c) => ({
            filePath: c.filePath,
            line: c.refLocation?.startLine ?? c.callLocation?.startLine ?? null,
            column: c.refLocation?.startColumn ?? c.callLocation?.startColumn ?? null,
            impactClassification: c.impactClassification,
            confidence: c.confidence
        }));

        for (const suggestion of singleResult.suggestions) {
            const actions = [...suggestion.actions];
            if (change.renameCandidate?.property) {
                actions.unshift(
                    `Review heuristic rename candidate '${change.propertyPath || change.property}' -> '${change.renameCandidate.propertyPath || change.renameCandidate.property}' before updating callers.`
                );
            }
            if (change.propertyPath) {
                actions.push(
                    `Target property path '${change.propertyPath}' on ${change.method || "ANY"} ${change.path}${change.statusCode ? ` (${change.statusCode})` : ""}.`
                );
            }

            totalActionItems += actions.length;
            enrichedSuggestions.push({
                changeId: change.changeId ?? null,
                changeType: suggestion.changeType,
                severity: suggestion.severity,
                path: suggestion.path,
                method: suggestion.method,
                statusCode: change.statusCode ?? null,
                property: suggestion.property,
                propertyPath: change.propertyPath ?? null,
                parameter: suggestion.parameter,
                title: suggestion.title,
                description: suggestion.description,
                actions,
                renameCandidate: change.renameCandidate ?? null,
                affectedCodeCount: linkedCorrs.length,
                confirmedCodeCount,
                ambiguousCodeCount,
                highestCodeConfidence: maxConfidence(linkedCorrs.map((c) => c.confidence)),
                affectedFiles,
                targetLocations
            });
        }

        for (const unsupported of singleResult.unsupportedChanges) {
            enrichedUnsupported.push({
                changeId: change.changeId ?? null,
                type: unsupported.type,
                severity: unsupported.severity,
                path: unsupported.path,
                method: unsupported.method,
                propertyPath: change.propertyPath ?? null,
                message: unsupported.message,
                affectedCodeCount: linkedCorrs.length
            });
        }
    }

    const cappedSuggestions = capList(enrichedSuggestions, maxSuggestions);
    const cappedUnsupported = capList(enrichedUnsupported, maxSuggestions);

    const codeImpact = {
        confirmedStructuralMatches:
            corrSummary.confirmedReadImpacts ?? byCls.CONFIRMED_BREAKING_READ ?? 0,
        likelyImpacts: byCls.LIKELY_BREAKING_READ ?? 0,
        potentiallyBreakingImpacts: byCls.POTENTIALLY_BREAKING_READ ?? 0,
        ambiguousMatches: corrSummary.ambiguousCount ?? byCls.AMBIGUOUS_CANDIDATE ?? 0,
        writeOnlyReferences: corrSummary.writeOnlyCount ?? byCls.WRITE_ONLY_REFERENCE ?? 0,
        endpointOnlyMatches: corrSummary.endpointOnlyCount ?? byCls.ENDPOINT_CALLSITE_IMPACT ?? 0,
        explicitRootCandidates: Array.isArray(correlation.explicitRootCandidates)
            ? correlation.explicitRootCandidates.length
            : 0,
        unresolvedReferences: Array.isArray(correlation.unresolvedReferences)
            ? correlation.unresolvedReferences.length
            : 0,
        outOfScopeChanges: Array.isArray(correlation.outOfScopeChanges)
            ? correlation.outOfScopeChanges.length
            : 0,
        unmatchedChanges: Array.isArray(correlation.unmatchedChanges)
            ? correlation.unmatchedChanges.length
            : 0
    };

    const unifiedReport = {
        changeBreakdown: {
            compatibility: comparison.compatibility ?? "BACKWARD_COMPATIBLE",
            total: comparison.totalChanges ?? changes.length,
            breaking: compSummary.breaking ?? 0,
            potentiallyBreaking: compSummary.potentiallyBreaking ?? 0,
            nonBreaking: compSummary.nonBreaking ?? 0
        },
        codeImpact,
        affectedEndpoints: cappedEndpoints.list,
        consumerImpact: {
            totalConsumers: rawConsumerImpact.totalConsumers ?? 0,
            affectedConsumers: rawConsumerImpact.affectedConsumers ?? 0,
            unaffectedConsumers: rawConsumerImpact.unaffectedConsumers ?? 0,
            impacts: cappedImpacts.list
        },
        migrationPlan: {
            totalSuggestions: enrichedSuggestions.length,
            totalUnsupportedChanges: enrichedUnsupported.length,
            totalActions: totalActionItems,
            suggestions: cappedSuggestions.list,
            unsupportedChanges: cappedUnsupported.list
        }
    };

    return {
        unifiedReport,
        summaryAdditions: {
            totalChanges: unifiedReport.changeBreakdown.total,
            breakingChanges: unifiedReport.changeBreakdown.breaking,
            potentiallyBreakingChanges: unifiedReport.changeBreakdown.potentiallyBreaking,
            nonBreakingChanges: unifiedReport.changeBreakdown.nonBreaking,
            affectedEndpointsCount: allAffectedEndpoints.length,
            affectedCodeReferences: corrSummary.totalCorrelations ?? correlations.length,
            totalConsumers: unifiedReport.consumerImpact.totalConsumers,
            impactedConsumers: unifiedReport.consumerImpact.affectedConsumers,
            recommendedMigrationActions: enrichedSuggestions.length,
            unsupportedMigrationChanges: enrichedUnsupported.length
        },
        truncation: {
            affectedEndpointsTruncated: cappedEndpoints.truncated,
            consumerImpactsTruncated: cappedImpacts.truncated,
            migrationSuggestionsTruncated:
                cappedSuggestions.truncated || cappedUnsupported.truncated
        }
    };
};
