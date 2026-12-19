// Supported HTTP methods
const HTTP_METHODS = [
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "options",
    "head",
    "trace"
];


// Extract paths and HTTP methods from OpenAPI specification
const extractEndpoints = (specification) => {

    if (!specification || typeof specification !== "object") {
        throw new Error("Invalid OpenAPI specification");
    }

    const paths = specification.paths || {};

    const endpoints = {};

    for (const [path, pathItem] of Object.entries(paths)) {

        if (!pathItem || typeof pathItem !== "object") {
            continue;
        }

        const methods = Object.keys(pathItem)
            .filter(method => HTTP_METHODS.includes(method.toLowerCase()))
            .map(method => method.toLowerCase());

        endpoints[path] = methods;
    }

    return endpoints;
};


// Compare two OpenAPI specifications
export const compareEndpoints = (oldSpec, newSpec) => {

    const oldEndpoints = extractEndpoints(oldSpec);
    const newEndpoints = extractEndpoints(newSpec);

    const changes = [];

    // 1. Find removed endpoints
    for (const oldPath of Object.keys(oldEndpoints)) {

        if (!newEndpoints[oldPath]) {

            changes.push({
                type: "ENDPOINT_REMOVED",
                severity: "BREAKING",
                path: oldPath,
                method: null,
                message: `Endpoint ${oldPath} was removed`
            });

        }
    }


    // 2. Find added endpoints
    for (const newPath of Object.keys(newEndpoints)) {

        if (!oldEndpoints[newPath]) {

            changes.push({
                type: "ENDPOINT_ADDED",
                severity: "NON_BREAKING",
                path: newPath,
                method: null,
                message: `Endpoint ${newPath} was added`
            });

        }
    }


    // 3. Compare methods for common endpoints
    for (const oldPath of Object.keys(oldEndpoints)) {

        if (!newEndpoints[oldPath]) {
            continue;
        }

        const oldMethods = oldEndpoints[oldPath];
        const newMethods = newEndpoints[oldPath];


        // Find removed methods
        for (const method of oldMethods) {

            if (!newMethods.includes(method)) {

                changes.push({
                    type: "METHOD_REMOVED",
                    severity: "BREAKING",
                    path: oldPath,
                    method: method.toUpperCase(),
                    message: `${method.toUpperCase()} method was removed from ${oldPath}`
                });

            }
        }


        // Find added methods
        for (const method of newMethods) {

            if (!oldMethods.includes(method)) {

                changes.push({
                    type: "METHOD_ADDED",
                    severity: "NON_BREAKING",
                    path: oldPath,
                    method: method.toUpperCase(),
                    message: `${method.toUpperCase()} method was added to ${oldPath}`
                });

            }
        }

    }


    return {
        totalChanges: changes.length,
        changes
    };

};