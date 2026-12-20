// Migration rules for detected API changes

const MIGRATION_RULES = {

    ENDPOINT_REMOVED: {
        title: "Migrate from the removed endpoint",
        description: "This API endpoint no longer exists in the new specification.",
        actions: [
            "Identify whether another endpoint provides equivalent functionality.",
            "Update applications that depend on the removed endpoint.",
            "Consider retaining the previous endpoint temporarily if existing consumers still require it.",
            "Test affected integrations against the new API version."
        ]
    },

    METHOD_REMOVED: {
        title: "Replace the removed HTTP method",
        description: "The HTTP method is no longer supported by this endpoint.",
        actions: [
            "Check which HTTP methods are supported by the updated endpoint.",
            "Update client requests to use a supported method where appropriate.",
            "Review whether the operation's behavior has changed.",
            "Test the updated integration."
        ]
    },

    REQUEST_PROPERTY_ADDED: {
        title: "Review the newly added request property",
        description: "A new property has been introduced into the request schema.",
        actions: [
            "Check whether the new property is required.",
            "Update request payloads if the property is required.",
            "Update client-side request models and validation.",
            "Test requests against the new specification."
        ]
    },

    REQUEST_PROPERTY_REMOVED: {
        title: "Remove the obsolete request property",
        description: "A property previously accepted in the request schema has been removed.",
        actions: [
            "Remove references to the property from client request models.",
            "Update request serialization logic.",
            "Check whether existing integrations still send the removed property.",
            "Test updated request payloads."
        ]
    },

    REQUEST_PROPERTY_TYPE_CHANGED: {
        title: "Update request property type",
        description: "The data type of a request property has changed.",
        actions: [
            "Update the corresponding client-side data type.",
            "Modify request serialization and validation.",
            "Review existing stored values and conversions where applicable.",
            "Test requests using the new data type."
        ]
    },

    REQUEST_PROPERTY_REQUIRED: {
        title: "Provide the newly required property",
        description: "A previously optional request property is now mandatory.",
        actions: [
            "Include the property in all applicable requests.",
            "Update client-side validation.",
            "Provide a suitable value wherever requests are constructed.",
            "Test requests that previously omitted the property."
        ]
    },

    REQUEST_PROPERTY_OPTIONAL: {
        title: "Review the optional request property",
        description: "A previously required request property is now optional.",
        actions: [
            "Review whether clients still need to send the property.",
            "Update request validation to reflect the new optional behavior.",
            "Test requests both with and without the property."
        ]
    },

    REQUEST_BODY_ADDED: {
        title: "Review the new request body",
        description: "Request body content has been added to the operation.",
        actions: [
            "Review the new request body schema.",
            "Check whether the request body is required.",
            "Update client request construction if necessary.",
            "Test the operation with the supported content type."
        ]
    },

    REQUEST_BODY_REMOVED: {
        title: "Review the removed request body",
        description: "Previously supported request body content is no longer available.",
        actions: [
            "Review the new operation contract.",
            "Remove obsolete request body content from clients where necessary.",
            "Check whether the operation accepts alternative input.",
            "Test the updated request."
        ]
    },

    REQUEST_BODY_REQUIRED: {
        title: "Provide the required request body",
        description: "The operation now requires a request body.",
        actions: [
            "Ensure every applicable request includes a body.",
            "Update client request construction.",
            "Add request validation.",
            "Test requests that previously omitted the body."
        ]
    },

    REQUEST_PARAMETER_ADDED: {
        title: "Review the new request parameter",
        description: "A new parameter has been added to the operation.",
        actions: [
            "Check the parameter location and whether it is required.",
            "Update client request construction if necessary.",
            "Update parameter validation.",
            "Test requests using the updated parameter."
        ]
    },

    REQUEST_PARAMETER_REQUIRED: {
        title: "Provide the newly required parameter",
        description: "A previously optional parameter is now required.",
        actions: [
            "Include the parameter in applicable requests.",
            "Update client-side validation.",
            "Update URL, query, or header construction as appropriate.",
            "Test requests that previously omitted the parameter."
        ]
    },

    REQUEST_PARAMETER_TYPE_CHANGED: {
        title: "Update request parameter type",
        description: "The data type of a request parameter has changed.",
        actions: [
            "Update the client-side parameter type.",
            "Modify parameter serialization and validation.",
            "Check URL, query, or header formatting as applicable.",
            "Test the updated requests."
        ]
    },

    REQUEST_PARAMETER_REMOVED: {
        title: "Review the removed request parameter",
        description: "A previously supported parameter has been removed.",
        actions: [
            "Remove obsolete parameter references from clients.",
            "Update URL, query, or header construction as appropriate.",
            "Check existing integrations for continued use of the parameter.",
            "Test requests without the removed parameter."
        ]
    },

    RESPONSE_PROPERTY_REMOVED: {
        title: "Update response property handling",
        description: "A property previously returned in the response has been removed.",
        actions: [
            "Remove references to the property from client response models.",
            "Update application logic that reads the property.",
            "Review UI components and business logic using the property.",
            "Test response parsing against the new specification."
        ]
    },

    RESPONSE_PROPERTY_TYPE_CHANGED: {
        title: "Update response property type",
        description: "The data type of a response property has changed.",
        actions: [
            "Update client-side response models.",
            "Modify parsing and type conversion logic.",
            "Review application logic using the property.",
            "Test response handling with the new data type."
        ]
    },

    RESPONSE_STATUS_REMOVED: {
        title: "Handle the removed response status",
        description: "An HTTP response status previously documented by the API has been removed.",
        actions: [
            "Review application handling for the removed status code.",
            "Update response handling logic.",
            "Check whether the API uses another documented status for the same scenario.",
            "Test relevant success and error scenarios."
        ]
    },

    RESPONSE_CONTENT_REMOVED: {
        title: "Update response content handling",
        description: "A previously documented response content type has been removed.",
        actions: [
            "Review the response content types supported by the new specification.",
            "Update client response parsing where necessary.",
            "Check whether an alternative content type is available.",
            "Test response handling."
        ]
    },

    RESPONSE_PROPERTY_OPTIONAL: {
        title: "Guard against missing response property",
        description: "A previously required response property is now optional and may be omitted by the API.",
        actions: [
            "Add null/undefined checks before accessing the property in client code.",
            "Provide safe fallback defaults where the UI or business logic expects a value.",
            "Update TypeScript types or response validation schemas to mark the field optional.",
            "Test response handling when the property is omitted."
        ]
    },

    REQUEST_PROPERTY_NULLABILITY_CHANGED: {
        title: "Review request property nullability change",
        description: "Whether null values are accepted for this request property has changed.",
        actions: [
            "Check whether null values are now rejected (breaking) or newly permitted.",
            "Ensure clients do not send null when the property is no longer nullable.",
            "Update request validation schemas and TypeScript types.",
            "Test requests with and without null values as applicable."
        ]
    },

    RESPONSE_PROPERTY_NULLABILITY_CHANGED: {
        title: "Guard against response property nullability change",
        description: "Whether null values may be returned for this response property has changed.",
        actions: [
            "Add null guards before dereferencing or formatting the response property if it became nullable.",
            "Update TypeScript types and client response models to match the new nullability contract.",
            "Test client rendering and parsing when the property is null."
        ]
    },

    REQUEST_COMPOSITION_CHANGED: {
        title: "Review request schema composition change",
        description: "One or more oneOf/anyOf/allOf alternatives in the request schema changed. Manual review is required because valid payloads may be ambiguous.",
        actions: [
            "Inspect the added, removed, or modified composition branches in the proposed OpenAPI specification.",
            "Verify every request payload shape sent by clients still satisfies at least one valid branch.",
            "Update client-side union types, discriminators, and validation rules accordingly.",
            "Test representative payloads for each supported branch."
        ]
    },

    RESPONSE_COMPOSITION_CHANGED: {
        title: "Review response schema composition change",
        description: "One or more oneOf/anyOf/allOf alternatives in the response schema changed. Manual review is required because consumer handling depends on runtime variants.",
        actions: [
            "Inspect the added, removed, or modified composition branches in the proposed OpenAPI specification.",
            "Update client response narrowing, switch/discriminator handling, and fallback branches.",
            "Update TypeScript union types and runtime response validators.",
            "Test response parsing against each possible variant."
        ]
    }

};


// Generate migration suggestions from comparison changes

export const generateMigrationSuggestions = (changes) => {

    if (!Array.isArray(changes)) {
        throw new Error("Changes must be provided as an array");
    }

    const suggestions = [];
    const unsupportedChanges = [];

    for (const change of changes) {

        // Non-breaking changes do not require migration actions.
        if (change.severity === "NON_BREAKING") {
            continue;
        }

        const rule = MIGRATION_RULES[change.type];

        // Keep track of changes without a defined migration rule.
        if (!rule) {

            unsupportedChanges.push({
                type: change.type,
                severity: change.severity,
                path: change.path,
                method: change.method ?? null,
                message: change.message
            });

            continue;
        }

        suggestions.push({

            changeType: change.type,

            severity: change.severity,

            path: change.path,

            method: change.method ?? null,

            property: change.property ?? null,

            parameter: change.parameter ?? null,

            title: rule.title,

            description: rule.description,

            actions: [...rule.actions]

        });

    }

    return {

        totalSuggestions: suggestions.length,

        totalUnsupportedChanges: unsupportedChanges.length,

        suggestions,

        unsupportedChanges

    };

};