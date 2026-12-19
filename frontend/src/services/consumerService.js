import api from "./api";

// Register a consumer
export const createConsumer = async (projectId, consumerData) => {
    return (
        await api.post(
            `/projects/${projectId}/consumers`,
            consumerData
        )
    ).data;
};

// Get all consumers
export const getConsumers = async (projectId) => {
    return (
        await api.get(`/projects/${projectId}/consumers`)
    ).data;
};

// Get one consumer
export const getConsumerById = async (projectId, consumerId) => {
    return (
        await api.get(
            `/projects/${projectId}/consumers/${consumerId}`
        )
    ).data;
};

// Update consumer
export const updateConsumer = async (
    projectId,
    consumerId,
    consumerData
) => {
    return (
        await api.put(
            `/projects/${projectId}/consumers/${consumerId}`,
            consumerData
        )
    ).data;
};

// Delete consumer
export const deleteConsumer = async (projectId, consumerId) => {
    return (
        await api.delete(
            `/projects/${projectId}/consumers/${consumerId}`
        )
    ).data;
};