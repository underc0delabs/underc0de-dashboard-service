import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../dependencyManager.js";
import { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requirePanelAccess } from "../../../middlewares/RequirePanelAccess.js";
import { escapeHtml } from "../../../helpers/publicProfilePage.js";
import { AUDIENCE_LABELS, AUDIENCES, normalizeEmail, validateCampaignInput } from "../core/campaignInput.js";
import { publicConfigView, readMailConfig } from "../core/mailConfig.js";
import { verifyUnsubscribeToken } from "../core/unsubscribeToken.js";
import { emailCampaignRepository as repo } from "./emailCampaignRepository.js";
import { previewEmail, sendTestEmail, SendingDisabledError } from "./emailSender.js";

/**
 * Panel (solo rol Admin): campañas de mail de reactivación.
 * Público: página de baja (/api/v1/mail/unsubscribe), con token firmado.
 *
 * Nada envía mails si MAIL_SENDING_ENABLED no es "true" (ni pruebas ni campañas).
 * Para arrancar una campaña el panel tiene que repetir la cantidad exacta de
 * destinatarios (confirmCount): evita envíos masivos por un clic accidental.
 */

const ok = (res: Response, result: unknown, msg = "OK", status = 200) =>
  res.status(status).json({ status, success: true, msg, result });
const fail = (res: Response, status: number, msg: string, extra: Record<string, unknown> = {}) =>
  res.status(status).json({ status, success: false, msg, ...extra });

const parseId = (value: unknown): number | null => {
  const s = String(value ?? "");
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
};

const adminId = (req: Request): number | null => {
  const id = Number((req as any).auth?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

// Pruebas: como mucho 10 por hora por admin (memoria del proceso; hay una sola instancia).
const testSends = new Map<string, number[]>();
const allowTestSend = (key: string) => {
  const now = Date.now();
  const recent = (testSends.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= 10) return false;
  recent.push(now);
  testSends.set(key, recent);
  return true;
};

const handle =
  (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof SendingDisabledError) {
        return fail(res, 409, "El envío de mails está apagado o incompleto", { missing: error.missing });
      }
      console.error("[email-campaigns]", error instanceof Error ? error.message : error);
      return fail(res, 500, "Error interno");
    }
  };

const getEmailCampaignRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  // Admin o el permiso "mails" (ver panelRoutePermissions.ts).
  const admin = [jwtValidator, requirePanelAccess] as any[];
  const router = Router();
  const base = "/email-campaigns";

  router.get(`${base}/config`, admin, handle(async (_req, res) => {
    ok(res, { ...publicConfigView(readMailConfig()), audiences: AUDIENCES.map((key) => ({ key, label: AUDIENCE_LABELS[key] })) });
  }));

  router.get(`${base}/audiences`, admin, handle(async (_req, res) => {
    const { minDaysBetween } = readMailConfig();
    const counts = [];
    for (const key of AUDIENCES) counts.push({ key, label: AUDIENCE_LABELS[key], count: await repo.countAudience(key, minDaysBetween) });
    ok(res, counts);
  }));

  router.post(`${base}/preview`, admin, handle(async (req, res) => {
    const parsed = validateCampaignInput({ name: "vista previa", audience: "all", ...req.body });
    if (!parsed.ok) return fail(res, 400, "Datos inválidos", { errors: parsed.errors });
    ok(res, previewEmail(parsed.value));
  }));

  router.get(base, admin, handle(async (_req, res) => ok(res, await repo.list())));

  router.post(base, admin, handle(async (req, res) => {
    const parsed = validateCampaignInput(req.body);
    if (!parsed.ok) return fail(res, 400, "Datos inválidos", { errors: parsed.errors });
    const id = await repo.create(parsed.value, adminId(req));
    ok(res, await repo.get(id), "Borrador creado", 201);
  }));

  router.get(`${base}/:id`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    const campaign = id ? await repo.get(id) : null;
    if (!campaign) return fail(res, 404, "Campaña inexistente");
    ok(res, campaign);
  }));

  router.patch(`${base}/:id`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return fail(res, 404, "Campaña inexistente");
    const parsed = validateCampaignInput(req.body);
    if (!parsed.ok) return fail(res, 400, "Datos inválidos", { errors: parsed.errors });
    if (!(await repo.updateDraft(id, parsed.value))) return fail(res, 409, "Solo se pueden editar borradores");
    ok(res, await repo.get(id), "Borrador actualizado");
  }));

  router.delete(`${base}/:id`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !(await repo.deleteDraft(id))) return fail(res, 409, "Solo se pueden borrar borradores");
    ok(res, null, "Borrador eliminado");
  }));

  router.get(`${base}/:id/preview`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    const campaign = id ? await repo.get(id) : null;
    if (!campaign) return fail(res, 404, "Campaña inexistente");
    ok(res, previewEmail(campaign));
  }));

  router.get(`${base}/:id/audience-count`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    const campaign = id ? await repo.get(id) : null;
    if (!campaign) return fail(res, 404, "Campaña inexistente");
    const count = await repo.countAudience(campaign.audience, readMailConfig().minDaysBetween);
    ok(res, { audience: campaign.audience, count });
  }));

  router.post(`${base}/:id/test`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    const campaign = id ? await repo.get(id) : null;
    if (!campaign) return fail(res, 404, "Campaña inexistente");
    const to = normalizeEmail(req.body?.email);
    if (!to) return fail(res, 400, "Email de prueba inválido");
    if (!allowTestSend(String(adminId(req)))) return fail(res, 429, "Demasiadas pruebas: esperá una hora");
    console.info(`[email-campaigns] prueba de la campaña ${id} por admin ${adminId(req)} a *@${to.split("@")[1]}`);
    const { messageId } = await sendTestEmail(campaign, to, typeof req.body?.name === "string" ? req.body.name.slice(0, 40) : null);
    ok(res, { messageId }, "Prueba enviada");
  }));

  router.post(`${base}/:id/start`, admin, handle(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return fail(res, 404, "Campaña inexistente");
    const config = readMailConfig();
    const view = publicConfigView(config);
    if (!view.ready) return fail(res, 409, "El envío de mails está apagado o incompleto", { missing: view.missing });
    const confirmCount = Number(req.body?.confirmCount);
    if (!Number.isSafeInteger(confirmCount) || confirmCount <= 0) return fail(res, 400, "Falta confirmar la cantidad de destinatarios");
    const result = await repo.startDraft(id, config.minDaysBetween, confirmCount);
    if (!result.ok) {
      const msgs: Record<string, string> = {
        not_found: "Campaña inexistente",
        not_draft: "La campaña ya no es un borrador",
        empty: "No hay destinatarios para esta audiencia",
        count_mismatch: "La cantidad de destinatarios cambió: revisala y confirmá de nuevo",
      };
      return fail(res, result.reason === "not_found" ? 404 : 409, msgs[result.reason] ?? "No se pudo iniciar", { total: result.total });
    }
    console.info(`[email-campaigns] campaña ${id} iniciada por admin ${adminId(req)}: ${result.total} destinatarios`);
    ok(res, await repo.get(id), "Envío iniciado");
  }));

  const transition = (path: string, from: string[], to: string, msg: string) =>
    router.post(`${base}/:id/${path}`, admin, handle(async (req, res) => {
      const id = parseId(req.params.id);
      if (!id || !(await repo.setStatus(id, from, to))) return fail(res, 409, "No se puede en el estado actual");
      console.info(`[email-campaigns] campaña ${id} -> ${to} por admin ${adminId(req)}`);
      ok(res, await repo.get(id), msg);
    }));
  transition("pause", ["sending"], "paused", "Envío pausado");
  transition("resume", ["paused"], "sending", "Envío reanudado");
  transition("cancel", ["draft", "sending", "paused"], "canceled", "Campaña cancelada");

  return router;
};

// ---------------- Baja pública ----------------

const page = (title: string, inner: string) => `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>body{margin:0;background:#0b1220;color:#d7dee8;font-family:Arial,Helvetica,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{max-width:440px;margin:24px;padding:32px;background:#121c2e;border-radius:16px;text-align:center}
h1{color:#fff;font-size:22px}button{background:#ff7a18;color:#fff;border:0;border-radius:10px;padding:14px 28px;font-size:16px;font-weight:bold;cursor:pointer}
.brand{color:#1488cc;font-weight:bold;letter-spacing:1px}</style></head>
<body><main><div class="brand">UNDERC0DE</div>${inner}</main></body></html>`;

const sendPage = (res: Response, status: number, title: string, inner: string) => {
  res.set({
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.status(status).type("html").send(page(title, inner));
};

const maskEmail = (email: string) => {
  const [user, domain] = email.split("@");
  const visible = user.length > 4 ? 2 : 1;
  return `${user.slice(0, visible)}${"*".repeat(Math.max(3, Math.min(6, user.length - visible)))}@${domain}`;
};

const INVALID = `<h1>Enlace inválido</h1><p>Este enlace de baja no es válido. Si querés dejar de recibir mails, respondé cualquiera de ellos y te sacamos de la lista.</p>`;

export const UnsubscribeRoutes = () => {
  const router = Router();
  const path = "/api/v1/mail/unsubscribe";

  router.get(path, async (req: Request, res: Response) => {
    const secret = readMailConfig().unsubscribeSecret;
    const token = req.query.t;
    if (token === "prueba") {
      return sendPage(res, 200, "Vista previa", `<h1>Vista previa</h1><p>En los mails reales, este enlace da de baja a quien lo recibe.</p>`);
    }
    const deliveryId = secret ? verifyUnsubscribeToken(secret, token) : null;
    if (deliveryId === null) return sendPage(res, 400, "Enlace inválido", INVALID);
    if (deliveryId === 0) {
      return sendPage(res, 200, "Mail de prueba", `<h1>Mail de prueba</h1><p>Este enlace es de un mail de prueba y no da de baja a nadie.</p>`);
    }
    const delivery = await repo.deliveryForUnsubscribe(deliveryId).catch(() => null);
    if (!delivery) return sendPage(res, 404, "Enlace inválido", INVALID);
    // El clic no da de baja solo: los antivirus de correo abren los enlaces. Hace falta confirmar (POST).
    sendPage(
      res,
      200,
      "Darte de baja",
      `<h1>¿Dejar de recibir mails?</h1><p>Vamos a dejar de enviar novedades a <b>${escapeHtml(maskEmail(delivery.email))}</b>.</p>
<form method="post" action="${path}"><input type="hidden" name="t" value="${escapeHtml(String(token))}"><button type="submit">Confirmar baja</button></form>`,
    );
  });

  router.post(path, async (req: Request, res: Response) => {
    const secret = readMailConfig().unsubscribeSecret;
    // Formulario: t en el cuerpo. Un clic desde el cliente de correo (RFC 8058): t en la URL.
    const token = typeof req.body?.t === "string" ? req.body.t : req.query.t;
    const oneClick = req.body?.["List-Unsubscribe"] === "One-Click";
    const deliveryId = secret ? verifyUnsubscribeToken(secret, token) : null;
    if (deliveryId === null) return sendPage(res, 400, "Enlace inválido", INVALID);
    if (deliveryId === 0) return sendPage(res, 200, "Mail de prueba", `<h1>Mail de prueba</h1><p>No se dio de baja a nadie.</p>`);
    try {
      const delivery = await repo.deliveryForUnsubscribe(deliveryId);
      if (!delivery) return sendPage(res, 404, "Enlace inválido", INVALID);
      await repo.unsubscribe(delivery.email, delivery.userId, delivery.campaignId, oneClick ? "one_click" : "link");
      sendPage(res, 200, "Listo", `<h1>Listo</h1><p>Te dimos de baja: no vas a recibir más mails de novedades de Underc0de.</p>`);
    } catch (error) {
      console.error("[unsubscribe]", error instanceof Error ? error.message : error);
      sendPage(res, 500, "Error", `<h1>No pudimos procesarlo</h1><p>Probá de nuevo en unos minutos.</p>`);
    }
  });

  return router;
};

export default getEmailCampaignRoutes;
