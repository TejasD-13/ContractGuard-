const RISK_SEVERITY = {
    BREAKING: 3,
    POTENTIALLY_BREAKING: 2
};

export const analyzeConsumerImpact = (comparison, consumers) => {
    const relevantChanges = comparison.changes.filter(
        (change) =>
            change.severity === "BREAKING" ||
            change.severity === "POTENTIALLY_BREAKING"
    );

    const impacts = [];

    for (const consumer of consumers) {
        const affectedEndpoints = [];

        for (const dependency of consumer.consumedEndpoints) {
            const matchingChanges = relevantChanges.filter((change) => {
                // Paths must match exactly
                if (change.path !== dependency.path) {
                    return false;
                }

                // If the change has no method, it applies to
                // every method registered for that path.
                if (!change.method) {
                    return true;
                }

                return (
                    change.method.toUpperCase() ===
                    dependency.method.toUpperCase()
                );
            });

            if (matchingChanges.length > 0) {
                affectedEndpoints.push({
                    path: dependency.path,
                    method: dependency.method,
                    changes: matchingChanges
                });
            }
        }

        if (affectedEndpoints.length > 0) {
            const allChanges = affectedEndpoints.flatMap(
                (endpoint) => endpoint.changes
            );

            const hasBreakingChange = allChanges.some(
                (change) => change.severity === "BREAKING"
            );

            impacts.push({
                consumer: consumer._id,
                consumerName: consumer.name,
                team: consumer.team,
                environment: consumer.environment,

                riskLevel: hasBreakingChange
                    ? "HIGH"
                    : "MEDIUM",

                affectedEndpoints
            });
        }
    }

    return {
        totalConsumers: consumers.length,
        affectedConsumers: impacts.length,
        unaffectedConsumers: consumers.length - impacts.length,
        impacts
    };
};