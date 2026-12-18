import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { success } from "zod";

const protect = async (req, res, next) => {
    try {
        let token;

        // read token from authorization header
        if(
            req.headers.authorization && 
            req.headers.authorization.startsWith("Bearer ")
        ){
            token = req.headers.authorization.split(" ")[1];
        }

        if(!token){
            return res.status(401).json({
                success: false,
                message: "Not authorized. No token provided"
            });
        }

        // verify jwt
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        //find logged in user
        const user = await User.findById(decoded.id);
        
        if(!user){
            return res.status(401).json({
                success: false,
                message: "User no longer exists."
            });
        }

        // attach user to request
        req.user = user;

        next();

    } catch (error) {
       return res.status(401).json({
            success: false,
            message: "Not authorized. Invalid or expired token."
        });
    }
};

export default protect;