import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type { IFeedService } from "../core/feedService.js";
import { buildFeedRouter } from "./FeedRoutes.js";

/**
 * Rutas de moderación con el router real: el middleware decide antes que el servicio.
 * El "token" de prueba se elige por header: app:<id>, panel-admin:<id>, panel-editor:<id>.
 */
const MODERATORS = new Set([1]);

const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const raw = String(req.header("x-test-token") ?? "");
  const [kind, id] = raw.split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  else if (kind === "panel-admin") (req as any).auth = { id, isAdmin: true, isDashboardUser: true, role: "admin" };
  else if (kind === "panel-editor") (req as any).auth = { id, isAdmin: true, isDashboardUser: true, role: "editor" };
  // Cuenta del panel con el permiso "feed" (y nada más).
  else if (kind === "panel-feed") (req as any).auth = { id, isAdmin: true, isDashboardUser: true, role: "editor", permisos: ["feed"] };
  else return res.status(401).json({ status: 401 });
  next();
};

const start = async () => {
  const calls: string[] = [];
  const rec = (name: string) => async (...args: unknown[]) => {
    calls.push(`${name}:${typeof args[0] === "object" ? "q" : String(args[0])}`);
    return { ok: true };
  };
  const service = {
    viewerInfo: async (id: number) => ({ canModerate: MODERATORS.has(id) }),
    mod: { editPost: rec("mod.editPost"), deletePost: rec("mod.deletePost"), editComment: rec("mod.editComment"), deleteComment: rec("mod.deleteComment") },
    admin: { moderators: rec("admin.moderators"), addModerator: rec("admin.addModerator"), removeModerator: rec("admin.removeModerator"), moderationLog: rec("admin.moderationLog") },
  } as unknown as IFeedService;
  const app = express();
  app.use(express.json());
  app.use(buildFeedRouter(fakeAuth as any, service, undefined, async (id) => MODERATORS.has(id)));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { "x-test-token": token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { call, calls, close: () => new Promise((r) => server.close(r)) };
};

const MOD_ROUTES: Array<[string, string]> = [
  ["PATCH", "/feed/mod/posts/10"],
  ["DELETE", "/feed/mod/posts/10"],
  ["PATCH", "/feed/mod/comments/20"],
  ["DELETE", "/feed/mod/comments/20"],
];

test("rutas /feed/mod/*: usuario común 403 UC-FEED-014 sin llegar al servicio; moderador pasa", async () => {
  const s = await start();
  try {
    for (const [method, path] of MOD_ROUTES) {
      const r = await s.call(method, path, "app:2", { body: "x", isModerator: true, isAdmin: true, userId: 1 });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.body.code, "UC-FEED-014");
    }
    assert.deepEqual(s.calls, [], "ningún usuario común llega al servicio");
    for (const [method, path] of MOD_ROUTES) {
      const r = await s.call(method, path, "app:1", { body: "x" });
      assert.equal(r.status, 200, `${method} ${path}`);
    }
    assert.deepEqual(s.calls, ["mod.editPost:1", "mod.deletePost:1", "mod.editComment:1", "mod.deleteComment:1"], "el id sale del token");
  } finally {
    await s.close();
  }
});

test("rutas /feed/mod/*: tokens del panel no pasan (un AdminUsers.id no es un Users.id) y sin token es 401", async () => {
  const s = await start();
  try {
    for (const [method, path] of MOD_ROUTES) {
      assert.equal((await s.call(method, path, "panel-admin:1")).status, 403, `${method} ${path}`);
      assert.equal((await s.call(method, path, "")).status, 401);
    }
    assert.deepEqual(s.calls, []);
  } finally {
    await s.close();
  }
});

test("moderadores en el panel: la app no puede ni ver ni asignarse el rol; sin el permiso \"feed\" (Editor) nada; con el permiso y Admin sí", async () => {
  const s = await start();
  try {
    const manage: Array<[string, string, unknown?]> = [
      ["POST", "/feed/admin/moderators", { userId: 2 }],
      ["DELETE", "/feed/admin/moderators/1"],
    ];
    const read: Array<[string, string]> = [
      ["GET", "/feed/admin/moderators"],
      ["GET", "/feed/admin/moderation-log"],
    ];
    for (const token of ["app:1", "app:2"]) {
      for (const [m, p, b] of [...manage, ...read]) assert.equal((await s.call(m, p, token, b)).status, 403, `${token} ${m} ${p}`);
    }
    for (const [m, p, b] of [...manage, ...read]) assert.equal((await s.call(m, p, "panel-editor:3", b)).status, 403, `editor ${m} ${p}`);
    for (const [m, p] of read) assert.equal((await s.call(m, p, "panel-feed:4")).status, 200, `feed ${m} ${p}`);
    assert.ok(!s.calls.some((c) => c.startsWith("admin.addModerator") || c.startsWith("admin.removeModerator")));
    for (const [m, p, b] of manage) assert.equal((await s.call(m, p, "panel-feed:4", b)).status, 200);
    for (const [m, p, b] of manage) assert.equal((await s.call(m, p, "panel-admin:7", b)).status, 200);
    assert.ok(s.calls.includes("admin.addModerator:7") && s.calls.includes("admin.removeModerator:7"), "se audita con el id del admin");
  } finally {
    await s.close();
  }
});

test("GET /feed/viewer: canModerate según la tabla, no según lo que mande el cliente", async () => {
  const s = await start();
  try {
    assert.deepEqual((await s.call("GET", "/feed/viewer?canModerate=true", "app:2")).body.result, { canModerate: false });
    assert.deepEqual((await s.call("GET", "/feed/viewer", "app:1")).body.result, { canModerate: true });
  } finally {
    await s.close();
  }
});
