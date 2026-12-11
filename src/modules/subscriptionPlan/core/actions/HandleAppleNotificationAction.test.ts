import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { HandleAppleNotificationAction } from "./HandleAppleNotificationAction.js";
import { appleTestDb, recordingLog, silentLog } from "./appleTestDb.js";
import { signTestJws, TEST_ROOT_PEM } from "../../../../services/appleIap/__fixtures__/testSigner.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const BUNDLE = "com.underc0de.org";
const PRODUCT = "com.underc0d3e.pro.monthly";
const OTID = "2000000001";

const tx = (over: Record<string, unknown> = {}) => ({
  transactionId: "2000000002",
  originalTransactionId: OTID,
  bundleId: BUNDLE,
  productId: PRODUCT,
  environment: "Production",
  purchaseDate: NOW - DAY,
  expiresDate: NOW + 30 * DAY,
  signedDate: NOW,
  ...over,
});

interface NotifOpts {
  type: string;
  subtype?: string;
  tx?: Record<string, unknown> | null;
  renewal?: Record<string, unknown> | null;
  data?: Record<string, unknown>;
  uuid?: string;
  signedDate?: number;
  chain?: "signing" | "attacker";
  txChain?: "signing" | "attacker";
}

const notification = async (o: NotifOpts) => {
  const data: Record<string, unknown> = { bundleId: BUNDLE, environment: "Production", ...o.data };
  if (o.tx !== null) data.signedTransactionInfo = await signTestJws(tx(o.tx ?? {}), o.txChain);
  if (o.renewal) {
    data.signedRenewalInfo = await signTestJws({
      originalTransactionId: OTID,
      environment: "Production",
      productId: PRODUCT,
      autoRenewProductId: PRODUCT,
      signedDate: NOW,
      ...o.renewal,
    });
  }
  return signTestJws(
    {
      notificationType: o.type,
      ...(o.subtype ? { subtype: o.subtype } : {}),
      notificationUUID: o.uuid ?? randomUUID(),
      version: "2.0",
      signedDate: o.signedDate ?? NOW,
      data,
    },
    o.chain,
  );
};

const appleRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  userId: 5,
  status: "ACTIVE",
  provider: "apple",
  mpPreapprovalId: `apple-${OTID}`,
  originalTransactionId: OTID,
  transactionId: "2000000001",
  environment: "Production",
  expirationDate: new Date(NOW + DAY),
  ...over,
});

const setup = (plans: any[] = [appleRow()], users: any[] = [{ id: 5, is_pro: true }], log: any = silentLog) => {
  const db = appleTestDb(plans, users);
  const action = HandleAppleNotificationAction({
    subscriptionPlanRepository: db.planRepo as any,
    userRepository: db.userRepo as any,
    store: db.store,
    verifyOptions: { rootPem: TEST_ROOT_PEM },
    now: () => NOW,
    log,
  });
  return { db, action };
};

describe("Apple notifications: cada tipo", () => {
  it("SUBSCRIBED reactiva una fila vencida y da PRO", async () => {
    const { db, action } = setup([appleRow({ status: "EXPIRED" })], [{ id: 5, is_pro: false }]);
    const res = await action.execute(await notification({ type: "SUBSCRIBED", subtype: "RESUBSCRIBE" }));
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "applied");
    assert.equal(db.plans[0].status, "ACTIVE");
    assert.equal(db.plans[0].expirationDate.getTime(), NOW + 30 * DAY);
    assert.equal(db.plans[0].transactionId, "2000000002");
    assert.ok(db.plans[0].lastValidatedAt instanceof Date);
    assert.equal(db.users[0].is_pro, true);
  });

  it("DID_RENEW extiende el vencimiento y guarda la transacción nueva", async () => {
    const { db, action } = setup();
    const res = await action.execute(
      await notification({ type: "DID_RENEW", tx: { transactionId: "2000000099", expiresDate: NOW + 31 * DAY } }),
    );
    assert.equal(res.httpStatus, 200);
    assert.equal(db.plans[0].status, "ACTIVE");
    assert.equal(db.plans[0].transactionId, "2000000099");
    assert.equal(db.plans[0].expirationDate.getTime(), NOW + 31 * DAY);
    assert.equal(db.plans[0].nextPaymentDate.getTime(), NOW + 31 * DAY);
    assert.equal(db.users[0].is_pro, true);
  });

  it("DID_CHANGE_RENEWAL_STATUS (desactivó la renovación) mantiene PRO hasta el vencimiento", async () => {
    const { db, action } = setup();
    const res = await action.execute(
      await notification({ type: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_DISABLED", renewal: { autoRenewStatus: 0 } }),
    );
    assert.equal(res.httpStatus, 200);
    assert.equal(db.plans[0].status, "ACTIVE");
    assert.equal(db.users[0].is_pro, true);
  });

  it("DID_FAIL_TO_RENEW con período de gracia futuro sigue PRO hasta el fin de la gracia", async () => {
    const { db, action } = setup();
    const grace = NOW + 6 * DAY;
    const res = await action.execute(
      await notification({
        type: "DID_FAIL_TO_RENEW",
        subtype: "GRACE_PERIOD",
        tx: { expiresDate: NOW - DAY },
        renewal: { gracePeriodExpiresDate: grace, isInBillingRetryPeriod: true },
      }),
    );
    assert.equal(res.httpStatus, 200);
    assert.equal(db.plans[0].status, "ACTIVE");
    assert.equal(db.plans[0].expirationDate.getTime(), grace);
    assert.equal(db.users[0].is_pro, true);
  });

  it("DID_FAIL_TO_RENEW sin gracia (o con gracia ya vencida) saca el PRO", async () => {
    for (const renewal of [{ isInBillingRetryPeriod: true }, { gracePeriodExpiresDate: NOW - 1000 }]) {
      const { db, action } = setup();
      const res = await action.execute(
        await notification({ type: "DID_FAIL_TO_RENEW", tx: { expiresDate: NOW - DAY }, renewal }),
      );
      assert.equal(res.httpStatus, 200);
      assert.equal(db.plans[0].status, "PAYMENT_FAILED");
      assert.equal(db.users[0].is_pro, false);
    }
  });

  for (const type of ["EXPIRED", "GRACE_PERIOD_EXPIRED"]) {
    it(`${type} vence la fila y saca el PRO`, async () => {
      const { db, action } = setup();
      const res = await action.execute(
        await notification({ type, subtype: type === "EXPIRED" ? "VOLUNTARY" : undefined, tx: { expiresDate: NOW - DAY } }),
      );
      assert.equal(res.httpStatus, 200);
      assert.equal(db.plans[0].status, "EXPIRED");
      assert.equal(db.users[0].is_pro, false);
    });
  }

  for (const type of ["REFUND", "REVOKE"]) {
    it(`${type} revoca aunque el período no haya terminado`, async () => {
      const { db, action } = setup();
      const res = await action.execute(
        await notification({ type, tx: { revocationDate: NOW - 1000, revocationReason: 0 } }),
      );
      assert.equal(res.httpStatus, 200);
      assert.equal(db.plans[0].status, "CANCELLED");
      assert.equal(db.users[0].is_pro, false);
    });
  }

  it("TEST responde 200 sin tocar nada", async () => {
    const { db, action } = setup();
    const res = await action.execute(await notification({ type: "TEST", tx: null }));
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "test");
    assert.equal(db.planEdits.length, 0);
    assert.equal(db.userEdits.length, 0);
  });

  it("un tipo que no cambia el estado (PRICE_INCREASE) responde 200 sin tocar nada", async () => {
    const { db, action } = setup();
    const res = await action.execute(await notification({ type: "PRICE_INCREASE", subtype: "PENDING" }));
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "ignored");
    assert.equal(db.planEdits.length, 0);
  });
});

describe("Apple notifications: idempotencia y orden", () => {
  it("la misma notificación dos veces se aplica una sola vez", async () => {
    const { db, action } = setup();
    const payload = await notification({ type: "EXPIRED", tx: { expiresDate: NOW - DAY } });
    const first = await action.execute(payload);
    const second = await action.execute(payload);
    assert.equal(first.outcome, "applied");
    assert.equal(second.httpStatus, 200);
    assert.equal(second.outcome, "duplicate");
    assert.equal(db.planEdits.length, 1);
    assert.equal(db.userEdits.length, 1);
  });

  it("una notificación más vieja que la última aplicada no revive la suscripción", async () => {
    const { db, action } = setup();
    await action.execute(await notification({ type: "EXPIRED", tx: { expiresDate: NOW - DAY }, signedDate: NOW }));
    const old = await action.execute(await notification({ type: "SUBSCRIBED", signedDate: NOW - 60_000 }));
    assert.equal(old.httpStatus, 200);
    assert.equal(old.outcome, "stale");
    assert.equal(db.plans[0].status, "EXPIRED");
    assert.equal(db.users[0].is_pro, false);
  });

  it("si falla el procesamiento responde 500 y el reintento de Apple se procesa", async () => {
    const { db, action } = setup();
    const realEdit = db.planRepo.edit;
    let fail = true;
    db.planRepo.edit = async (...args: [any, string]) => {
      if (fail) {
        fail = false;
        throw new Error("db caída");
      }
      return realEdit(...args);
    };
    const payload = await notification({ type: "EXPIRED", tx: { expiresDate: NOW - DAY } });
    assert.equal((await action.execute(payload)).httpStatus, 500);
    const retry = await action.execute(payload);
    assert.equal(retry.httpStatus, 200);
    assert.equal(retry.outcome, "applied");
    assert.equal(db.plans[0].status, "EXPIRED");
  });
});

describe("Apple notifications: payloads inválidos o ajenos", () => {
  const assertUntouched = (db: ReturnType<typeof appleTestDb>) => {
    assert.equal(db.planEdits.length, 0);
    assert.equal(db.userEdits.length, 0);
    assert.equal(db.plans.length, 1);
    assert.equal(db.plans[0].status, "ACTIVE");
  };

  it("rechaza con 400 payloads que no son un JWS válido", async () => {
    const { db, action } = setup();
    const valid = await notification({ type: "SUBSCRIBED" });
    const [h, p, s] = valid.split(".");
    const tampered = `${h}.${Buffer.from(
      JSON.stringify({ notificationType: "SUBSCRIBED", notificationUUID: randomUUID(), signedDate: NOW, data: {} }),
    ).toString("base64url")}.${s}`;
    for (const bad of [undefined, null, 42, {}, "", "abc", "a.b.c", "x".repeat(70_000), tampered, `${h}.${p}`]) {
      const res = await action.execute(bad);
      assert.equal(res.httpStatus, 400, String(bad).slice(0, 20));
    }
    assertUntouched(db);
  });

  it("rechaza una notificación firmada con una cadena que no termina en el root de confianza", async () => {
    const { db, action } = setup([appleRow({ status: "EXPIRED" })], [{ id: 5, is_pro: false }]);
    const res = await action.execute(await notification({ type: "SUBSCRIBED", chain: "attacker" }));
    assert.equal(res.httpStatus, 400);
    assert.equal(res.reason, "invalid_chain");
    assert.equal(db.plans[0].status, "EXPIRED");
    assert.equal(db.users[0].is_pro, false);
  });

  it("rechaza una transacción interna firmada por otra cadena aunque el sobre sea válido", async () => {
    const { db, action } = setup([appleRow({ status: "EXPIRED" })], [{ id: 5, is_pro: false }]);
    const res = await action.execute(await notification({ type: "SUBSCRIBED", txChain: "attacker" }));
    assert.equal(res.httpStatus, 400);
    assert.equal(db.plans[0].status, "EXPIRED");
  });

  it("rechaza bundleId ajeno en la notificación o en la transacción", async () => {
    const { db, action } = setup();
    const a = await action.execute(
      await notification({ type: "EXPIRED", data: { bundleId: "com.attacker.app" }, tx: { expiresDate: NOW - DAY } }),
    );
    const b = await action.execute(
      await notification({ type: "EXPIRED", tx: { bundleId: "com.attacker.app", expiresDate: NOW - DAY } }),
    );
    assert.equal(a.httpStatus, 400);
    assert.equal(a.reason, "bundle_mismatch");
    assert.equal(b.httpStatus, 400);
    assert.equal(b.reason, "bundle_mismatch");
    assertUntouched(db);
  });

  it("una notificación de resumen solo se acepta con nuestro bundle", async () => {
    const { db, action } = setup();
    const summary = (bundleId: string) =>
      signTestJws({
        notificationType: "RENEWAL_EXTENSION",
        subtype: "SUMMARY",
        notificationUUID: randomUUID(),
        signedDate: NOW,
        summary: { bundleId, environment: "Production", requestIdentifier: "x" },
      });
    const foreign = await action.execute(await summary("com.attacker.app"));
    const ours = await action.execute(await summary(BUNDLE));
    assert.equal(foreign.httpStatus, 400);
    assert.equal(ours.httpStatus, 200);
    assert.equal(ours.outcome, "ignored");
    assert.equal(db.notifications.size, 1);
    assertUntouched(db);
  });

  it("un productId ajeno no cambia nada (200, sin reintentos)", async () => {
    const { db, action } = setup();
    const res = await action.execute(
      await notification({ type: "EXPIRED", tx: { productId: "com.underc0de.other", expiresDate: NOW - DAY } }),
    );
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "ignored");
    assertUntouched(db);
  });

  it("rechaza environment inconsistente entre notificación, transacción y renovación", async () => {
    const { db, action } = setup();
    const a = await action.execute(await notification({ type: "EXPIRED", tx: { environment: "Sandbox" } }));
    const b = await action.execute(await notification({ type: "DID_RENEW", renewal: { environment: "Sandbox" } }));
    const c = await action.execute(await notification({ type: "DID_RENEW", data: { environment: "Xcode" } }));
    assert.deepEqual([a.httpStatus, b.httpStatus, c.httpStatus], [400, 400, 400]);
    assertUntouched(db);
  });

  it("rechaza una renovación de otra suscripción", async () => {
    const { db, action } = setup();
    const res = await action.execute(
      await notification({ type: "DID_FAIL_TO_RENEW", renewal: { originalTransactionId: "999", gracePeriodExpiresDate: NOW + DAY } }),
    );
    assert.equal(res.httpStatus, 400);
    assertUntouched(db);
  });

  it("una notificación de Sandbox no toca una fila de Production", async () => {
    const { db, action } = setup();
    const res = await action.execute(
      await notification({
        type: "EXPIRED",
        data: { environment: "Sandbox" },
        tx: { environment: "Sandbox", expiresDate: NOW - DAY },
      }),
    );
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "ignored");
    assertUntouched(db);
  });

  it("el log de un rechazo no incluye el payload", async () => {
    const { log, entries } = recordingLog();
    const { action } = setup(undefined, undefined, log);
    const payload = await notification({ type: "SUBSCRIBED", chain: "attacker" });
    await action.execute(payload);
    const serialized = JSON.stringify(entries);
    assert.ok(serialized.includes("invalid_chain"));
    assert.ok(!serialized.includes(payload.slice(0, 40)));
  });
});

describe("Apple notifications: dueño de la fila", () => {
  it("si no existe la fila responde 200 y no crea nada", async () => {
    const { db, action } = setup([], [{ id: 5, is_pro: false }]);
    const res = await action.execute(await notification({ type: "SUBSCRIBED" }));
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "no_owner");
    assert.equal(db.plans.length, 0);
    assert.equal(db.userEdits.length, 0);
  });

  it("si la fila no tiene userId responde 200 y no le da PRO a nadie", async () => {
    const { db, action } = setup([appleRow({ userId: null, status: "EXPIRED" })], [{ id: 5, is_pro: false }]);
    const res = await action.execute(await notification({ type: "SUBSCRIBED" }));
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outcome, "no_owner");
    assert.equal(db.plans[0].status, "EXPIRED");
    assert.equal(db.plans[0].userId, null);
    assert.equal(db.userEdits.length, 0);
  });
});

describe("Apple notifications: is_pro sobre todas las suscripciones", () => {
  const mpActive = {
    id: 2,
    userId: 5,
    status: "ACTIVE",
    provider: "mercadopago",
    mpPreapprovalId: "2c938084abcdef",
  };

  it("Apple vencida con Mercado Pago activo sigue PRO", async () => {
    const { db, action } = setup([appleRow(), mpActive]);
    const res = await action.execute(await notification({ type: "EXPIRED", tx: { expiresDate: NOW - DAY } }));
    assert.equal(res.httpStatus, 200);
    assert.equal(db.plans[0].status, "EXPIRED");
    assert.equal(db.users[0].is_pro, true);
  });

  it("Apple renovada da PRO aunque Mercado Pago esté cancelado", async () => {
    const { db, action } = setup(
      [appleRow({ status: "EXPIRED" }), { ...mpActive, status: "CANCELLED" }],
      [{ id: 5, is_pro: false }],
    );
    await action.execute(await notification({ type: "DID_RENEW" }));
    assert.equal(db.users[0].is_pro, true);
  });
});
