/**
 * Underc0de Intelligence: configuración desde el entorno (antes constantes INTEL_* de config.php).
 * Se lee en cada llamada (no al importar) para que los tests puedan cambiar process.env.
 *
 * Secretos (nunca se loguean ni se devuelven al panel): INTEL_PUENTE_SECRETO, INTEL_FORO_MCP_KEY,
 * INTEL_CLAUDE_API_KEY y el archivo JSON de la cuenta de servicio de Google.
 */
const str = (name: string, def = ""): string => String(process.env[name] ?? def).trim();
const num = (name: string, def: number): number => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
};
const bool = (name: string, def: boolean): boolean => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
};

export const intelConfig = {
  /** Módulo encendido (INTEL_HABILITADO). Por defecto sí. */
  habilitado: () => bool("INTEL_HABILITADO", true),
  zonaHoraria: () => str("INTEL_ZONA_HORARIA", "America/Argentina/Buenos_Aires"),
  cacheMin: () => Math.max(1, Math.floor(num("INTEL_CACHE_MIN", 15))),
  urlForo: () => str("INTEL_URL_FORO", "https://underc0de.org/foro"),
  sitioUrl: () => str("INTEL_SITIO_URL", "https://underc0de.org/"),

  // Puente del foro (u0intel-bridge)
  puenteUrl: () => str("INTEL_PUENTE_URL", "https://underc0de.org/u0intel/"),
  puenteSecreto: () => str("INTEL_PUENTE_SECRETO"),
  /** Solo para pruebas locales: permite http:// en el puente, Google y el MCP del foro. */
  permitirHttp: () => bool("INTEL_PERMITIR_HTTP", false),

  // Google (cuenta de servicio, solo lectura)
  googleCredenciales: () => str("INTEL_GOOGLE_CREDENCIALES"),
  ga4Propiedad: () => str("INTEL_GA4_PROPIEDAD"),
  gscSitio: () => str("INTEL_GSC_SITIO"),
  googleUrl: (cual: "token" | "ga4" | "gsc"): string => {
    const def = {
      token: "https://oauth2.googleapis.com/token",
      ga4: "https://analyticsdata.googleapis.com/v1beta",
      gsc: "https://searchconsole.googleapis.com/webmasters/v3",
    }[cual];
    return str(`INTEL_GOOGLE_URL_${cual.toUpperCase()}`, def) || def;
  },

  // MCP del foro (publicar / editar con el clic de un admin)
  foroMcpUrl: () => str("INTEL_FORO_MCP_URL", "https://underc0de.org/foro/mcp.php"),
  foroMcpKey: () => str("INTEL_FORO_MCP_KEY"),

  // Agentes (API de Claude)
  claudeApiKey: () => str("INTEL_CLAUDE_API_KEY"),
  claudeModelo: () => str("INTEL_CLAUDE_MODELO", "claude-opus-5-5") || "claude-opus-5-5",
  claudeEsfuerzo: () => str("INTEL_CLAUDE_ESFUERZO", "high") || "high",
  claudeUrl: () => str("INTEL_CLAUDE_URL", "https://api.anthropic.com/v1/messages"),
  agentesTopeUsd: () => num("INTEL_AGENTES_TOPE_USD", 10),
  agentesMensualUsd: () => num("INTEL_AGENTES_MENSUAL_USD", 50),
  /** Informe de mejora automático el día 1 (lo encola el cron mensual). */
  agentesAutomatico: () => bool("INTEL_AGENTES_AUTOMATICO", true),
  /** Verificar con HEAD que las imágenes de los borradores existen (desactivable en tests). */
  verificarImagenes: () => bool("INTEL_IMG_VERIFICAR", true),

  // Tareas programadas (proceso aparte: ver src/jobs/intelWorker.ts). Apagadas por defecto hasta el corte.
  cronHabilitado: () => bool("INTEL_CRON_ENABLED", false),
  workerHabilitado: () => bool("INTEL_WORKER_ENABLED", false),
};

export const puenteConfigurado = (): boolean => {
  const url = intelConfig.puenteUrl();
  const secreto = intelConfig.puenteSecreto();
  return (
    url !== "" &&
    (url.startsWith("https://") || (intelConfig.permitirHttp() && url.startsWith("http://"))) &&
    secreto.length >= 64 &&
    /^[0-9a-fA-F]+$/.test(secreto)
  );
};

export const claudeConfigurado = (): boolean => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(intelConfig.claudeApiKey());
export const foroMcpConfigurado = (): boolean => intelConfig.foroMcpKey() !== "";
