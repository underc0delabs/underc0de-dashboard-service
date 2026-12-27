import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EditUserAction } from "./EditUserAction.js";
import { resolveIsProAfterMpSync } from "../domain/userVipPolicy.js";

type Plan = { id: number; userId: number; status: string; mpPreapprovalId: string; [k: string]: any };

const build = (initialPlans: Plan[]) => {
  const plans: Plan[] = initialPlans.map((p) => ({ ...p }));
  let nextId = 100;
  const userEdits: any[] = [];
  const plansRepo: any = {
    get: async (q: any) => ({
      subscriptionPlans: plans.filter(
        (p) =>
          (q.userId == null || String(p.userId) === String(q.userId)) &&
          (q.status == null || p.status === q.status)
      ),
    }),
    getOne: async (q: any) =>
      plans.find((p) => p.mpPreapprovalId === q.mpPreapprovalId) ?? null,
    edit: async (data: any, id: string) => {
      const p = plans.find((x) => String(x.id) === String(id))!;
      Object.assign(p, data);
    },
    save: async (data: any) => {
      const row = { id: nextId++, ...data };
      plans.push(row);
      return row;
    },
  };
  const usersRepo: any = {
    edit: async (data: any) => {
      userEdits.push(data);
    },
    getById: async () => ({ id: 5, is_pro: userEdits.at(-1)?.is_pro, subscriptionPlans: plans }),
  };
  const action = EditUserAction(usersRepo, { hash: (v: string) => v } as any, plansRepo);
  const run = (sub: string) => action.execute({ subscription: sub } as any, "5", { isAdminEdit: true });
  return { action, run, plans, userEdits };
};

describe("EditUserAction - activar/desactivar desde el panel", () => {
  it("activar crea una concesión admin-<id> y NO reutiliza la fila vieja de Mercado Pago", async () => {
    const { run, plans, userEdits } = build([
      { id: 1, userId: 5, status: "CANCELLED", mpPreapprovalId: "mp-old" },
    ]);
    await run("ACTIVE");
    const grant = plans.find((p) => p.mpPreapprovalId === "admin-5")!;
    assert.equal(grant.status, "ACTIVE");
    assert.equal(plans.find((p) => p.id === 1)!.status, "CANCELLED");
    assert.equal(userEdits[0].is_pro, true);
  });

  it("la concesión creada sobrevive a un sync de MP que dice cancelled", async () => {
    const { run, plans } = build([
      { id: 1, userId: 5, status: "CANCELLED", mpPreapprovalId: "mp-old" },
    ]);
    await run("ACTIVE");
    // Un sync solo opera sobre la fila de MP (su id real); la concesión es otra fila.
    const mpRow = plans.find((p) => p.mpPreapprovalId === "mp-old")!;
    mpRow.status = "CANCELLED";
    assert.equal(resolveIsProAfterMpSync(false, plans), true);
  });

  it("activar de nuevo reutiliza la concesión existente sin duplicarla", async () => {
    const { run, plans } = build([
      { id: 7, userId: 5, status: "CANCELLED", mpPreapprovalId: "admin-5" },
    ]);
    await run("ACTIVE");
    assert.equal(plans.filter((p) => p.mpPreapprovalId === "admin-5").length, 1);
    assert.equal(plans.find((p) => p.id === 7)!.status, "ACTIVE");
  });

  it("al activar se cancelan otros planes ACTIVE y queda solo la concesión", async () => {
    const { run, plans } = build([
      { id: 1, userId: 5, status: "ACTIVE", mpPreapprovalId: "mp-live" },
    ]);
    await run("ACTIVE");
    const active = plans.filter((p) => p.status === "ACTIVE");
    assert.deepEqual(active.map((p) => p.mpPreapprovalId), ["admin-5"]);
  });

  it("no toca los planes de otro usuario", async () => {
    const { run, plans } = build([
      { id: 1, userId: 9, status: "ACTIVE", mpPreapprovalId: "mp-ajeno" },
    ]);
    await run("ACTIVE");
    assert.equal(plans.find((p) => p.id === 1)!.status, "ACTIVE");
  });

  it("desactivar cancela todos los ACTIVE, incluida la concesión interna", async () => {
    const { run, plans, userEdits } = build([
      { id: 1, userId: 5, status: "ACTIVE", mpPreapprovalId: "admin-5" },
      { id: 2, userId: 5, status: "ACTIVE", mpPreapprovalId: "mp-live" },
      { id: 3, userId: 5, status: "PENDING", mpPreapprovalId: "mp-pend" },
    ]);
    await run("CANCELLED");
    assert.deepEqual(plans.map((p) => p.status), ["CANCELLED", "CANCELLED", "PENDING"]);
    assert.equal(userEdits[0].is_pro, false);
  });

  it("desactivar vence la fecha de cobro para que no quede 'cancelada con acceso'", async () => {
    const future = new Date("2099-12-31T00:00:00.000Z");
    const { run, plans } = build([
      { id: 1, userId: 5, status: "ACTIVE", mpPreapprovalId: "admin-5", nextPaymentDate: future },
      { id: 2, userId: 5, status: "CANCELLED", mpPreapprovalId: "mp-old", nextPaymentDate: future },
      { id: 3, userId: 5, status: "CANCELLED", mpPreapprovalId: "mp-older", nextPaymentDate: new Date("2020-01-01") },
    ]);
    await run("CANCELLED");
    const now = Date.now();
    assert.ok(new Date(plans[0].nextPaymentDate).getTime() < now);
    assert.ok(new Date(plans[1].nextPaymentDate).getTime() < now);
    assert.equal(new Date(plans[2].nextPaymentDate).getTime(), new Date("2020-01-01").getTime());
  });

  it("una edición que no es de admin ignora el estado de suscripción", async () => {
    const { action, plans, userEdits } = build([]);
    await action.execute({ name: "Pepe", subscription: "ACTIVE" } as any, "5", {});
    assert.equal(plans.length, 0);
    assert.equal(userEdits[0].is_pro, undefined);
  });
});

describe("EditUserAction - lo que el propio usuario puede cambiar", () => {
  it("desde la app no se puede cambiar email, usuario, tipo, estado ni contraseña", async () => {
    const userEdits: any[] = [];
    const action = EditUserAction(
      { edit: async (d: any) => { userEdits.push(d); }, getById: async () => ({ id: 5, subscriptionPlans: [] }) } as any,
      { hash: (v: string) => v } as any,
      { get: async () => ({ subscriptionPlans: [] }) } as any
    );
    await action.execute(
      {
        name: "Nuevo",
        mercadopago_email: "pagador@mp.com",
        email: "cobros@underc0de.test",
        username: "otro",
        userType: 1,
        status: false,
        password: "x",
        idNumber: "1",
      } as any,
      "5",
      { isAdminEdit: false }
    );
    const sent = userEdits[0];
    assert.equal(sent.name, "Nuevo");
    assert.equal(sent.mercadopago_email, "pagador@mp.com");
    for (const k of ["email", "username", "userType", "status", "password", "idNumber"]) {
      assert.equal(k in sent, false, `no debería mandar ${k}`);
    }
  });
});

describe("EditUserAction - perfil profesional", () => {
  const build = () => {
    const userEdits: any[] = [];
    const action = EditUserAction(
      { edit: async (d: any) => { userEdits.push(d); }, getById: async () => ({ id: 5, subscriptionPlans: [] }) } as any,
      { hash: (v: string) => v } as any,
      { get: async () => ({ subscriptionPlans: [] }) } as any
    );
    return { action, userEdits };
  };

  it("el propio usuario puede editar su perfil profesional junto con los datos personales", async () => {
    const { action, userEdits } = build();
    await action.execute(
      {
        name: "Nuevo",
        headline: "Pentester",
        skills: ["Python"],
        githubUrl: "https://github.com/neo",
        email: "otro@x.com",
      } as any,
      "5",
      { isAdminEdit: false }
    );
    const sent = userEdits[0];
    assert.equal(sent.headline, "Pentester");
    assert.deepEqual(sent.skills, ["Python"]);
    assert.equal(sent.githubUrl, "https://github.com/neo");
    assert.equal("email" in sent, false);
  });

  it("si un campo es inválido no guarda nada y responde UC-PRO-001", async () => {
    const { action, userEdits } = build();
    await assert.rejects(
      action.execute({ name: "Nuevo", websiteUrl: "javascript:alert(1)" } as any, "5", { isAdminEdit: false }),
      (e: any) => e.code === "UC-PRO-001" && e.status === 400
    );
    assert.equal(userEdits.length, 0);
  });
});

describe("EditUserAction - fecha de nacimiento", () => {
  const make = () => {
    const edits: any[] = [];
    const usersRepo: any = {
      edit: async (data: any) => {
        edits.push(data);
      },
      getById: async () => ({ id: 5 }),
    };
    const action = EditUserAction(usersRepo, { hash: (v: string) => v } as any, {} as any);
    return { action, edits };
  };

  it("desde la app guarda una fecha válida", async () => {
    const { action, edits } = make();
    await action.execute({ birthday: "10/05/1990" } as any, "5");
    assert.equal((edits[0].birthday as Date).getFullYear(), 1990);
  });

  it("desde la app rechaza basura y fechas fuera de 10–100 años sin guardar nada", async () => {
    for (const bad of ["hola", "31/02/1990", "01/01/2025", "01/01/1900"]) {
      const { action, edits } = make();
      await assert.rejects(action.execute({ birthday: bad, name: "X" } as any, "5"), (e: any) => {
        assert.equal(e.code, "UC-USR-005");
        assert.equal(e.status, 400);
        return true;
      });
      assert.equal(edits.length, 0, bad);
    }
  });

  it("vacío no toca la fecha guardada (antes guardaba 'hoy')", async () => {
    const { action, edits } = make();
    await action.execute({ birthday: "", name: "X" } as any, "5");
    assert.equal("birthday" in edits[0], false);
    assert.equal(edits[0].name, "X");
  });

  it("el panel puede corregir una fecha fuera del rango de la app", async () => {
    const { action, edits } = make();
    await action.execute({ birthday: "2022-04-25" } as any, "5", { isAdminEdit: true });
    assert.equal((edits[0].birthday as Date).getFullYear(), 2022);
  });
});

