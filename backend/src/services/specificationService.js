import SwaggerParser from "@apidevtools/swagger-parser";
import { load } from "js-yaml";

// Parse and validate uploaded OpenAPI specification
export const parseAndValidateSpecification = async (
    fileBuffer,
    format
) => {
    if (!fileBuffer || fileBuffer.length === 0) {
        throw new Error("Uploaded file is Empty");
    }

    const content = fileBuffer.toString("utf-8");

    let parsed;

    // Step 1: Parse JSON or YAML
    try {
        if (format === "json") {
            parsed = JSON.parse(content);
        } else if (format === "yaml") {
            parsed = load(content);
        } else {
            throw new Error("Unsupported specification format");
        }
    } catch (error) {
        throw new Error(`Invalid ${format.toUpperCase()}: ${error.message}`);
    }

    // Step 2: Ensure document is an object
    if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
    ) {
        throw new Error("Specification must be a valid object");
    }

    // Step 3: Validate OpenAPI document
    let validated;

    try {
        validated = await SwaggerParser.validate(parsed, {
            resolve: {
                file: false,
                http: false
            }
        });
    } catch (error) {
        throw new Error(`Invalid OpenAPI specification: ${error.message}`);
    }

    // Step 4: Check supported OpenAPI version
    const openApiVersion = validated.openapi;

    if (
        typeof openApiVersion !== "string" ||
        !/^3\.(0|1)\.\d+$/.test(openApiVersion)
    ) {
        throw new Error(
            "Only OpenAPI 3.0.x and 3.1.x specifications are supported"
        );
    }

    // Step 5: Extract metadata
    const metadata = {
        openApiVersion,
        title: validated.info?.title,
        specVersion: validated.info?.version
    };

    if (!metadata.title || !metadata.specVersion) {
        throw new Error(
            "OpenAPI document must contain info.title and info.version"
        );
    }

    return {
        parsed,
        metadata
    };
};