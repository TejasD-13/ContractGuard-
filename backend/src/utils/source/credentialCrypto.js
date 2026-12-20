import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const KEY_VERSION = 1;
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

export class CredentialCryptoError extends Error {
    constructor(code, message, statusCode = 500) {
        super(message);
        this.name = "CredentialCryptoError";
        this.code = code;
        this.statusCode = statusCode;
    }
}

const parseEncryptionKey = (rawKey) => {
    if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
        return null;
    }

    const trimmed = rawKey.trim();

    if (HEX_KEY_PATTERN.test(trimmed)) {
        return Buffer.from(trimmed, "hex");
    }

    const decodedBase64 = Buffer.from(trimmed, "base64");
    if (decodedBase64.length === KEY_BYTES && decodedBase64.toString("base64") === trimmed) {
        return decodedBase64;
    }

    throw new CredentialCryptoError(
        "INVALID_ENCRYPTION_KEY",
        "GITHUB_TOKEN_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex characters or base64",
        500
    );
};

export const isEncryptionKeyConfigured = () => {
    try {
        return parseEncryptionKey(process.env.GITHUB_TOKEN_ENCRYPTION_KEY) !== null;
    } catch {
        return false;
    }
};

export const validateEncryptionKeyConfig = ({ required = false } = {}) => {
    const rawKey = process.env.GITHUB_TOKEN_ENCRYPTION_KEY;
    const key = parseEncryptionKey(rawKey);

    if (!key) {
        if (required) {
            throw new CredentialCryptoError(
                "ENCRYPTION_KEY_MISSING",
                "GITHUB_TOKEN_ENCRYPTION_KEY environment variable is required for GitHub credential storage",
                503
            );
        }
        return { configured: false, valid: true };
    }

    return { configured: true, valid: true };
};

const getActiveKey = () => {
    const key = parseEncryptionKey(process.env.GITHUB_TOKEN_ENCRYPTION_KEY);
    if (!key) {
        throw new CredentialCryptoError(
            "ENCRYPTION_KEY_MISSING",
            "GITHUB_TOKEN_ENCRYPTION_KEY is not configured; cannot store or decrypt GitHub credentials",
            503
        );
    }
    return key;
};

export const encryptSecret = (plaintext) => {
    if (typeof plaintext !== "string" || plaintext.length === 0) {
        throw new CredentialCryptoError(
            "INVALID_SECRET",
            "Secret value must be a non-empty string",
            400
        );
    }

    const key = getActiveKey();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

    const ciphertext = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final()
    ]);
    const authTag = cipher.getAuthTag();

    return {
        ciphertext: ciphertext.toString("base64"),
        iv: iv.toString("base64"),
        authTag: authTag.toString("base64"),
        keyVersion: KEY_VERSION
    };
};

export const decryptSecret = (encryptedPayload) => {
    if (
        !encryptedPayload ||
        typeof encryptedPayload.ciphertext !== "string" ||
        typeof encryptedPayload.iv !== "string" ||
        typeof encryptedPayload.authTag !== "string"
    ) {
        throw new CredentialCryptoError(
            "CORRUPTED_CREDENTIAL",
            "Stored credential payload is malformed",
            500
        );
    }

    const key = getActiveKey();

    try {
        const iv = Buffer.from(encryptedPayload.iv, "base64");
        const authTag = Buffer.from(encryptedPayload.authTag, "base64");
        const ciphertext = Buffer.from(encryptedPayload.ciphertext, "base64");

        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
        decipher.setAuthTag(authTag);

        const decrypted = Buffer.concat([
            decipher.update(ciphertext),
            decipher.final()
        ]);

        return decrypted.toString("utf8");
    } catch {
        throw new CredentialCryptoError(
            "CREDENTIAL_DECRYPTION_FAILED",
            "Failed to decrypt stored GitHub credential",
            500
        );
    }
};

export const redactSecret = (secret) => {
    if (typeof secret !== "string" || secret.length === 0) {
        return "****";
    }
    const suffix = secret.length > 4 ? secret.slice(-4) : "";
    return `****${suffix}`;
};
