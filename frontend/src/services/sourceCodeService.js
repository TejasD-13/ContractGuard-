import api from "./api";

export const getSourceArtifacts = async (projectId) => {
    const response = await api.get(`/projects/${projectId}/source-code`);
    return response.data;
};

export const uploadSourceArtifact = async (projectId, formData) => {
    const response = await api.post(
        `/projects/${projectId}/source-code`,
        formData,
        {
            headers: {
                "Content-Type": "multipart/form-data"
            }
        }
    );
    return response.data;
};

export const getSourceArtifactById = async (projectId, artifactId) => {
    const response = await api.get(
        `/projects/${projectId}/source-code/${artifactId}`
    );
    return response.data;
};

export const deleteSourceArtifact = async (projectId, artifactId) => {
    const response = await api.delete(
        `/projects/${projectId}/source-code/${artifactId}`
    );
    return response.data;
};

export const getGitHubStatus = async (projectId) => {
    const response = await api.get(
        `/projects/${projectId}/source-code/github/status`
    );
    return response.data;
};

export const connectGitHub = async (projectId, payload) => {
    const response = await api.post(
        `/projects/${projectId}/source-code/github/connect`,
        payload
    );
    return response.data;
};

export const disconnectGitHub = async (projectId) => {
    const response = await api.delete(
        `/projects/${projectId}/source-code/github/disconnect`
    );
    return response.data;
};

export const getGitHubRepositories = async (projectId, params = {}) => {
    const response = await api.get(
        `/projects/${projectId}/source-code/github/repositories`,
        { params }
    );
    return response.data;
};

export const getGitHubBranches = async (projectId, owner, repo, params = {}) => {
    const response = await api.get(
        `/projects/${projectId}/source-code/github/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`,
        { params }
    );
    return response.data;
};

export const importGitHubRepository = async (projectId, payload) => {
    const response = await api.post(
        `/projects/${projectId}/source-code/github/import`,
        payload
    );
    return response.data;
};
