import api from "./api";

// Create a new comparison
export const createComparison = async (
    projectId,
    oldSpecificationId,
    newSpecificationId
) => {
    const response = await api.post(
        `/projects/${projectId}/comparisons`,
        {
            oldSpecificationId,
            newSpecificationId
        }
    );

    return response.data;
};

// Get comparison history
export const getComparisonHistory = async (
    projectId,
    page = 1,
    limit = 10
) => {
    const response = await api.get(
        `/projects/${projectId}/comparisons`,
        {
            params: { page, limit }
        }
    );

    return response.data;
};

// Get individual comparison report
export const getComparisonById = async (
    projectId,
    comparisonId
) => {
    const response = await api.get(
        `/projects/${projectId}/comparisons/${comparisonId}`
    );

    return response.data;
};

// Get consumer impact analysis
export const getComparisonImpact = async (
    projectId,
    comparisonId
) => {
    const response = await api.get(
        `/projects/${projectId}/comparisons/${comparisonId}/impact`
    );

    return response.data;
};

// Get migration suggestions
export const getMigrationSuggestions = async (
    projectId,
    comparisonId
) => {
    const response = await api.get(
        `/projects/${projectId}/comparisons/${comparisonId}/migration-suggestions`
    );

    return response.data;
};