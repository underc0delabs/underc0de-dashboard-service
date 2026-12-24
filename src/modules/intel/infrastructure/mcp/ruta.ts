/**
 * Ruta del servidor MCP de Intelligence. Vive aparte (sin dependencias) porque la usa también
 * src/server/MiddlewaresConfig.ts para que el parser JSON global (límite 100 kB) y el CORS global
 * no toquen este endpoint: el cuerpo lo lee el propio router (hasta 1 MiB) y un OPTIONS recibe
 * 405 como el mcp.php original (sin CORS: los clientes MCP no son navegadores).
 *
 * Sin distinguir mayúsculas y con barra final opcional, igual que el enrutado de Express.
 */
export const MCP_PATH = "/gestion/intel/mcp";
export const MCP_PATH_COMPLETO = `/api/v1${MCP_PATH}`;

export const esRutaMcp = (path: string): boolean => /^\/api\/v1\/gestion\/intel\/mcp\/?$/i.test(String(path ?? "").split("?")[0]);
