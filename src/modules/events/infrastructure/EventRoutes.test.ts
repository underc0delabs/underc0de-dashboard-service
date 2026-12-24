import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type IEvent from "../core/entities/IEvent.js";
import type { IEventRepository } from "../core/repository/IEventRepository.js";
import { APP_EVENT_FIELDS } from "../core/publicEvent.js";
import getEventRoutes from "./routes/EventRoutes.js";
import { imageExtension } from "./middlewares/withEventImageUpload.js";

/**
 * Eventos fusionados (app + gestión): lo que sale por las rutas que usa la app móvil
 * (GET /events, ver underc0demobileapp/src/Modules/Calendar/Infrastructure/Gateways/
 * httpCalendarGateway.ts → ROUTES.events.list) y por /admin/events nunca lleva datos internos.
 */

const INTERNAL = {
  internalNotes: "Llevar banner; el speaker cobra viáticos",
  origen: "gestion" as const,
  legacyId: 7,
  staff: [{ id: 1, nombreApellido: "Ana Staff" }],
  merchandising: [{ id: 2, producto: "Remeras" }],
  speakers: [{ id: 3, nombreApellido: "Beto Speaker" }],
};

const ev = (over: Partial<IEvent> & Record<string, unknown> = {}): IEvent =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    title: "Meetup",
    eventType: "meetup",
    startDate: "2026-12-26",
    endDate: null,
    startTime: "19:00",
    endTime: null,
    place: "CABA",
    modality: "presencial",
    description: "Desc",
    notes: "Traé tu notebook",
    imageUrl: "/uploads/events/x.png",
    visibleInApp: true,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...INTERNAL,
    ...over,
  }) as IEvent;

const fakeRepo = (rows: IEvent[]) => {
  const removed: string[] = [];
  const repo: IEventRepository = {
    listAll: async () => rows,
    findById: async (id) => rows.find((r) => r.id === id) ?? null,
    // A propósito devuelve también uno sin publicar: el endpoint de la app igual lo filtra.
    listVisibleInRange: async () => rows,
    create: async (input) => ({ ...input, id: "22222222-2222-4222-8222-222222222222" }) as IEvent,
    update: async (id, input) => ({ ...(rows.find((r) => r.id === id) as IEvent), ...input }),
    remove: async (id) => {
      removed.push(id);
      return true;
    },
  };
  return { repo, removed };
};

/** x-test-token: app:<id> (usuario de la app) | panel-<rol>:<id>. */
const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const [kind, id] = String(req.header("x-test-token") ?? "").split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  else if (kind?.startsWith("panel-")) {
    const role = kind.slice("panel-".length);
    (req as any).auth = { id, isAdmin: role === "admin" || role === "editor", isDashboardUser: true, role };
  } else return res.status(401).json({ status: 401 });
  next();
};

const listen = async (rows: IEvent[]) => {
  const { repo, removed } = fakeRepo(rows);
  const deps: Record<string, unknown> = {
    jwtValidator: fakeAuth,
    eventRepository: repo,
    fileStorageService: { saveFile: async () => "/uploads/events/nuevo.png" },
  };
  const app = express();
  app.use(express.json());
  app.use(getEventRoutes({ resolve: (k: string) => deps[k] } as any));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, removed, close: () => new Promise((r) => server.close(r)) };
};

const FORBIDDEN_KEYS = ["internalNotes", "origen", "legacyId", "staff", "merchandising", "speakers", "staffIds", "permisos", "deletedAt"];

test("GET /events (app): solo eventos publicados y solo campos públicos", async () => {
  const s = await listen([
    ev(),
    ev({ id: "33333333-3333-4333-8333-333333333333", title: "Interno", visibleInApp: false }),
  ]);
  try {
    const r = await fetch(`${s.base}/events?from=2026-12-01&to=2026-12-31`, { headers: { "x-test-token": "app:5" } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.result.length, 1);
    const e = body.result[0];
    assert.equal(e.title, "Meetup");
    assert.deepEqual(Object.keys(e).sort(), [...APP_EVENT_FIELDS].sort());
    for (const k of FORBIDDEN_KEYS) assert.equal(k in e, false, k);
    assert.ok(!JSON.stringify(body).includes("viáticos"));
    assert.ok(!JSON.stringify(body).includes("Ana Staff"));
    // Lo que ya usaba la app sigue igual.
    assert.equal(e.notes, "Traé tu notebook");
    assert.equal(e.visibleInApp, true);
    assert.match(e.imageUrl, /\/uploads\/events\/x\.png$/);
  } finally {
    await s.close();
  }
});

test("GET /admin/events (Admin/Editor): sin notas internas ni asignaciones; Gestion 403", async () => {
  const s = await listen([ev()]);
  try {
    for (const role of ["admin", "editor"]) {
      const r = await fetch(`${s.base}/admin/events`, { headers: { "x-test-token": `panel-${role}:1` } });
      assert.equal(r.status, 200, role);
      const body = await r.json();
      const e = body.result[0];
      for (const k of ["internalNotes", "legacyId", "staff", "merchandising", "speakers"]) assert.equal(k in e, false, k);
      assert.equal(e.origen, "gestion");
      const one = await (await fetch(`${s.base}/admin/events/${e.id}`, { headers: { "x-test-token": `panel-${role}:1` } })).json();
      assert.equal("internalNotes" in one.result, false);
    }
    for (const role of ["gestion", "gestionadmin"]) {
      const r = await fetch(`${s.base}/admin/events`, { headers: { "x-test-token": `panel-${role}:1` } });
      assert.equal(r.status, 403, role);
    }
    assert.equal((await fetch(`${s.base}/admin/events`, { headers: { "x-test-token": "app:1" } })).status, 403);
  } finally {
    await s.close();
  }
});

test("DELETE /admin/events/:id: un Editor no borra eventos de gestión; Admin sí; los de la app como antes", async () => {
  const gestionId = "44444444-4444-4444-8444-444444444444";
  const appId = "55555555-5555-4555-8555-555555555555";
  const s = await listen([ev({ id: gestionId }), ev({ id: appId, origen: "app" })]);
  try {
    const del = (id: string, role: string) => fetch(`${s.base}/admin/events/${id}`, { method: "DELETE", headers: { "x-test-token": `panel-${role}:1` } });
    const r = await del(gestionId, "editor");
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "UC-GEV-403");
    assert.equal((await del(appId, "editor")).status, 200);
    assert.equal((await del(gestionId, "admin")).status, 200);
    assert.deepEqual(s.removed, [appId, gestionId]);
  } finally {
    await s.close();
  }
});

test("POST /admin/events no acepta campos internos (mass-assignment)", async () => {
  const s = await listen([]);
  try {
    const r = await fetch(`${s.base}/admin/events`, {
      method: "POST",
      headers: { "x-test-token": "panel-editor:1", "content-type": "application/json" },
      body: JSON.stringify({ title: "X", internalNotes: "secreto", origen: "gestion", legacyId: 99, visibleInApp: true }),
    });
    assert.equal(r.status, 201);
    const e = (await r.json()).result;
    assert.equal("internalNotes" in e, false);
    assert.equal(e.origen, "app");
  } finally {
    await s.close();
  }
});

test("foto del evento: se reconoce por contenido, no por el tipo que manda el navegador", () => {
  assert.equal(imageExtension(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0])), "png");
  assert.equal(imageExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), "jpg");
  assert.equal(imageExtension(Buffer.from("GIF89a-------")), "gif");
  assert.equal(imageExtension(Buffer.from("RIFF0000WEBPVP8 ")), "webp");
  assert.equal(imageExtension(Buffer.from("<html><script>alert(1)</script></html>")), null);
  assert.equal(imageExtension(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
});

test("subida con mimetype de imagen pero contenido HTML: 400", async () => {
  const s = await listen([]);
  try {
    const fd = new FormData();
    fd.append("title", "X");
    fd.append("image", new Blob(["<html><script>alert(1)</script></html>"], { type: "image/png" }), "x.html");
    const r = await fetch(`${s.base}/admin/events`, { method: "POST", headers: { "x-test-token": "panel-admin:1" }, body: fd });
    assert.equal(r.status, 400);
  } finally {
    await s.close();
  }
});
