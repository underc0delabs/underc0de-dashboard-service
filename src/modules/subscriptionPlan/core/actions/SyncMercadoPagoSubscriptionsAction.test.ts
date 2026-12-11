import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SyncMercadoPagoSubscriptionsAction } from "./SyncMercadoPagoSubscriptionsAction.js";

const build = (detailStatus: string | "throw") => {
  const plan: any = {
    id: 1,
    userId: 5,
    status: "ACTIVE",
    provider: "mercadopago",
    mpPreapprovalId: "mp-1",
  };
  const user: any = { id: 5, is_pro: true, subscriptionPlans: [plan] };
  const planEdits: any[] = [];
  const userEdits: any[] = [];
  const action = SyncMercadoPagoSubscriptionsAction(
    {
      // La búsqueda de MP vino incompleta: no incluye mp-1.
      syncSubscriptions: async () => [],
      getPreapprovalById: async () => {
        if (detailStatus === "throw") throw new Error("MP caído");
        return { id: "mp-1", status: detailStatus };
      },
      syncPayments: async () => [],
    } as any,
    {
      get: async (q: any) => ({
        subscriptionPlans: q?.page_number ? [] : [plan],
      }),
      edit: async (data: any) => {
        planEdits.push(data);
      },
    } as any,
    {} as any,
    {
      get: async () => ({ users: [user] }),
      edit: async (data: any) => {
        userEdits.push(data);
        return [1];
      },
    } as any
  );
  return { action, planEdits, userEdits };
};

describe("SyncMercadoPagoSubscriptionsAction - plan ausente de la búsqueda", () => {
  it("no cancela ni revoca si el detalle en MP sigue authorized", async () => {
    const { action, planEdits, userEdits } = build("authorized");
    const res = await action.execute();
    assert.equal(res.stalePlansCancelled, 0);
    assert.equal(res.usersRevoked, 0);
    assert.equal(planEdits.length, 0);
    assert.equal(userEdits.length, 0);
  });

  it("no cancela si no se puede verificar en MP", async () => {
    const { action, planEdits } = build("throw");
    const res = await action.execute();
    assert.equal(res.stalePlansCancelled, 0);
    assert.equal(planEdits.length, 0);
  });

  it("cancela y revoca si MP confirma que ya no está authorized", async () => {
    const { action, planEdits, userEdits } = build("cancelled");
    const res = await action.execute();
    assert.equal(res.stalePlansCancelled, 1);
    assert.equal(res.usersRevoked, 1);
    assert.equal(planEdits[0].status, "CANCELLED");
    assert.equal(userEdits.at(-1).is_pro, false);
  });
});

describe("SyncMercadoPagoSubscriptionsAction - Empresa Amiga no da PRO", () => {
  const run = async (otherPlan: any | null) => {
    const empresa: any = {
      id: 1,
      userId: 5,
      status: "ACTIVE",
      provider: "mercadopago",
      mpPreapprovalId: "mp-empresa",
      planKind: null,
    };
    const plans = otherPlan ? [empresa, otherPlan] : [empresa];
    const user: any = { id: 5, is_pro: true, subscriptionPlans: plans };
    const planEdits: any[] = [];
    const userEdits: any[] = [];
    const mpSubs = [
      {
        id: "mp-empresa",
        status: "authorized",
        date_created: "2026-01-01T00:00:00.000Z",
        preapproval_plan_id: "a050af34a38f44dbbe2d8f86e5e298b5",
        auto_recurring: { transaction_amount: 30000 },
      },
      ...(otherPlan?.provider === "mercadopago"
        ? [{ id: otherPlan.mpPreapprovalId, status: "authorized", date_created: "2026-01-01T00:00:00.000Z", reason: "Membresía Underc0de PRO", auto_recurring: { transaction_amount: 3000 } }]
        : []),
    ];
    const action = SyncMercadoPagoSubscriptionsAction(
      {
        syncSubscriptions: async () => mpSubs,
        getPreapprovalById: async (id: string) => mpSubs.find((s) => s.id === id) ?? null,
        syncPayments: async () => [],
      } as any,
      {
        getOne: async (q: any) => plans.find((p) => p.mpPreapprovalId === q.mpPreapprovalId) ?? null,
        get: async (q: any) => ({ subscriptionPlans: q?.page_number ? [] : plans.filter((p) => p.status === "ACTIVE") }),
        edit: async (data: any, id: string) => {
          planEdits.push({ ...data, id });
          const row = plans.find((p) => String(p.id) === id);
          if (row) Object.assign(row, data);
        },
      } as any,
      { getOne: async () => null } as any,
      {
        getById: async () => user,
        getOne: async () => null,
        get: async () => ({ users: user.is_pro ? [user] : [] }),
        edit: async (data: any) => {
          userEdits.push(data);
          Object.assign(user, data);
          return [1];
        },
      } as any
    );
    const res = await action.execute();
    return { res, user, planEdits, empresa };
  };

  it("solo Empresa Amiga: guarda el tipo y saca el PRO", async () => {
    const { res, user, empresa } = await run(null);
    assert.equal(empresa.planKind, "empresa_amiga");
    assert.equal(empresa.mpAmount, 30000);
    assert.equal(user.is_pro, false);
    assert.equal(empresa.status, "ACTIVE"); // la suscripción de empresa no se cancela
    assert.equal(res.planKinds.empresa_amiga, 1);
  });

  it("Empresa Amiga + PRO de MP: sigue PRO", async () => {
    const { user } = await run({ id: 2, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "mp-pro" });
    assert.equal(user.is_pro, true);
  });

  it("Empresa Amiga + Apple o grant interno: sigue PRO", async () => {
    const apple = await run({ id: 3, userId: 5, status: "ACTIVE", provider: "apple", mpPreapprovalId: "apple-1" });
    assert.equal(apple.user.is_pro, true);
    const admin = await run({ id: 4, userId: 5, status: "ACTIVE", mpPreapprovalId: "admin-5" });
    assert.equal(admin.user.is_pro, true);
  });
});
