import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CreateSubscriptionAction } from "./CreateSubscriptionAction.js";

const build = (pendingMpStatus: string) => {
  const pending: any = { id: 7, userId: 5, status: "PENDING", mpPreapprovalId: "mp-old" };
  const edits: any[] = [];
  const saved: any[] = [];
  const userEdits: any[] = [];
  let created = 0;
  const action = CreateSubscriptionAction(
    {
      getPreapprovalById: async () => ({ id: "mp-old", status: pendingMpStatus }),
      createPreapproval: async () => {
        created++;
        return { id: "mp-new", init_point: "https://mp/checkout", status: "pending" };
      },
    } as any,
    {
      get: async () => ({ subscriptionPlans: [pending] }),
      edit: async (data: any, id: string) => {
        edits.push({ ...data, id });
      },
      save: async (data: any) => {
        saved.push(data);
      },
    } as any,
    {
      getById: async () => ({ id: 5, email: "u@test.com" }),
      edit: async (data: any) => {
        userEdits.push(data);
      },
    } as any,
    { getByKey: async () => ({ value: "3000" }) } as any
  );
  return { action, edits, saved, userEdits, getCreated: () => created };
};

describe("CreateSubscriptionAction - checkouts pendientes previos", () => {
  it("no cancela ni duplica un checkout previo que MP ya tiene authorized", async () => {
    const { action, edits, saved, userEdits, getCreated } = build("authorized");
    const res = await action.execute({ userId: "5" });
    assert.equal(res.already_active, true);
    assert.equal(res.preapproval_id, "mp-old");
    assert.equal(res.init_point, null);
    assert.deepEqual(edits.map((e) => e.status), ["ACTIVE"]);
    assert.equal(userEdits.at(-1).is_pro, true);
    assert.equal(getCreated(), 0);
    assert.equal(saved.length, 0);
  });

  it("cancela el checkout previo si sigue pendiente y crea uno nuevo", async () => {
    const { action, edits, saved, getCreated } = build("pending");
    const res = await action.execute({ userId: "5" });
    assert.equal(res.preapproval_id, "mp-new");
    assert.deepEqual(edits.map((e) => e.status), ["CANCELLED"]);
    assert.equal(getCreated(), 1);
    assert.equal(saved.length, 1);
  });
});

describe("CreateSubscriptionAction - email de Mercado Pago y cuenta cobradora", () => {
  const COLLECTOR = "cobros@underc0de.test";
  const withCollector = async (fn: () => Promise<void>) => {
    const prev = process.env.MERCADO_PAGO_COLLECTOR_EMAIL;
    process.env.MERCADO_PAGO_COLLECTOR_EMAIL = COLLECTOR;
    try {
      await fn();
    } finally {
      if (prev === undefined) delete process.env.MERCADO_PAGO_COLLECTOR_EMAIL;
      else process.env.MERCADO_PAGO_COLLECTOR_EMAIL = prev;
    }
  };

  it("poner el email del cobrador como email de MP no da PRO gratis", async () => {
    await withCollector(async () => {
      const { action, saved, userEdits, getCreated } = build("pending");
      await assert.rejects(
        action.execute({ userId: "5", mercadopagoEmail: "Cobros@Underc0de.test" }),
        (e: any) => e.name === "InvalidMercadoPagoEmailException"
      );
      assert.equal(saved.length, 0);
      assert.equal(getCreated(), 0);
      assert.ok(!userEdits.some((u) => u.is_pro === true));
      assert.ok(!userEdits.some((u) => u.mercadopago_email));
    });
  });

  it("si MP responde 'payer and collector cannot be the same' no se otorga PRO", async () => {
    await withCollector(async () => {
      const userEdits: any[] = [];
      const saved: any[] = [];
      const err: any = new Error("Request failed");
      err.isAxiosError = true;
      err.response = { data: { message: "Payer and collector cannot be the same user" } };
      const action = CreateSubscriptionAction(
        { createPreapproval: async () => { throw err; } } as any,
        { get: async () => ({ subscriptionPlans: [] }), save: async (d: any) => saved.push(d), getOne: async () => null } as any,
        {
          getById: async () => ({ id: 5, email: "u@test.com" }),
          edit: async (d: any) => { userEdits.push(d); },
        } as any,
        { getByKey: async () => ({ value: "3000" }) } as any
      );
      await assert.rejects(
        action.execute({ userId: "5", mercadopagoEmail: "otro@test.com" }),
        (e: any) => e.name === "InvalidMercadoPagoEmailException"
      );
      assert.ok(!userEdits.some((u) => u.is_pro === true));
      assert.equal(saved.length, 0);
    });
  });

  it("rechaza un email de MP con formato inválido", async () => {
    const { action, getCreated } = build("pending");
    await assert.rejects(
      action.execute({ userId: "5", mercadopagoEmail: "no-es-un-email" }),
      (e: any) => e.name === "InvalidMercadoPagoEmailException"
    );
    assert.equal(getCreated(), 0);
  });

  it("guarda el email de MP válido y crea el checkout con ese email", async () => {
    const payers: string[] = [];
    const userEdits: any[] = [];
    const action = CreateSubscriptionAction(
      {
        createPreapproval: async (email: string) => {
          payers.push(email);
          return { id: "mp-1", init_point: "https://mp/checkout", status: "pending" };
        },
      } as any,
      { get: async () => ({ subscriptionPlans: [] }), save: async () => undefined } as any,
      { getById: async () => ({ id: 5, email: "u@test.com" }), edit: async (d: any) => { userEdits.push(d); } } as any,
      { getByKey: async () => ({ value: "3000" }) } as any
    );
    const res = await action.execute({ userId: "5", mercadopagoEmail: "pagador@mp.com" });
    assert.equal(res.init_point, "https://mp/checkout");
    assert.deepEqual(payers, ["pagador@mp.com"]);
    assert.equal(userEdits[0].mercadopago_email, "pagador@mp.com");
  });
});
