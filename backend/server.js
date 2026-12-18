const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();

// middleware
app.use(cors());
app.use(express.json());

// health check route 
app.get("/api/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "ContractGuard API is running",
        timeStamp: new Date().toISOString()
    })
})

// Root route
app.get("/", (req, res) => {
    res.send("Welcome to ContractGuard API");
});

// Server configuration
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`ContractGuard server running on port ${PORT}`);
});