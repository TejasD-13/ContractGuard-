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

// compare req schema properties recursively
const compareSchemaProperties = (
    oldSchema, newSchema, path, changes
) => {
    if(!oldSchema || !newSchema) return ;

    const oldProperties = oldSchema.properties || {};
    const newProperties= newSchema.properties || {};

    const oldRequired = oldSchema.required || [];
    const newRequired = newSchema.required || [];

    // detect added properties;
    for(const property of Object.keys(newProperties)){
        if (!Object.hasOwn(oldProperties, property)) {
            const isRequired = newRequired.includes(property);

            changes.push({
                type: "REQUEST_PROPERTY_ADDED",
                severity: isRequired ? "BREAKING" : "NON_BREAKING",
                path, 
                property,
                message: isRequired
                    ? `Required request property '${property}' was added`
                    : `Optional request property '${property}' was added`
            });
        }
    }

    // detect removed properties
    for(const property of Object.keys(oldProperties)){
        if (!Object.hasOwn(newProperties, property)) {
            changes.push({
                type: "REQUEST_PROPERTY_REMOVED",
                severity: "NON_BREAKING",
                path,
                property,
                message: `Request property '${property}' was removed`
            })
        }
    }

    // Compare properties that exist in both versions
    for (const property of Object.keys(oldProperties)) {

        if (!newProperties[property]) continue;

        const oldProperty = oldProperties[property];
        const newProperty = newProperties[property];

        // Check type changes
        if (
            oldProperty.type &&
            newProperty.type &&
            oldProperty.type !== newProperty.type
        ) {

            changes.push({
                type: "REQUEST_PROPERTY_TYPE_CHANGED",
                severity: "POTENTIALLY_BREAKING",
                path,
                property,
                oldType: oldProperty.type,
                newType: newProperty.type,
                message: `Request property '${property}' changed type from ${oldProperty.type} to ${newProperty.type}`
            });

        }

        // Detect optional property becoming required
        if (
            !oldRequired.includes(property) &&
            newRequired.includes(property)
        ) {

            changes.push({
                type: "REQUEST_PROPERTY_REQUIRED",
                severity: "BREAKING",
                path,
                property,
                message: `Request property '${property}' is now required`
            });

        }

        // Detect required property becoming optional
        if (
            oldRequired.includes(property) &&
            !newRequired.includes(property)
        ) {

            changes.push({
                type: "REQUEST_PROPERTY_OPTIONAL",
                severity: "NON_BREAKING",
                path,
                property,
                message: `Request property '${property}' is now optional`
            });

        }

        // Compare nested objects
        if (
            oldProperty.type === "object" &&
            newProperty.type === "object"
        ) {

            compareSchemaProperties(
                oldProperty,
                newProperty,
                `${path}.${property}`,
                changes
            );

        }

    }

}

// Compare request body schemas
const compareRequestBody = (
    oldOperation,
    newOperation,
    path,
    method,
    changes
) => {

    const oldContent =
        oldOperation.requestBody?.content || {};

    const newContent =
        newOperation.requestBody?.content || {};

    const contentTypes = new Set([
        ...Object.keys(oldContent),
        ...Object.keys(newContent)
    ]);

    for (const contentType of contentTypes) {

        const oldSchema = oldContent[contentType]?.schema;
        const newSchema = newContent[contentType]?.schema;

        if (!oldSchema && newSchema) {

            changes.push({
                type: "REQUEST_BODY_ADDED",
                severity: newOperation.requestBody?.required
                    ? "BREAKING"
                    : "NON_BREAKING",
                path,
                method: method.toUpperCase(),
                message: `Request body content ${contentType} was added`
            });

            continue;
        }

        if (oldSchema && !newSchema) {

            changes.push({
                type: "REQUEST_BODY_REMOVED",
                severity: "POTENTIALLY_BREAKING",
                path,
                method: method.toUpperCase(),
                message: `Request body content ${contentType} was removed`
            });

            continue;
        }

        if (oldSchema && newSchema) {

            compareSchemaProperties(
                oldSchema,
                newSchema,
                path,
                changes
            );

        }

    }

    // Request body becoming required
    if (
        !oldOperation.requestBody?.required &&
        newOperation.requestBody?.required
    ) {

        changes.push({
            type: "REQUEST_BODY_REQUIRED",
            severity: "BREAKING",
            path,
            method: method.toUpperCase(),
            message: "Request body is now required"
        });

    }

};

// Compare path, query and header parameters
const compareParameters = (
    oldOperation,
    newOperation,
    path,
    method,
    changes
) => {

    const oldParameters = oldOperation.parameters || [];
    const newParameters = newOperation.parameters || [];

    const getKey = (parameter) =>
        `${parameter.in}:${parameter.name}`;

    const oldMap = new Map(
        oldParameters.map(parameter => [
            getKey(parameter),
            parameter
        ])
    );

    const newMap = new Map(
        newParameters.map(parameter => [
            getKey(parameter),
            parameter
        ])
    );

    // Added parameters
    for (const [key, parameter] of newMap) {

        if (!oldMap.has(key)) {

            changes.push({
                type: "REQUEST_PARAMETER_ADDED",
                severity: parameter.required
                    ? "BREAKING"
                    : "NON_BREAKING",
                path,
                method: method.toUpperCase(),
                parameter: parameter.name,
                location: parameter.in,
                message: parameter.required
                    ? `Required ${parameter.in} parameter '${parameter.name}' was added`
                    : `Optional ${parameter.in} parameter '${parameter.name}' was added`
            });

            continue;
        }

        const oldParameter = oldMap.get(key);

        // Parameter becomes required
        if (!oldParameter.required && parameter.required) {

            changes.push({
                type: "REQUEST_PARAMETER_REQUIRED",
                severity: "BREAKING",
                path,
                method: method.toUpperCase(),
                parameter: parameter.name,
                message: `Parameter '${parameter.name}' is now required`
            });

        }

        // Parameter type changes
        const oldType = oldParameter.schema?.type;
        const newType = parameter.schema?.type;

        if (oldType && newType && oldType !== newType) {

            changes.push({
                type: "REQUEST_PARAMETER_TYPE_CHANGED",
                severity: "POTENTIALLY_BREAKING",
                path,
                method: method.toUpperCase(),
                parameter: parameter.name,
                oldType,
                newType,
                message: `Parameter '${parameter.name}' changed type from ${oldType} to ${newType}`
            });

        }

    }

    // Removed parameters
    for (const [key, parameter] of oldMap) {

        if (!newMap.has(key)) {

            changes.push({
                type: "REQUEST_PARAMETER_REMOVED",
                severity: parameter.required
                    ? "POTENTIALLY_BREAKING"
                    : "NON_BREAKING",
                path,
                method: method.toUpperCase(),
                parameter: parameter.name,
                location: parameter.in,
                message: `Request parameter '${parameter.name}' was removed`
            });

        }

    }

};

// Compare request compatibility between two specifications
export const compareRequestCompatibility = (oldSpec, newSpec) => {

    const changes = [];

    const oldEndpoints = extractEndpoints(oldSpec);
    const newEndpoints = extractEndpoints(newSpec);

    for (const path of Object.keys(oldEndpoints)) {

        if (!newEndpoints[path]) continue;

        for (const method of oldEndpoints[path]) {

            if (!newEndpoints[path].includes(method)) continue;

            const oldOperation = oldSpec.paths[path][method];
            const newOperation = newSpec.paths[path][method];

            compareParameters(
                oldOperation,
                newOperation,
                path,
                method,
                changes
            );

            compareRequestBody(
                oldOperation,
                newOperation,
                path,
                method,
                changes
            );

        }

    }

    return {
        totalChanges: changes.length,
        changes
    };

};