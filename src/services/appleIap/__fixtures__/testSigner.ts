/**
 * Solo para tests: firma JWS como lo haría Apple, con cadenas de prueba generadas con openssl.
 * - "signing": root de prueba (se pasa como rootPem) -> intermedio (OID 6.2.1) -> hoja (OID 6.11.1).
 * - "attacker": misma estructura y OIDs, pero colgada de OTRO root: tiene que rechazarse.
 * Las claves *.test-only-key.pem no protegen nada real.
 */
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompactSign, importPKCS8 } from 'jose';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf8');
const der = (pem: string) => new X509Certificate(pem).raw.toString('base64');

export const TEST_ROOT_PEM = read('signing-root.pem');

const chains = {
  signing: { x5c: [der(read('signing-leaf.pem')), der(read('signing-inter.pem'))], key: read('signing-leaf.test-only-key.pem') },
  attacker: { x5c: [der(read('attacker-leaf.pem')), der(read('attacker-inter.pem'))], key: read('attacker-leaf.test-only-key.pem') },
};

export const signTestJws = async (
  payload: unknown,
  chain: keyof typeof chains = 'signing',
): Promise<string> => {
  const { x5c, key } = chains[chain];
  const privateKey = await importPKCS8(key, 'ES256');
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', x5c })
    .sign(privateKey);
};
