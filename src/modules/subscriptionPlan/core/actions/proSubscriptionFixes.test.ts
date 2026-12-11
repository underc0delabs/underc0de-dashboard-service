import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { SyncSubscriptionByPreapprovalIdAction } from "./SyncSubscriptionByPreapprovalIdAction.js";
import { SyncMercadoPagoSubscriptionsAction } from "./SyncMercadoPagoSubscriptionsAction.js";
import { CreateSubscriptionAction } from "./CreateSubscriptionAction.js";
import { RefreshSubscriptionStatusAction } from "./RefreshSubscriptionStatusAction.js";
import { validateMercadoPagoWebhook } from "../../../../middlewares/MercadoPagoWebhookValidator/validateMercadoPagoWebhook.js";
import { describeCreateFailure } from "../../infrastructure/controllers/describeCreateFailure.js";

/** Base en memoria: planes y usuarios con el mismo shape que devuelven los repositorios. */
const memoryDb = (plans: any[], users: any[]) => {
  let nextId = 1000;
  const userEdits: any[] = [];
  const planEdits: any[] = [];
  const withPlans = (u: any) =>
    u ? { ...u, subscriptionPlans: plans.filter((p) => String(p.userId) === String(u.id)) } : null;
  const planRepo = {
    getOne: async (q: any) => plans.find((p) => p.mpPreapprovalId === q.mpPreapprovalId) ?? null,
    get: async (q: any) => ({
      subscriptionPlans: q?.page_number
        ? []
        : plans.filter(
            (p) =>
              (q.userId == null || String(p.userId) === String(q.userId)) &&
              (q.status == null || p.status === q.status)
          ),
    }),
    edit: async (data: any, id: string) => {
      planEdits.push({ ...data, id });
      const p = plans.find((x) => String(x.id) === String(id));
      if (p) Object.assign(p, data);
    },
    save: async (data: any) => {
      const row = { id: nextId++, ...data };
      plans.push(row);
      return row;
    },
  };
  const userRepo = {
    getById: async (id: string) => withPlans(users.find((u) => String(u.id) === String(id))),
    getOne: async (q: any) =>
      withPlans(users.find((u) => q.mpPayerId != null && u.mpPayerId === q.mpPayerId)),
    getOneByEmailIgnoreCase: async (e: string) =>
      users.find((u) => u.email?.toLowerCase() === e.toLowerCase()) ?? null,
    getOneByMercadopagoEmailIgnoreCase: async (e: string) =>
      users.find((u) => u.mercadopago_email?.toLowerCase() === e.toLowerCase()) ?? null,
    get: async (q: any) => ({
      users: users.filter((u) => q?.is_pro == null || Boolean(u.is_pro) === q.is_pro).map(withPlans),
    }),
    edit: async (data: any, id: string) => {
      userEdits.push({ ...data, id: String(id) });
      const u = users.find((x) => String(x.id) === String(id));
      if (u) Object.assign(u, { is_pro: data.is_pro ?? u.is_pro });
      return [1];
    },
  };
  return { planRepo, userRepo, userEdits, planEdits, plans, users };
};

describe("B1 webhook/refresh: is_pro sobre todas las suscripciones", () => {
  const setup = (mpStatus: string, current: any, others: any[]) => {
    const db = memoryDb([current, ...others], [{ id: 5, is_pro: true, email: "u@app.com" }]);
    const action = SyncSubscriptionByPreapprovalIdAction(db.userRepo as any, db.planRepo as any, {
      getPreapprovalById: async (id: string) => ({ id, status: mpStatus }),
    } as any);
    return { db, action };
  };

  it("un checkout viejo que pasa a cancelado NO cancela la ACTIVE ni baja el PRO", async () => {
    const active = { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" };
    const old = { id: 2, userId: 5, status: "PENDING", provider: "mercadopago", mpPreapprovalId: "old1" };
    const { db, action } = setup("cancelled", old, [active]);
    const res = await action.execute("old1");
    assert.equal(res.subscription_status, "CANCELLED");
    assert.equal(active.status, "ACTIVE");
    assert.equal(db.planEdits.some((e) => e.id === "1"), false);
    assert.equal(res.user_is_pro, true);
    assert.equal(db.userEdits.at(-1).is_pro, true);
  });

  it("un checkout pausado tampoco cancela la ACTIVE", async () => {
    const active = { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" };
    const old = { id: 2, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "old1" };
    const { action } = setup("paused", old, [active]);
    await action.execute("old1");
    assert.equal(active.status, "ACTIVE");
  });

  it("un PENDING nuevo no baja el PRO de la autorizada", async () => {
    const active = { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" };
    const pending = { id: 3, userId: 5, status: "CANCELLED", provider: "mercadopago", mpPreapprovalId: "new1" };
    const { db, action } = setup("pending", pending, [active]);
    const res = await action.execute("new1");
    assert.equal(res.user_is_pro, true);
    assert.equal(db.userEdits.at(-1).is_pro, true);
  });

  it("Apple activa mantiene el PRO cuando se cancela la de MP", async () => {
    const apple = { id: 4, userId: 5, status: "ACTIVE", provider: "apple", mpPreapprovalId: "apple-1" };
    const mp = { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" };
    const { action } = setup("cancelled", mp, [apple]);
    const res = await action.execute("auth1");
    assert.equal(res.user_is_pro, true);
  });

  it("sin otra suscripción activa, cancelar sí baja el PRO", async () => {
    const mp = { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" };
    const { action } = setup("cancelled", mp, []);
    const res = await action.execute("auth1");
    assert.equal(res.user_is_pro, false);
  });

  it("una suscripción que pasa a ACTIVE sigue reemplazando a las otras de MP", async () => {
    const older = { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "a1" };
    const newer = { id: 2, userId: 5, status: "PENDING", provider: "mercadopago", mpPreapprovalId: "a2" };
    const { action } = setup("authorized", newer, [older]);
    const res = await action.execute("a2");
    assert.equal(res.user_is_pro, true);
    assert.equal(older.status, "CANCELLED");
  });
});

const mpService = (subs: any[]) => ({
  syncSubscriptions: async () => subs,
  getPreapprovalById: async (id: string) => subs.find((s) => s.id === id) ?? null,
  syncPayments: async () => [],
});
const paymentRepo = { getOne: async () => null, save: async () => undefined };

describe("Sync nocturno: dueño solo con prueba (S2) e is_pro (B1)", () => {
  it("ATAQUE: un mercadopago_email falso no asigna la suscripción sin dueño", async () => {
    const db = memoryDb(
      [],
      [{ id: 9, is_pro: false, email: "atacante@app.com", mercadopago_email: "victima@mp.com" }]
    );
    const action = SyncMercadoPagoSubscriptionsAction(
      mpService([
        { id: "v1", status: "authorized", payer_email: "victima@mp.com", date_created: "2026-01-01" },
      ]) as any,
      db.planRepo as any,
      paymentRepo as any,
      db.userRepo as any
    );
    await action.execute();
    assert.equal(db.plans[0].userId, null);
    assert.equal(db.users[0].is_pro, false);
    assert.equal(db.userEdits.length, 0);
  });

  it("asigna por external_reference del checkout", async () => {
    const db = memoryDb([], [{ id: 5, is_pro: false, email: "u@app.com" }]);
    const action = SyncMercadoPagoSubscriptionsAction(
      mpService([
        {
          id: "r1",
          status: "authorized",
          payer_email: "otro@mp.com",
          external_reference: "uc-user:5",
          date_created: "2026-01-01",
        },
      ]) as any,
      db.planRepo as any,
      paymentRepo as any,
      db.userRepo as any
    );
    await action.execute();
    assert.equal(db.plans[0].userId, 5);
    assert.equal(db.users[0].is_pro, true);
  });

  it("ATAQUE: email del foro igual al del pagador no asigna la suscripción sin dueño", async () => {
    const db = memoryDb([], [{ id: 5, is_pro: false, email: "pagador@mp.com" }]);
    const action = SyncMercadoPagoSubscriptionsAction(
      mpService([
        { id: "e1", status: "authorized", payer_email: "Pagador@mp.com", date_created: "2026-01-01" },
      ]) as any,
      db.planRepo as any,
      paymentRepo as any,
      db.userRepo as any
    );
    await action.execute();
    assert.equal(db.plans[0].userId, null);
    assert.equal(db.users[0].is_pro, false);
    assert.equal(db.userEdits.length, 0);
  });

  it("ATAQUE: un mpPayerId ya vinculado (sin saber cómo) no asigna la suscripción sin dueño", async () => {
    const db = memoryDb([], [{ id: 5, is_pro: false, email: "u@app.com", mpPayerId: "777" }]);
    const action = SyncMercadoPagoSubscriptionsAction(
      mpService([
        { id: "p1", status: "authorized", payer_id: 777, date_created: "2026-01-01" },
      ]) as any,
      db.planRepo as any,
      paymentRepo as any,
      db.userRepo as any
    );
    await action.execute();
    assert.equal(db.plans[0].userId, null);
    assert.equal(db.users[0].is_pro, false);
  });

  it("ATAQUE: un external_reference no le cambia el dueño a una fila que ya tiene usuario", async () => {
    const db = memoryDb(
      [{ id: 1, userId: 7, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "t1" }],
      [
        { id: 7, is_pro: true, email: "dueno@app.com" },
        { id: 5, is_pro: false, email: "u@app.com" },
      ]
    );
    const action = SyncMercadoPagoSubscriptionsAction(
      mpService([
        { id: "t1", status: "authorized", external_reference: "uc-user:5", date_created: "2026-01-01" },
      ]) as any,
      db.planRepo as any,
      paymentRepo as any,
      db.userRepo as any
    );
    await action.execute();
    assert.equal(db.plans[0].userId, 7);
    assert.equal(db.users[1].is_pro, false);
  });

  it("un PENDING más nuevo no pisa el PRO de la autorizada (el caso de los 14)", async () => {
    const db = memoryDb(
      [
        { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1", createdAt: "2026-01-01" },
        { id: 2, userId: 5, status: "PENDING", provider: "mercadopago", mpPreapprovalId: "pend1", createdAt: "2026-05-01" },
      ],
      [{ id: 5, is_pro: false, email: "u@app.com" }]
    );
    const action = SyncMercadoPagoSubscriptionsAction(
      // Orden de MP: la autorizada primero, el PENDING después (el que antes dejaba is_pro=false).
      mpService([
        { id: "auth1", status: "authorized", date_created: "2026-01-01" },
        { id: "pend1", status: "pending", date_created: "2026-05-01" },
      ]) as any,
      db.planRepo as any,
      paymentRepo as any,
      db.userRepo as any
    );
    const res = await action.execute();
    assert.equal(db.users[0].is_pro, true);
    assert.equal(db.userEdits.at(-1).is_pro, true);
    assert.equal(res.usersRevoked, 0);
  });
});

describe("B2/S3: CreateSubscriptionAction", () => {
  const build = (opts: { pendingStatus: string | "throw"; cancelFails?: boolean }) => {
    const pending: any = { id: 7, userId: 5, status: "PENDING", mpPreapprovalId: "old1" };
    const cancelled: string[] = [];
    const created: any[] = [];
    const edits: any[] = [];
    const action = CreateSubscriptionAction(
      {
        getPreapprovalById: async () => {
          if (opts.pendingStatus === "throw") throw new Error("MP caído");
          return { id: "old1", status: opts.pendingStatus };
        },
        cancelPreapproval: async (id: string) => {
          if (opts.cancelFails) throw new Error("MP 500");
          cancelled.push(id);
        },
        createPreapproval: async (...args: any[]) => {
          created.push(args);
          return { id: "new1", init_point: "https://mp/checkout", status: "pending" };
        },
      } as any,
      {
        get: async () => ({ subscriptionPlans: [pending] }),
        edit: async (data: any, id: string) => edits.push({ ...data, id }),
        save: async () => undefined,
      } as any,
      {
        getById: async () => ({ id: 5, email: "u@app.com" }),
        edit: async () => undefined,
      } as any,
      { getByKey: async () => ({ value: "3000" }) } as any
    );
    return { action, cancelled, created, edits };
  };

  it("manda external_reference con el id del usuario", async () => {
    const { action, created } = build({ pendingStatus: "pending" });
    await action.execute({ userId: "5" });
    assert.equal(created[0][2], "uc-user:5");
  });

  it("cancela en MP el checkout PENDING reemplazado", async () => {
    const { action, cancelled, edits } = build({ pendingStatus: "pending" });
    await action.execute({ userId: "5" });
    assert.deepEqual(cancelled, ["old1"]);
    assert.deepEqual(edits.map((e) => e.status), ["CANCELLED"]);
  });

  it("si MP falla al cancelar, igual crea el checkout nuevo", async () => {
    const { action, created } = build({ pendingStatus: "pending", cancelFails: true });
    const res = await action.execute({ userId: "5" });
    assert.equal(res.preapproval_id, "new1");
    assert.equal(created.length, 1);
  });

  it("si no se pudo consultar MP, no cancela allá (podría estar pagado)", async () => {
    const { action, cancelled, created } = build({ pendingStatus: "throw" });
    await action.execute({ userId: "5" });
    assert.deepEqual(cancelled, []);
    assert.equal(created.length, 1);
  });
});

describe("Refresh: solo suscripciones propias", () => {
  const build = (row: any) =>
    RefreshSubscriptionStatusAction(
      {} as any,
      { getOne: async () => row } as any,
      { execute: async () => ({ success: true, subscription_status: "ACTIVE" }) } as any
    );

  it("ATAQUE: no consulta suscripciones sin dueño, ajenas ni inexistentes (misma respuesta)", async () => {
    const a = await build({ id: 1, userId: null }).execute({ userId: "5", preapproval_id: "x1" });
    const b = await build({ id: 1, userId: 9 }).execute({ userId: "5", preapproval_id: "x1" });
    const c = await build(null).execute({ userId: "5", preapproval_id: "x1" });
    assert.equal(a.success, false);
    assert.deepEqual(a, b);
    assert.deepEqual(a, c);
  });

  it("sincroniza la propia", async () => {
    const r = await build({ id: 1, userId: 5 }).execute({ userId: "5", preapproval_id: "x1" });
    assert.equal(r.success, true);
  });
});

describe("Webhook de MP", () => {
  const run = (headers: Record<string, string>, body: any) => {
    let status = 0;
    let nextCalled = false;
    const res: any = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        return this;
      },
    };
    validateMercadoPagoWebhook({ headers, body, query: {} } as any, res, () => {
      nextCalled = true;
    });
    return { status, nextCalled };
  };

  it("sin MP_WEBHOOK_SECRET se rechaza", () => {
    const prev = process.env.MP_WEBHOOK_SECRET;
    delete process.env.MP_WEBHOOK_SECRET;
    try {
      const r = run({}, { data: { id: "abc" } });
      assert.equal(r.nextCalled, false);
      assert.equal(r.status, 503);
    } finally {
      if (prev !== undefined) process.env.MP_WEBHOOK_SECRET = prev;
    }
  });

  it("con secreto: firma válida pasa, inválida no", () => {
    const prev = process.env.MP_WEBHOOK_SECRET;
    process.env.MP_WEBHOOK_SECRET = "test-secret";
    try {
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = crypto
        .createHmac("sha256", "test-secret")
        .update(`id:abc;request-id:r1;ts:${ts};`)
        .digest("hex");
      const ok = run({ "x-signature": `ts=${ts},v1=${sig}`, "x-request-id": "r1" }, { data: { id: "abc" } });
      assert.equal(ok.nextCalled, true);
      const bad = run({ "x-signature": `ts=${ts},v1=${"0".repeat(64)}`, "x-request-id": "r1" }, { data: { id: "abc" } });
      assert.equal(bad.nextCalled, false);
      assert.equal(bad.status, 401);
      const short = run({ "x-signature": `ts=${ts},v1=abc`, "x-request-id": "r1" }, { data: { id: "abc" } });
      assert.equal(short.nextCalled, false);
    } finally {
      if (prev === undefined) delete process.env.MP_WEBHOOK_SECRET;
      else process.env.MP_WEBHOOK_SECRET = prev;
    }
  });
});

describe("Log de 500 en subscriptions/create sin datos personales", () => {
  it("no incluye mensaje, email ni SQL", () => {
    const err: any = new Error("fallo con persona@mail.com");
    err.name = "SequelizeDatabaseError";
    err.parent = { code: "23505" };
    err.sql = "INSERT ... 'persona@mail.com'";
    const out = describeCreateFailure(err, "5");
    const text = JSON.stringify(out);
    assert.equal(text.includes("persona@mail.com"), false);
    assert.equal(out.errorName, "SequelizeDatabaseError");
    assert.equal(out.sqlState, "23505");
    assert.equal(out.userId, 5);
  });

  it("de MP solo toma status y códigos", () => {
    const err: any = {
      name: "AxiosError",
      response: { status: 400, data: { error: "bad_request", message: "payer x@y.com", cause: [{ code: 123 }] } },
    };
    const out = describeCreateFailure(err, "5");
    assert.equal(JSON.stringify(out).includes("x@y.com"), false);
    assert.equal(out.mpHttpStatus, 400);
    assert.equal(out.mpError, "bad_request");
    assert.equal(out.mpCauseCode, 123);
  });
});
