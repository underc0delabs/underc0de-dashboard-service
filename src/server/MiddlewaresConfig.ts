import { Application, Express } from "express";
import express from 'express';
import morgan from "morgan";
import cors from "cors";
import { errorCodesMiddleware } from "../middlewares/ErrorCodes.js";
const ConfigureServerMiddlewares = (app: Application) => {
    app.use(morgan('dev'))
    // Antes que todo: cualquier error que se responda lleva code y ref.
    app.use(errorCodesMiddleware)
    const corsOrigin = process.env.CORS_ORIGIN?.trim();
    const corsOptions = {
        origin: corsOrigin ? corsOrigin.split(',').map((o: string) => o.trim()) : '*',
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        optionsSuccessStatus: 200
    };
    app.use(cors(corsOptions))
    
    app.use(express.json())
    app.use(express.urlencoded({extended:true}))
    
    app.use(express.static('public'))
    
}

export default ConfigureServerMiddlewares