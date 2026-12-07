import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  APPLE_ROOT_CA_G3_PEM,
  APPLE_ROOT_CA_G3_SHA256,
  verifyCertificateChain,
} from './verifyAppleJws';

// Cadena de prueba generada con openssl: root -> intermedio (OID Apple 6.2.1,
// CA) -> hoja (OID Apple 6.11.1). Además una hoja sin OID y un intermedio
// "falso" con los mismos nombres pero firmado por otra clave.
const fixture = (name: string) =>
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', name), 'utf8');
const der = (pem: string) => new X509Certificate(pem).raw.toString('base64');

const root = fixture('root.pem');
const inter = der(fixture('inter.pem'));
const leaf = der(fixture('leaf.pem'));
const leafNoOid = der(fixture('leaf-no-oid.pem'));
const fakeInter = der(fixture('fake-inter.pem'));

test('el root de Apple embebido es válido y es el publicado por Apple', () => {
  const cert = new X509Certificate(APPLE_ROOT_CA_G3_PEM);
  assert.equal(cert.fingerprint256, APPLE_ROOT_CA_G3_SHA256);
  assert.match(cert.subject, /CN=Apple Root CA - G3/);
});

test('acepta una cadena bien firmada, con o sin el root al final', () => {
  assert.equal(
    verifyCertificateChain([leaf, inter], root).subject,
    new X509Certificate(fixture('leaf.pem')).subject,
  );
  assert.ok(verifyCertificateChain([leaf, inter, der(root)], root));
});

test('rechaza una cadena con los mismos nombres pero otra firma', () => {
  assert.throws(() => verifyCertificateChain([leaf, fakeInter], root), /inválida/);
});

test('rechaza una cadena que no termina en el root fijado', () => {
  assert.throws(() => verifyCertificateChain([leaf, inter], APPLE_ROOT_CA_G3_PEM), /inválida/);
});

test('rechaza una hoja sin la extensión de Apple', () => {
  assert.throws(() => verifyCertificateChain([leafNoOid, inter], root), /inválida/);
});

test('rechaza cadenas incompletas o en otro orden', () => {
  assert.throws(() => verifyCertificateChain([leaf], root), /inválida/);
  assert.throws(() => verifyCertificateChain([inter, leaf], root), /inválida/);
});

test('rechaza certificados vencidos', () => {
  assert.throws(
    () => verifyCertificateChain([leaf, inter], root, new Date('2300-01-01')),
    /vencido/,
  );
});
