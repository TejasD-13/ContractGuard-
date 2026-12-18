import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import connectDB from "./src/config/db.js";
import authRoutes from "./src/routes/authRoutes.js";
import projectRoutes from "./src/routes/projectRoutes.js"

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

// authenication route
app.use("/api/auth", authRoutes);

app.use("/api/projects" , projectRoutes);

app.get("/api/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "ContractGuard API is running",
        timeStamp: new Date().toISOString()
    });
});

app.get("/", (req, res) => {
    res.send("Welcome to ContractGuard API");
});

const PORT = process.env.PORT || 5000;

const startServer = async () => {
    await connectDB();

    app.listen(PORT, () => {
        console.log(`ContractGuard server running on port ${PORT}`);
    });
};

startServer();