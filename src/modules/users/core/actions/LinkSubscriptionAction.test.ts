import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LINK_GENERIC_MESSAGE,
  LinkSubscriptionAction,
  SubscriptionLinkException,
} from "./LinkSubscriptionAction.js";

const APP_EMAIL = "yo@app.com";

type Build = {
  rows?: Record<string, any>;
  mp?: any[];
  details?: Record<string, any>;
  userPlans?: any[];
};

const build = (opts: Build = {}) => {
  const userEdits: any[] = [];
  const saved: any[] = [];
  const getDetailCalls: string[] = [];
  let searchCalls = 0;
  const rows = opts.rows ?? {};
  const action = LinkSubscriptionAction(
    {
      getById: async () => ({
        id: 5,
        email: APP_EMAIL,
        mercadopago_email: null,
        subscriptionPlans: [...(opts.userPlans ?? []), ...saved],
      }),
      getOne: async () => null,
      edit: async (data: any) => {
        userEdits.push(data);
      },
    } as any,
    {
      getOne: async ({ mpPreapprovalId }: any) => rows[mpPreapprovalId] ?? null,
      getById: async (id: string) =>
        Object.values(rows).find((r: any) => String(r.id) === id) ?? null,
      edit: async () => undefined,
      save: async (data: any) => {
        saved.push({ id: 99, ...data });
        return { id: 99, ...data };
      },
    } as any,
    { get: async () => ({ payments: [] }) } as any,
    {
      getSuscriptions: async () => {
        searchCalls++;
        return opts.mp ?? [];
      },
      getPreapprovalById: async (id: string) => {
        getDetailCalls.push(id);
        return opts.details?.[id] ?? null;
      },
    } as any
  );
  return { action, userEdits, saved, getDetailCalls, searchCalls: () => searchCalls };
};

const detail = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  status: "authorized",
  payer_id: 77,
  date_created: "2026-03-01",
  ...extra,
});

const rejectsGeneric = async (p: Promise<unknown>) => {
  await assert.rejects(p, (err: any) => {
    assert.ok(err instanceof SubscriptionLinkException);
    assert.equal(err.status, 400);
    assert.equal(err.code, "UC-SUB-002");
    assert.equal(err.message, LINK_GENERIC_MESSAGE);
    return true;
  });
};

describe("LinkSubscriptionAction: vínculo con prueba de dueño", () => {
  it("vincula por código si el external_reference es del usuario", async () => {
    const { action, saved, userEdits } = build({
      details: {
        abc123: detail("abc123", { payer_email: "otro@mp.com", external_reference: "uc-user:5" }),
      },
    });
    await action.execute({ suscriptionCode: "abc123", userId: "5" });
    assert.equal(saved[0].mpPreapprovalId, "abc123");
    assert.equal(saved[0].userId, 5);
    assert.equal(userEdits.at(-1).is_pro, true);
  });

  it("ATAQUE: email del foro igual al del pagador (sin dueño ni external_reference) no vincula", async () => {
    // Alguien registra en el foro el email de un pagador y se da de alta en la app.
    const { action, saved, userEdits } = build({
      mp: [{ id: "p1", payer_email: APP_EMAIL, status: "authorized", date_created: "2026-03-01" }],
      details: { p1: detail("p1", { payer_email: "YO@app.com" }) },
    });
    await rejectsGeneric(action.execute({ suscriptionCode: APP_EMAIL, userId: "5" }));
    await rejectsGeneric(action.execute({ suscriptionCode: "p1", userId: "5" }));
    assert.equal(saved.length, 0);
    assert.equal(userEdits.length, 0);
  });

  it("por email propio sí encuentra la que tiene external_reference del usuario", async () => {
    const { action, saved } = build({
      mp: [{ id: "p2", payer_email: APP_EMAIL, status: "authorized", date_created: "2026-03-01" }],
      details: { p2: detail("p2", { payer_email: APP_EMAIL, external_reference: "uc-user:5" }) },
    });
    await action.execute({ suscriptionCode: APP_EMAIL, userId: "5" });
    assert.equal(saved[0].mpPreapprovalId, "p2");
  });

  it("vincula una fila que ya es del usuario aunque el email sea otro", async () => {
    const row = { id: 3, userId: 5, status: "PENDING", mpPreapprovalId: "own1" };
    const { action, userEdits } = build({
      rows: { own1: row },
      details: { own1: detail("own1", { payer_email: "otro@mp.com" }) },
    });
    await action.execute({ suscriptionCode: "own1", userId: "5" });
    assert.equal(userEdits.at(-1).is_pro, true);
  });

  it("ATAQUE: reclamar con el email de otro pagador (sin dueño) no vincula", async () => {
    const { action, saved, userEdits, searchCalls, getDetailCalls } = build({
      mp: [{ id: "v1", payer_email: "victima@mp.com", status: "authorized", date_created: "2026-03-01" }],
      details: { v1: detail("v1", { payer_email: "victima@mp.com" }) },
    });
    await rejectsGeneric(action.execute({ suscriptionCode: "victima@mp.com", userId: "5" }));
    assert.equal(saved.length, 0);
    assert.equal(userEdits.length, 0);
    // Sin consultas a MP: el tiempo de respuesta no depende de si el email paga (sin oráculo).
    assert.equal(searchCalls(), 0);
    assert.deepEqual(getDetailCalls, []);
  });

  it("ATAQUE: buscar por el email propio no vincula una suscripción ajena con ese email", async () => {
    const { action } = build({
      mp: [{ id: "o9", payer_email: APP_EMAIL, status: "authorized", date_created: "2026-03-01" }],
      rows: { o9: { id: 8, userId: 9, status: "ACTIVE", mpPreapprovalId: "o9" } },
      details: { o9: detail("o9", { payer_email: APP_EMAIL }) },
    });
    await rejectsGeneric(action.execute({ suscriptionCode: APP_EMAIL, userId: "5" }));
  });

  it("ATAQUE: reclamar por código una suscripción sin dueño de otra persona no vincula", async () => {
    const { action, saved } = build({
      details: { v1: detail("v1", { payer_email: "victima@mp.com" }) },
    });
    await rejectsGeneric(action.execute({ suscriptionCode: "v1", userId: "5" }));
    assert.equal(saved.length, 0);
  });

  it("ATAQUE: el external_reference de otra cuenta gana aunque el email coincida", async () => {
    const { action, saved } = build({
      details: {
        x1: detail("x1", { payer_email: APP_EMAIL, external_reference: "uc-user:9" }),
      },
    });
    await rejectsGeneric(action.execute({ suscriptionCode: "x1", userId: "5" }));
    assert.equal(saved.length, 0);
  });

  it("ATAQUE: no se roba una fila ya vinculada a otra cuenta (ni con email ni con external_reference)", async () => {
    const { action } = build({
      rows: { t1: { id: 4, userId: 9, status: "ACTIVE", mpPreapprovalId: "t1" } },
      details: { t1: detail("t1", { payer_email: APP_EMAIL, external_reference: "uc-user:5" }) },
    });
    await rejectsGeneric(action.execute({ suscriptionCode: "t1", userId: "5" }));
  });

  it("SIN ORÁCULO: no existe, no activa y de otro devuelven exactamente la misma respuesta", async () => {
    const errors: any[] = [];
    const capture = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        errors.push(e);
      }
    };
    // no existe
    await capture(build({ mp: [] }).action.execute({ suscriptionCode: APP_EMAIL, userId: "5" }));
    // existe pero no está activa
    await capture(
      build({
        mp: [{ id: "c1", payer_email: APP_EMAIL, status: "cancelled", date_created: "2026-01-01" }],
      }).action.execute({ suscriptionCode: APP_EMAIL, userId: "5" })
    );
    // activa pero de otra cuenta
    await capture(
      build({
        mp: [{ id: "o1", payer_email: APP_EMAIL, status: "authorized", date_created: "2026-01-01" }],
        rows: { o1: { id: 8, userId: 9, status: "ACTIVE", mpPreapprovalId: "o1" } },
        details: { o1: detail("o1", { payer_email: APP_EMAIL }) },
      }).action.execute({ suscriptionCode: APP_EMAIL, userId: "5" })
    );
    // por código: inexistente y de otro
    await capture(build({}).action.execute({ suscriptionCode: "nada1", userId: "5" }));
    await capture(
      build({
        rows: { o2: { id: 8, userId: 9, status: "ACTIVE", mpPreapprovalId: "o2" } },
        details: { o2: detail("o2") },
      }).action.execute({ suscriptionCode: "o2", userId: "5" })
    );
    // email de otra persona
    await capture(build({}).action.execute({ suscriptionCode: "otra@mp.com", userId: "5" }));
    assert.equal(errors.length, 6);
    for (const e of errors) {
      assert.equal(e.name, "SubscriptionLinkException");
      assert.equal(e.status, 400);
      assert.equal(e.message, LINK_GENERIC_MESSAGE);
    }
  });

  it("ATAQUE: un código con formato inválido no llega a la URL de MP", async () => {
    const { action, getDetailCalls } = build({});
    await rejectsGeneric(
      action.execute({ suscriptionCode: "../../v1/payments/search", userId: "5" })
    );
    assert.deepEqual(getDetailCalls, []);
  });

  it("vincular un PENDING no baja el PRO de otra suscripción autorizada", async () => {
    const { action, userEdits } = build({
      userPlans: [
        { id: 1, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" },
      ],
      details: {
        pend1: detail("pend1", { status: "pending", external_reference: "uc-user:5" }),
      },
    });
    await action.execute({ suscriptionCode: "pend1", userId: "5" });
    assert.equal(userEdits.at(-1).is_pro, true);
  });

  it("el panel (adminOverride) puede vincular un pago con otro email si no tiene dueño", async () => {
    const { action, saved } = build({
      details: { adm1: detail("adm1", { payer_email: "otro@mp.com" }) },
    });
    await action.execute({ suscriptionCode: "adm1", userId: "5", adminOverride: true });
    assert.equal(saved[0].mpPreapprovalId, "adm1");
  });

  it("el panel tampoco puede quitarle la suscripción a otra cuenta", async () => {
    const { action } = build({
      rows: { adm2: { id: 4, userId: 9, status: "ACTIVE", mpPreapprovalId: "adm2" } },
      details: { adm2: detail("adm2") },
    });
    await rejectsGeneric(
      action.execute({ suscriptionCode: "adm2", userId: "5", adminOverride: true })
    );
  });

  it("un código vacío es 400 con texto entendible, no 500", async () => {
    const { action } = build({});
    await assert.rejects(action.execute({ suscriptionCode: " ", userId: "5" }), (err: any) => {
      assert.equal(err.status, 400);
      assert.match(err.message, /obligatorio/);
      return true;
    });
  });
});
