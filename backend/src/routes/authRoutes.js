import express from "express";

import { registerUser, loginUser, getCurrentUser } from "../controllers/authController.js";
import protect from "../middleware/authMiddleware.js";
import { loginSchema, registerSchema } from "../validators/authValidator.js";

import validate from "../middleware/validate.js";



const router = express.Router();

// register 
router.post("/register", validate(registerSchema), registerUser);

// login 
router.post("/login", validate(loginSchema), loginUser);

router.get("/me", protect, getCurrentUser);

export default router;