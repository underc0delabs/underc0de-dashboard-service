import test from "node:test";
import assert from "node:assert/strict";
import { sniffImage, sniffImageKind } from "./imageSniff.js";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

const gif = (w: number, h: number) => {
  const b = Buffer.alloc(13);
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
};

const jpeg = (w: number, h: number) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    // APP0 de 16 bytes
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    Buffer.alloc(14),
    // SOF0
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03]),
    Buffer.alloc(12),
  ]);

const webpVp8x = (w: number, h: number) => {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(22, 4);
  b.write("WEBP", 8, "latin1");
  b.write("VP8X", 12, "latin1");
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
};

test("detecta jpeg, png, gif y webp por magic bytes, con su tamaño", () => {
  assert.deepEqual(sniffImage(png(1200, 800)), { kind: "png", width: 1200, height: 800 });
  assert.deepEqual(sniffImage(gif(10, 20)), { kind: "gif", width: 10, height: 20 });
  assert.deepEqual(sniffImage(jpeg(640, 480)), { kind: "jpeg", width: 640, height: 480 });
  assert.deepEqual(sniffImage(webpVp8x(2048, 1536)), { kind: "webp", width: 2048, height: 1536 });
});

test("rechaza lo que no es imagen aunque diga serlo", () => {
  assert.equal(sniffImageKind(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(sniffImage(Buffer.from("<?php system($_GET['c']); ?>")), null);
  assert.equal(sniffImage(Buffer.from("%PDF-1.7")), null);
  assert.equal(sniffImage(Buffer.from("MZ\x90\x00")), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  // Firma válida pero truncada o con dimensiones absurdas.
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff])), null);
  assert.equal(sniffImage(png(0, 10)), null);
  assert.equal(sniffImage(png(100000, 10)), null);
  const riffNotWebp = webpVp8x(10, 10);
  riffNotWebp.write("AVI ", 8, "latin1");
  assert.equal(sniffImage(riffNotWebp), null);
});
