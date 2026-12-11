import { Request, Response, NextFunction } from "express";
import crypto from "crypto";

/**
 * Valida la firma x-signature del webhook de MercadoPago.
 * Si MP_WEBHOOK_SECRET no está configurado, rechaza (503): sin secreto cualquiera podría disparar
 * sincronizaciones. MP reintenta los webhooks fallidos, así que al configurarlo se recuperan.
 * Template según doc MP: id:[data.id];request-id:[x-request-id];ts:[ts];
 */
export const validateMercadoPagoWebhook = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  // Se lee en cada request (no al importar el módulo) para no depender del orden de carga del .env.
  const WEBHOOK_SECRET = process.env.MP_WEBHOOK_SECRET?.trim();
  if (!WEBHOOK_SECRET) {
    console.error("[webhook/mercadopago] MP_WEBHOOK_SECRET no configurado; webhook rechazado");
    res.status(503).json({ error: "Webhook not configured" });
    return;
  }

  const xSignature = req.headers["x-signature"] as string | undefined;
  const xRequestId = req.headers["x-request-id"] as string | undefined;

  if (!xSignature) {
    res.status(401).json({ error: "Missing webhook signature" });
    return;
  }

  const parts = xSignature.split(",").reduce<Record<string, string>>(
    (acc, part) => {
      const [key, val] = part.split("=");
      if (key && val) acc[key.trim()] = val.trim();
      return acc;
    },
    {}
  );

  const ts = parts.ts;
  const v1 = parts.v1;

  if (!ts || !v1) {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  const dataId =
    req.body?.data?.id ?? req.body?.id ?? req.query?.["data.id"];
  const idStr = dataId != null ? String(dataId).toLowerCase() : "";

  const manifest = `id:${idStr};request-id:${xRequestId ?? ""};ts:${ts};`;
  const expectedHash = crypto
    .createHmac("sha256", WEBHOOK_SECRET)
    .update(manifest)
    .digest("hex");

  const expected = Buffer.from(expectedHash, "utf8");
  const received = Buffer.from(String(v1), "utf8");
  if (
    expected.length !== received.length ||
    !crypto.timingSafeEqual(expected, received)
  ) {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  // MP manda ts en milisegundos en algunas integraciones y en segundos en otras.
  const tsRaw = parseInt(ts, 10);
  const tsNum = tsRaw > 1e12 ? Math.floor(tsRaw / 1000) : tsRaw;
  const now = Math.floor(Date.now() / 1000);
  const maxAge = 300;
  if (Math.abs(now - tsNum) > maxAge) {
    res.status(401).json({ error: "Webhook timestamp expired" });
    return;
  }

  next();
};
