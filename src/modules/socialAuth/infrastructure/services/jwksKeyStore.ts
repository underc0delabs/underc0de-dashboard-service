import crypto, { KeyObject } from "crypto";

export type Jwk = { kid: string; kty: string; alg?: string; n: string; e: string; use?: string };

export type JwksFetcher = () => Promise<Jwk[]>;

const JWKS_CACHE_MS = 60 * 60 * 1000;
const JWKS_MIN_REFRESH_MS = 60 * 1000;

/**
 * Claves públicas de un proveedor (JWKS de Apple o Google). Se cachean una
 * hora y se vuelven a pedir si llega un `kid` desconocido (rotan las claves).
 */
export const createJwksKeyStore = (fetchKeys: JwksFetcher) => {
  let cache: { keys: Map<string, KeyObject>; at: number } | null = null;

  const load = async (): Promise<Map<string, KeyObject>> => {
    const jwks = await fetchKeys();
    const keys = new Map<string, KeyObject>();
    for (const jwk of jwks) {
      if (jwk?.kty !== "RSA" || !jwk.kid) continue;
      // Node >= 15.12 importa JWK directo (prod corre Node 16): sin jose ni WebCrypto.
      keys.set(jwk.kid, crypto.createPublicKey({ key: jwk as any, format: "jwk" }));
    }
    cache = { keys, at: Date.now() };
    return keys;
  };

  return async (kid: string): Promise<KeyObject | null> => {
    const fresh = cache && Date.now() - cache.at < JWKS_CACHE_MS;
    let keys = fresh ? cache!.keys : await load();
    // kid desconocido: se recargan las claves, pero como mucho una vez por
    // minuto (si no, tokens con kid inventados harían pedir el JWKS en cada pedido).
    if (!keys.has(kid) && fresh && Date.now() - cache!.at >= JWKS_MIN_REFRESH_MS) {
      keys = await load();
    }
    return keys.get(kid) ?? null;
  };
};

