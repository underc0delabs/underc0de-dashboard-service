import fs from "fs";
import path from "path";
import { UptimeSample } from "../core/uptime.js";

/**
 * Último reporte del bot de WhatsApp y la historia de conexión (7 días), en un archivo
 * JSON. Son pocos datos y los escribe un solo proceso: no hace falta una tabla.
 * Ruta: WHATSAPP_BOT_DATA_FILE o data/whatsapp-bot.json (los .json no van al repo).
 */
const FILE = process.env.WHATSAPP_BOT_DATA_FILE || path.join(process.cwd(), "data", "whatsapp-bot.json");
const KEEP_MS = 8 * 86400_000;

interface State {
  snapshot: unknown;
  receivedAt: number | null;
  samples: UptimeSample[];
}

let state: State | null = null;

const load = (): State => {
  if (state) return state;
  try {
    state = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    state = { snapshot: null, receivedAt: null, samples: [] };
  }
  return state!;
};

const save = () => {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, FILE);
};

export const WhatsappBotStore = {
  record(snapshot: unknown, connected: boolean) {
    const s = load();
    const now = Date.now();
    s.snapshot = snapshot;
    s.receivedAt = now;
    s.samples = [...s.samples.filter((x) => now - x.t < KEEP_MS), { t: now, connected }];
    save();
  },
  get(): State {
    return load();
  },
};
