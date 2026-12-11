import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { VerifyAppleSubscriptionAction } from "./VerifyAppleSubscriptionAction.js";
import { RestoreAppleSubscriptionAction } from "./RestoreAppleSubscriptionAction.js";
import { ExpireAppleSubscriptionsAction } from "./ExpireAppleSubscriptionsAction.js";
import { appleTestDb, silentLog } from "./appleTestDb.js";
import { AppleIapError } from "../../../../services/appleIap/verifyAppleJws.js";
import { signTestJws, TEST_ROOT_PEM } from "../../../../services/appleIap/__fixtures__/testSigner.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const OTID = "3000000001";

const tx = (over: Record<string, unknown> = {}) => ({
  transactionId: "3000000002",
  originalTransactionId: OTID,
  bundleId: "com.underc0de.org",
  productId: "com.underc0d3e.pro.monthly",
  environment: "Production",
  purchaseDate: NOW - DAY,
  expiresDate: NOW + 30 * DAY,
  ...over,
});

const verifyInput = async (over: Record<string, unknown> = {}, chain?: "signing" | "attacker") => ({
  userId: "5",
  // Los ids del body no se usan: salen del JWS.
  transactionId: "body-ignored",
  originalTransactionId: "body-ignored",
  productId: "body-ignored",
  signedTransactionInfo: await signTestJws(tx(over), chain),
  environment: "Production",
});

const setupVerify = (plans: any[] = [], users: any[] = [{ id: 5, is_pro: false }]) => {
  const db = appleTestDb(plans, users);
  const action = VerifyAppleSubscriptionAction(db.planRepo as any, db.userRepo as any, {
    verifyOptions: { rootPem: TEST_ROOT_PEM },
    now: () => NOW,
  });
  return { db, action };
};

const rejectsWith = async (promise: Promise<unknown>, reason: string) => {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof AppleIapError, String(error));
    assert.equal(error.reason, reason);
    return true;
  });
};

describe("apple/verify", () => {
  it("crea la fila con los ids y el environment del JWS y da PRO", async () => {
    const { db, action } = setupVerify();
    const res = await action.execute(await verifyInput({ environment: "Sandbox" }));
    assert.equal(res.user_is_pro, true);
    assert.equal(db.plans.length, 1);
    assert.equal(db.plans[0].originalTransactionId, OTID);
    assert.equal(db.plans[0].transactionId, "3000000002");
    assert.equal(db.plans[0].environment, "Sandbox");
    assert.equal(db.plans[0].userId, 5);
  });

  it("una renovación verificada vuelve a ACTIVE una fila que el job marcó EXPIRED (upsert)", async () => {
    const { db, action } = setupVerify([
      { id: 1, userId: 5, status: "EXPIRED", provider: "apple", originalTransactionId: OTID, transactionId: "3000000001", mpPreapprovalId: `apple-${OTID}` },
    ]);
    const res = await action.execute(await verifyInput());
    assert.equal(res.subscription_status, "ACTIVE");
    assert.equal(db.plans.length, 1);
    assert.equal(db.plans[0].status, "ACTIVE");
    assert.equal(db.users[0].is_pro, true);
  });

  it("motivos de rechazo: cadena ajena, bundle, producto, incompleta y otra cuenta", async () => {
    const { action } = setupVerify([
      { id: 1, userId: 9, status: "ACTIVE", provider: "apple", originalTransactionId: "4000000001", mpPreapprovalId: "apple-4000000001" },
    ]);
    await rejectsWith(action.execute(await verifyInput({}, "attacker")), "invalid_chain");
    await rejectsWith(action.execute(await verifyInput({ bundleId: "com.attacker.app" })), "bundle_mismatch");
    await rejectsWith(action.execute(await verifyInput({ bundleId: undefined })), "bundle_mismatch");
    await rejectsWith(action.execute(await verifyInput({ productId: "otro" })), "product_mismatch");
    await rejectsWith(action.execute(await verifyInput({ originalTransactionId: undefined })), "incomplete");
    await rejectsWith(action.execute(await verifyInput({ originalTransactionId: "4000000001" })), "other_account");
    await rejectsWith(action.execute({ ...(await verifyInput()), signedTransactionInfo: "no.es.jws" }), "bad_jws");
  });

  it("un JWS viejo no revive una suscripción reembolsada", async () => {
    const { db, action } = setupVerify([
      {
        id: 1, userId: 5, status: "CANCELLED", provider: "apple", originalTransactionId: OTID,
        transactionId: "3000000002", mpPreapprovalId: `apple-${OTID}`, expirationDate: new Date(NOW + 30 * DAY),
      },
    ]);
    const res = await action.execute(await verifyInput());
    assert.equal(res.subscription_status, "CANCELLED");
    assert.equal(db.plans[0].status, "CANCELLED");
    assert.equal(db.users[0].is_pro, false);
  });

  it("no baja una fila en período de gracia con una transacción ya vencida", async () => {
    const grace = new Date(NOW + 5 * DAY);
    const { db, action } = setupVerify([
      {
        id: 1, userId: 5, status: "ACTIVE", provider: "apple", originalTransactionId: OTID,
        transactionId: "3000000002", mpPreapprovalId: `apple-${OTID}`, expirationDate: grace,
      },
    ]);
    const res = await action.execute(await verifyInput({ expiresDate: NOW - DAY }));
    assert.equal(res.subscription_status, "ACTIVE");
    assert.equal(db.plans[0].expirationDate.getTime(), grace.getTime());
  });

  it("una compra de Apple vencida no le saca el PRO a quien tiene Mercado Pago activo", async () => {
    const { db, action } = setupVerify(
      [{ id: 2, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "2c938084mp" }],
      [{ id: 5, is_pro: true }],
    );
    const res = await action.execute(await verifyInput({ expiresDate: NOW - DAY }));
    assert.equal(res.subscription_status, "EXPIRED");
    assert.equal(res.user_is_pro, true);
    assert.equal(db.users[0].is_pro, true);
  });

  it("restore propaga el motivo del rechazo", async () => {
    const { db } = setupVerify();
    const verify = VerifyAppleSubscriptionAction(db.planRepo as any, db.userRepo as any, {
      verifyOptions: { rootPem: TEST_ROOT_PEM },
    });
    const restore = RestoreAppleSubscriptionAction(verify);
    await rejectsWith(
      restore.execute({ userId: "5", transactions: [await verifyInput({ productId: "otro" })] }),
      "product_mismatch",
    );
  });
});

describe("job de vencimiento de Apple", () => {
  const row = (id: number, userId: number, daysAgo: number, over: Record<string, unknown> = {}) => ({
    id, userId, status: "ACTIVE", provider: "apple", mpPreapprovalId: `apple-${id}`,
    originalTransactionId: String(id), expirationDate: new Date(NOW - daysAgo * DAY), ...over,
  });

  it("vence solo las filas de Apple ACTIVE vencidas hace más de 3 días y recalcula is_pro", async () => {
    const plans = [
      row(1, 5, 4),
      row(2, 6, 2),
      row(3, 7, 10),
      row(4, 8, -5),
      { id: 5, userId: 9, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "2c93mp", expirationDate: new Date(NOW - 10 * DAY) },
      row(6, 10, 10, { status: "CANCELLED" }),
    ];
    const users = [5, 6, 7, 8, 9, 10].map((id) => ({ id, is_pro: true }));
    const db = appleTestDb(plans, users);
    const job = ExpireAppleSubscriptionsAction(db.planRepo as any, db.userRepo as any, { now: () => NOW, log: silentLog });
    const result = await job.execute();
    assert.deepEqual(result, { expired: 2, usersRecalculated: 2, failed: 0 });
    assert.deepEqual(plans.map((p) => p.status), ["EXPIRED", "ACTIVE", "EXPIRED", "ACTIVE", "ACTIVE", "CANCELLED"]);
    assert.equal(db.users.find((u) => u.id === 5)!.is_pro, false);
    assert.equal(db.users.find((u) => u.id === 7)!.is_pro, false);
    assert.equal(db.users.find((u) => u.id === 6)!.is_pro, true);
    assert.equal(db.users.find((u) => u.id === 9)!.is_pro, true);
    // Segunda corrida: nada más que hacer.
    assert.deepEqual(await job.execute(), { expired: 0, usersRecalculated: 0, failed: 0 });
  });

  it("Apple vencida con Mercado Pago activo sigue PRO", async () => {
    const plans = [
      row(1, 5, 5),
      { id: 2, userId: 5, status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "2c93mp" },
    ];
    const db = appleTestDb(plans, [{ id: 5, is_pro: true }]);
    await ExpireAppleSubscriptionsAction(db.planRepo as any, db.userRepo as any, { now: () => NOW, log: silentLog }).execute();
    assert.equal(plans[0].status, "EXPIRED");
    assert.equal(db.users[0].is_pro, true);
  });

  it("si una fila falla sigue con las demás y no entra en bucle", async () => {
    const plans = [row(1, 5, 5), row(2, 6, 5)];
    const db = appleTestDb(plans, [{ id: 5, is_pro: true }, { id: 6, is_pro: true }]);
    const mark = db.planRepo.markAppleExpired;
    db.planRepo.markAppleExpired = async (id: string, cutoff: Date) => {
      if (id === "1") throw new Error("lock");
      return mark(id, cutoff);
    };
    const result = await ExpireAppleSubscriptionsAction(db.planRepo as any, db.userRepo as any, { now: () => NOW, log: silentLog }).execute();
    assert.deepEqual(result, { expired: 1, usersRecalculated: 1, failed: 1 });
    assert.equal(plans[1].status, "EXPIRED");
  });
});
