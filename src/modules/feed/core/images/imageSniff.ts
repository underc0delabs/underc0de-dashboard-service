/**
 * Tipo y tamaño de una imagen por sus bytes (magic bytes), sin confiar en el nombre ni
 * en el Content-Type que manda el cliente. Solo jpeg, png, gif y webp.
 */
export type ImageKind = "jpeg" | "png" | "gif" | "webp";
export type SniffedImage = { kind: ImageKind; width: number; height: number };

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 20000;

export const sniffImageKind = (buf: Buffer): ImageKind | null => {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 6) {
    const sig = buf.subarray(0, 6).toString("latin1");
    if (sig === "GIF87a" || sig === "GIF89a") return "gif";
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
    return "webp";
  }
  return null;
};

const jpegSize = (buf: Buffer): { width: number; height: number } | null => {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    let marker = buf[i + 1];
    // Relleno 0xFF entre segmentos.
    while (marker === 0xff && i + 2 < buf.length) {
      i += 1;
      marker = buf[i + 1];
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 8 >= buf.length) return null;
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
};

const webpSize = (buf: Buffer): { width: number; height: number } | null => {
  if (buf.length < 30) return null;
  const chunk = buf.subarray(12, 16).toString("latin1");
  if (chunk === "VP8 ") {
    // Frame clave: firma 9d 01 2a y después ancho/alto de 14 bits.
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
};

export const sniffImage = (buf: Buffer): SniffedImage | null => {
  const kind = sniffImageKind(buf);
  if (!kind) return null;
  let size: { width: number; height: number } | null = null;
  try {
    if (kind === "png") {
      if (buf.length >= 24 && buf.subarray(12, 16).toString("latin1") === "IHDR") {
        size = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }
    } else if (kind === "gif") {
      if (buf.length >= 10) size = { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    } else if (kind === "jpeg") {
      size = jpegSize(buf);
    } else {
      size = webpSize(buf);
    }
  } catch {
    size = null;
  }
  if (!size) return null;
  if (size.width < 1 || size.height < 1 || size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE) return null;
  return { kind, ...size };
};
