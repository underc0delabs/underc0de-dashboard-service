/**
 * Disponibilidad del bot de WhatsApp a partir de sus reportes (uno cada ~5 min).
 *
 * Cada reporte dice si el bot estaba conectado a WhatsApp. Un hueco sin reportes de más
 * de MAX_GAP_MS cuenta como caído (la Raspberry o el bot no estaban andando).
 */
export interface UptimeSample {
  t: number; // ms
  connected: boolean;
}

export const MAX_GAP_MS = 15 * 60_000;

/** Milisegundos conectado y total observado en [from, to). */
export const connectedMs = (samples: UptimeSample[], from: number, to: number) => {
  let up = 0;
  const sorted = samples.filter((s) => s.t < to).sort((a, b) => a.t - b.t);
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const next = i + 1 < sorted.length ? sorted[i + 1].t : to;
    // Cada muestra vale hasta la siguiente, como mucho MAX_GAP_MS
    const start = Math.max(s.t, from);
    const end = Math.min(next, s.t + MAX_GAP_MS, to);
    if (s.connected && end > start) up += end - start;
  }
  return { up, total: Math.max(0, to - from) };
};

export const uptimePct = (samples: UptimeSample[], from: number, to: number): number | null => {
  const first = samples.reduce((m, s) => Math.min(m, s.t), Infinity);
  if (!Number.isFinite(first) || first >= to) return null;
  // Antes del primer reporte no hay datos: no cuenta como caído
  const realFrom = Math.max(from, first);
  const { up, total } = connectedMs(samples, realFrom, to);
  return total > 0 ? Math.round((up / total) * 1000) / 10 : null;
};

/** Disponibilidad por día (zona de Argentina, UTC-3) de los últimos `days` días. */
export const dailyUptime = (samples: UptimeSample[], now: number, days = 7) => {
  const OFFSET = -3 * 3600_000;
  const local = new Date(now + OFFSET);
  const todayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - OFFSET;
  const out: { date: string; pct: number | null }[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const from = todayStart - d * 86400_000;
    const to = Math.min(from + 86400_000, now);
    out.push({ date: new Date(from + OFFSET).toISOString().slice(0, 10), pct: uptimePct(samples, from, to) });
  }
  return out;
};
