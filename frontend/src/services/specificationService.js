import api from "./api";

export const getSpecifications = async (projectId) => {
    const response = await api.get(
        `/projects/${projectId}/specifications`
    );

    return response.data;
};

export const uploadSpecification = async (projectId, formData) => {
    const response = await api.post(
        `/projects/${projectId}/specifications`,
        formData,
        {
            headers: {
                "Content-Type": "multipart/form-data"
            }
        }
    );

    return response.data;
};

export const getSpecificationById = async (projectId, specId) => {
    const response = await api.get(
        `/projects/${projectId}/specifications/${specId}`
    );

    return response.data;
};

export const getRawSpecification = async (projectId, specId) => {
    const response = await api.get(
        `/projects/${projectId}/specifications/${specId}/raw`
    );

    return response.data;
};

export const deleteSpecification = async (projectId, specId) => {
    const response = await api.delete(
        `/projects/${projectId}/specifications/${specId}`
    );

    return response.data;
};