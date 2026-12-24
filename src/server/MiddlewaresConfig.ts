import { Application, Express } from "express";
import express from 'express';
import morgan from "morgan";
import cors from "cors";
import { errorCodesMiddleware } from "../middlewares/ErrorCodes.js";
import { esRutaMcp } from "../modules/intel/infrastructure/mcp/ruta.js";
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
    // El servidor MCP de Intelligence (/api/v1/gestion/intel/mcp) lee su propio cuerpo (hasta 1 MiB)
    // y no usa CORS (un OPTIONS recibe 405, como el mcp.php original): se excluye de estos tres.
    const salvoMcp = (mw: express.RequestHandler): express.RequestHandler => (req, res, next) =>
        esRutaMcp(req.path) ? next() : mw(req, res, next)
    app.use(salvoMcp(cors(corsOptions)))
    
    app.use(salvoMcp(express.json()))
    app.use(salvoMcp(express.urlencoded({extended:true})))
    
    app.use(express.static('public'))
    
}

export default ConfigureServerMiddlewares