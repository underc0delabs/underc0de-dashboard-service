import { isIP } from "node:net";

/**
 * ¿Se puede conectar a esta IP desde el servidor? Solo unicast público. Es la defensa
 * contra SSRF de la vista previa de links: se valida la IP ya resuelta (no el nombre).
 *
 * IPv4 rechazadas: 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16 (link-local, metadata
 * de nubes), 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15,
 * 198.51.100/24, 203.0.113/24, 224/4 (multicast), 240/4 (reservada) y 255.255.255.255.
 *
 * IPv6: solo 2000::/3 (unicast global), y dentro de ese rango se rechazan 2001::/23
 * (protocolos IETF: Teredo, ORCHID…), 2001:db8::/32 (documentación) y 2002::/16 (6to4,
 * que embebe una IPv4 cualquiera). Todo lo demás queda fuera: ::, ::1, ::ffff:0:0/96
 * (IPv4 mapeada), 64:ff9b::/96 (NAT64), fc00::/7 (ULA), fe80::/10 (link-local),
 * fec0::/10, ff00::/8 (multicast), etc.
 */

const IPV4_BLOCKED: Array<[number, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
].map(([base, bits]) => [ipv4ToInt(base as string) as number, bits as number]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export const isPublicIpv4 = (ip: string): boolean => {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  for (const [base, bits] of IPV4_BLOCKED) {
    const size = 2 ** (32 - bits);
    if (n >= base && n < base + size) return false;
  }
  return true;
};

/** IPv6 → 8 grupos de 16 bits. null si no es una IPv6 válida. Acepta la cola IPv4 (::ffff:1.2.3.4). */
export const parseIpv6 = (raw: string): number[] | null => {
  let ip = raw.toLowerCase();
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (isIP(ip) !== 6) return null;
  const lastColon = ip.lastIndexOf(":");
  const maybeV4 = ip.slice(lastColon + 1);
  if (maybeV4.includes(".")) {
    // La cola IPv4 se reescribe como dos grupos hex: ::ffff:1.2.3.4 → ::ffff:102:304.
    const n = ipv4ToInt(maybeV4);
    if (n === null) return null;
    ip = `${ip.slice(0, lastColon + 1)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const want = 8;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const toGroups = (s: string) => (s === "" ? [] : s.split(":").map((g) => parseInt(g, 16)));
  let groups: number[];
  if (halves.length === 2) {
    const left = toGroups(halves[0]);
    const right = toGroups(halves[1]);
    const fill = want - left.length - right.length;
    if (fill < 0) return null;
    groups = [...left, ...Array(fill).fill(0), ...right];
  } else {
    groups = toGroups(ip);
  }
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups;
};

export const isPublicIpv6 = (ip: string): boolean => {
  const g = parseIpv6(ip);
  if (!g) return false;
  // Solo unicast global 2000::/3.
  if ((g[0] & 0xe000) !== 0x2000) return false;
  // 2001::/23 (incluye Teredo 2001::/32) y 2001:db8::/32.
  if (g[0] === 0x2001 && (g[1] & 0xfe00) === 0) return false;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
  // 6to4.
  if (g[0] === 0x2002) return false;
  return true;
};

/** IP literal (v4 o v6) segura para conectarse. Cualquier otra cosa (nombres, basura) → false. */
export const isPublicIp = (ip: string): boolean => {
  const family = isIP(ip.split("%")[0]);
  if (family === 4) return isPublicIpv4(ip);
  if (family === 6) return isPublicIpv6(ip);
  return false;
};
