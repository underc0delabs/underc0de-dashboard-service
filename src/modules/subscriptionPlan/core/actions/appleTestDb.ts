/** Solo para tests: base en memoria con el shape de los repositorios de planes, usuarios y notificaciones. */
import type {
  AppleNotificationClaim,
  AppleNotificationOutcome,
  IAppleNotificationStore,
} from "../repository/IAppleNotificationStore.js";

const matches = (row: any, query: any) =>
  Object.entries(query).every(([k, v]) => String(row[k]) === String(v));

export const appleTestDb = (plans: any[], users: any[]) => {
  let nextId = 1000;
  const userEdits: any[] = [];
  const planEdits: any[] = [];
  const withPlans = (u: any) =>
    u ? { ...u, subscriptionPlans: plans.filter((p) => String(p.userId) === String(u.id)).map((p) => ({ ...p })) } : null;

  const planRepo = {
    getOne: async (q: any) => plans.find((p) => matches(p, q)) ?? null,
    edit: async (data: any, id: string) => {
      planEdits.push({ ...data, id });
      const p = plans.find((x) => String(x.id) === String(id));
      if (p) Object.assign(p, data);
      return [p ? 1 : 0];
    },
    save: async (data: any) => {
      const row = { id: nextId++, ...data };
      plans.push(row);
      return row;
    },
    listAppleActiveExpiredBefore: async (cutoff: Date, limit: number) =>
      plans
        .filter(
          (p) =>
            p.provider === "apple" &&
            p.status === "ACTIVE" &&
            p.expirationDate != null &&
            new Date(p.expirationDate).getTime() < cutoff.getTime(),
        )
        .slice(0, limit)
        .map((p) => ({ ...p })),
    markAppleExpired: async (id: string, cutoff: Date) => {
      const p = plans.find((x) => String(x.id) === String(id));
      if (
        !p ||
        p.provider !== "apple" ||
        p.status !== "ACTIVE" ||
        !(p.expirationDate && new Date(p.expirationDate).getTime() < cutoff.getTime())
      ) {
        return 0;
      }
      p.status = "EXPIRED";
      return 1;
    },
  };

  const userRepo = {
    getById: async (id: string) => withPlans(users.find((u) => String(u.id) === String(id))),
    edit: async (data: any, id: string) => {
      userEdits.push({ ...data, id: String(id) });
      const u = users.find((x) => String(x.id) === String(id));
      if (u) Object.assign(u, data);
      return [1];
    },
  };

  const notifications = new Map<string, AppleNotificationClaim & { outcome: string }>();
  const store: IAppleNotificationStore = {
    claim: async (c) => {
      if (notifications.has(c.notificationUUID)) return "duplicate";
      notifications.set(c.notificationUUID, { ...c, outcome: "processing" });
      return "claimed";
    },
    finish: async (uuid: string, outcome: AppleNotificationOutcome) => {
      const n = notifications.get(uuid);
      if (n) n.outcome = outcome;
    },
    release: async (uuid: string) => {
      if (notifications.get(uuid)?.outcome === "processing") notifications.delete(uuid);
    },
    latestAppliedSignedDate: async (otid: string) => {
      const dates = [...notifications.values()]
        .filter((n) => n.originalTransactionId === otid && n.outcome === "applied")
        .map((n) => n.signedDate);
      return dates.length ? Math.max(...dates) : null;
    },
  };

  return { planRepo, userRepo, store, plans, users, userEdits, planEdits, notifications };
};

export const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

/** Log que guarda las llamadas, para verificar qué se registra. */
export const recordingLog = () => {
  const entries: Array<{ level: string; msg: string; data: any }> = [];
  const rec = (level: string) => (msg: string, data?: any) => entries.push({ level, msg, data });
  return { log: { info: rec("info"), warn: rec("warn"), error: rec("error") }, entries };
};
