import api from "./api";

export const startAnalysis = async (projectId, payload) => {
    const response = await api.post(
        `/projects/${projectId}/analyses`,
        payload
    );
    return response.data;
};

export const getAnalysisHistory = async (projectId, params = {}) => {
    const response = await api.get(
        `/projects/${projectId}/analyses`,
        { params }
    );
    return response.data;
};

export const getAnalysisById = async (projectId, analysisId) => {
    const response = await api.get(
        `/projects/${projectId}/analyses/${analysisId}`
    );
    return response.data;
};

export const getAnalysisFindings = async (projectId, analysisId, params = {}) => {
    const response = await api.get(
        `/projects/${projectId}/analyses/${analysisId}/findings`,
        { params }
    );
    return response.data;
};

export const cancelAnalysis = async (projectId, analysisId) => {
    const response = await api.delete(
        `/projects/${projectId}/analyses/${analysisId}`
    );
    return response.data;
};
