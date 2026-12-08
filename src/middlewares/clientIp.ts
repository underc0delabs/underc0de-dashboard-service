import type { Request } from "express";

/**
 * Clave de IP para límites por cliente. Requiere `trust proxy` = loopback: nginx (en el
 * mismo host) pone la IP real que le da Cloudflare (CF-Connecting-IP, solo aceptada desde
 * rangos de Cloudflare). IPv6 se agrupa por /64, porque cualquiera tiene millones de
 * direcciones dentro de su /64 y podría esquivar el límite rotándolas.
 */
export const clientIpKey = (ip: string | undefined): string => {
  if (!ip) return "unknown";
  const v4mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4mapped) return v4mapped[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
};

export const clientIp = (req: Request): string => clientIpKey(req.ip);
