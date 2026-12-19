import multer from "multer";
import path from "path";

const allowedExtension = [".json",".yaml",".yml"];

const allowedMimeTypes = [
    "application/json",
    "text/json",
    "application/yaml",
    "application/x-yaml",
    "text/yaml",
    "text/x-yaml",
    "application/octet-stream"
];

const fileFilter = (req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();

    if(!allowedExtension.includes(extension)){
        return cb(
            new Error("Only JSON and YAML files are allowed"),
            false
        );
    }

    if(!allowedMimeTypes.includes(file.mimetype)){
        return cb(
            new Error("Unsupported file MIME type"),
            false
        );
    }

    cb(null, true);
};

const upload = multer({
    storage: multer.memoryStorage(),

    fileFilter,

    limits: {
        fileSize: 5*1024*1024,
        files:1
    }
});

export const uploadSpecification = upload.single("specification");
