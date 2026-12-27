import { Op, Sequelize, type WhereOptions } from "sequelize";
import { IUserRepository } from "../../core/repository/IMongoUserRepository.js";
import UserModel from "../models/UserModel.js";
import configs from "../../../../configs.js";
import IUser from "../../core/entities/IUser.js";
import SubscriptionPlan from "../../../subscriptionPlan/infrastructure/models/SubscriptionPlanModel.js";
import Payment from "../../../payment/infrastructure/models/PaymentModel.js";
import InternalMember from "../../../internalMembers/infrastructure/models/InternalMemberModel.js";
import {
  normalizeUserLookupKey,
  sanitizeIlikeLiteralFragment,
} from "../../../../helpers/userLookupNormalize.js";
import { isInternalPreapprovalId } from "../../../subscriptionPlan/core/domain/subscriptionPlanHelpers.js";
import { resolveUserVip, buildPendingSubscriptionView } from "../../core/domain/userVipPolicy.js";
import { planRowGivesPro } from "../../../subscriptionPlan/core/domain/mpPlanKind.js";
import { notifyWalletPassMaybeChanged } from "../../../../services/wallet/walletPassChangeHook.js";
import { STAFF_USER_IDS_SQL, marcarStaff } from "../../../gestion/infrastructure/staffDeUsuarios.js";

const flattenInternalMember = (userJson: Record<string, unknown>) => {
  const im = userJson.internalMember as Record<string, unknown> | null | undefined;
  const { internalMember: _internalMemberDrop, ...rest } = userJson;
  return {
    ...rest,
    forumUserId: (im?.forumUserId as string | null | undefined) ?? null,
    forumEmail: (im?.forumEmail as string | null | undefined) ?? null,
    mercadopagoCustomerId:
      (im?.mercadopagoCustomerId as string | null | undefined) ?? null,
    mercadopagoExternalReference:
      (im?.mercadopagoExternalReference as string | null | undefined) ?? null,
  } as Record<string, unknown>;
};

const toPlanRow = (sub: any) =>
  sub && typeof sub.toJSON === "function" ? sub.toJSON() : sub;

/**
 * Solo cuentan planes que pueden dar PRO: una suscripción Empresa Amiga no es la "suscripción"
 * del usuario ni le da PRO (ni vigente ni cancelada en período).
 *
 * Con más de un plan ACTIVE (p. ej. reactivación desde el panel sin cerrar el anterior),
 * `.find` devolvía el primero por id y podía seguir mostrando "expirado" si ese registro
 * tenía fechas viejas. Tomamos el ACTIVE más reciente por createdAt.
 */
export const pickLatestActiveSubscription = (plans: any[] | undefined): any | null => {
  if (!plans?.length) return null;
  const actives = plans
    .map(toPlanRow)
    .filter((p: any) => p?.status === "ACTIVE" && planRowGivesPro(p));
  if (actives.length === 0) return null;
  return actives.reduce((best: any, p: any) => {
    const bt = best?.createdAt ? new Date(best.createdAt).getTime() : 0;
    const pt = p?.createdAt ? new Date(p.createdAt).getTime() : 0;
    if (pt > bt) return p;
    if (pt === bt && Number(p?.id) > Number(best?.id)) return p;
    return best;
  });
};

export const pickLatestCancelledSubscription = (plans: any[] | undefined): any | null => {
  if (!plans?.length) return null;
  const cancelled = plans
    .map(toPlanRow)
    .filter((p: any) => p?.status === "CANCELLED" && planRowGivesPro(p));
  if (cancelled.length === 0) return null;
  return cancelled.reduce((best: any, p: any) => {
    const bt = best?.createdAt ? new Date(best.createdAt).getTime() : 0;
    const pt = p?.createdAt ? new Date(p.createdAt).getTime() : 0;
    if (pt > bt) return p;
    if (pt === bt && Number(p?.id) > Number(best?.id)) return p;
    return best;
  });
};

/** Un solo nombre para mostrar: evita duplicar (name ya incluye apellido, o name === lastname). */
const fullNameWithoutDuplicate = (name?: string | null, lastname?: string | null): string => {
  const n = (name ?? "").trim();
  const l = (lastname ?? "").trim();
  if (!n) return l;
  if (!l) return n;
  if (n === l) return n;
  if (l && n.endsWith(l)) return n;
  return `${n} ${l}`.trim();
};

/**
 * Arma la vista de un usuario con su suscripción vigente y el flag `vip`.
 * Extraído de `get()` para reutilizarlo (listado paginado, estadísticas del panel).
 */
export const mapUserWithSubscriptionInfo = (user: any) => {
  const userJson = flattenInternalMember(user.toJSON() as Record<string, unknown>) as any;
  const activeSubscription = pickLatestActiveSubscription(
    userJson.subscriptionPlans
  );
  const cancelledSubscription = activeSubscription
    ? null
    : pickLatestCancelledSubscription(userJson.subscriptionPlans);
  const subscriptionPlan = activeSubscription ?? cancelledSubscription;

  let subscriptionStatus = null;
  let isUpToDate = null;
  let lastPayment = null;
  let nextPaymentDate = null;

  if (activeSubscription) {
    subscriptionStatus = activeSubscription.status;
    nextPaymentDate = activeSubscription.nextPaymentDate;
    lastPayment = activeSubscription.payments?.[0] || null;

    if (nextPaymentDate) {
      const nextPayment = new Date(nextPaymentDate);
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      if (nextPayment > today) {
        isUpToDate = true;
      } else if (lastPayment) {
        const lastPaymentDate = new Date(lastPayment.paidAt);
        lastPaymentDate.setHours(0, 0, 0, 0);
        isUpToDate = lastPaymentDate >= nextPayment;
      } else {
        isUpToDate = false;
      }
    } else {
      if (lastPayment) {
        const lastPaymentDate = new Date(lastPayment.paidAt);
        const today = new Date();
        const daysSinceLastPayment = Math.floor((today.getTime() - lastPaymentDate.getTime()) / (1000 * 60 * 60 * 24));
        isUpToDate = daysSinceLastPayment < 30;
      } else {
        isUpToDate = false;
      }
    }
  } else if (cancelledSubscription) {
    subscriptionStatus = 'CANCELLED';
    nextPaymentDate = cancelledSubscription.nextPaymentDate;
    lastPayment = cancelledSubscription.payments?.[0] || null;
    if (nextPaymentDate) {
      const end = new Date(nextPaymentDate);
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      isUpToDate = end >= startOfToday;
    } else if (lastPayment) {
      const lastPaymentDate = new Date(lastPayment.paidAt);
      const today = new Date();
      const daysSinceLastPayment = Math.floor(
        (today.getTime() - lastPaymentDate.getTime()) / (1000 * 60 * 60 * 24)
      );
      isUpToDate = daysSinceLastPayment < 30;
    } else {
      isUpToDate = false;
    }
  }

  // No forzar "expirado" solo por isUpToDate: si el plan en DB es ACTIVE, el usuario
  // puede estar al día aun con fechas desfasadas; isUpToDate queda en el payload para
  // filtros o UI secundaria.
  const displayStatus = activeSubscription
    ? subscriptionStatus
    : cancelledSubscription
      ? 'CANCELLED'
      : subscriptionStatus;

  if (
    activeSubscription &&
    isInternalPreapprovalId(activeSubscription.mpPreapprovalId)
  ) {
    isUpToDate = true;
  }

  const vip = resolveUserVip({
    is_pro: userJson.is_pro,
    activeSubscription,
    cancelledSubscription,
    isUpToDate,
    subscriptionPlans: userJson.subscriptionPlans,
  });

  return {
    ...userJson,
    fullName: fullNameWithoutDuplicate(userJson.name, userJson.lastname),
    vip,
    subscription: buildPendingSubscriptionView(
      userJson.subscriptionPlans,
      activeSubscription,
      cancelledSubscription,
      vip
    ) ?? (subscriptionPlan ? {
      id: subscriptionPlan.id,
      status: displayStatus,
      rawStatus: subscriptionStatus,
      provider: subscriptionPlan.provider ?? 'mercadopago',
      startedAt: subscriptionPlan.startedAt,
      nextPaymentDate: nextPaymentDate ?? subscriptionPlan.nextPaymentDate,
      isUpToDate: isUpToDate,
      lastPayment: lastPayment ? {
        id: lastPayment.id,
        amount: lastPayment.amount,
        currency: lastPayment.currency,
        paidAt: lastPayment.paidAt,
      } : null,
    } : null),
  };
};

/** Campos que admiten filtro exacto por query string (mismos que `get`). */
const USER_FILTER_FIELDS = [
  "id",
  "username",
  "name",
  "lastname",
  "phone",
  "email",
  "idNumber",
  "userType",
  "birthday",
  "country",
  "province",
  "status",
  "fcmToken",
  "mpPayerId",
  "mercadopago_email",
  "is_pro",
  "createdAt",
  "updatedAt",
];

/** Mismos includes que `get` (planes + último pago de cada plan). */
const subscriptionIncludes = (withInternalMember: boolean): any[] => [
  ...(withInternalMember
    ? [{ model: InternalMember, as: "internalMember", required: false }]
    : []),
  {
    model: SubscriptionPlan,
    as: "subscriptionPlans",
    required: false,
    include: [
      {
        model: Payment,
        as: "payments",
        required: false,
        separate: true,
        order: [["paidAt", "DESC"]],
        limit: 1,
      },
    ],
  },
];

/**
 * Usuarios que pueden ser PRO o tener suscripción (is_pro o alguna fila en SubscriptionPlans),
 * ya mapeados con `mapUserWithSubscriptionInfo`. El resto de los usuarios nunca es VIP
 * (ver resolveUserVip), así que alcanza para contar PRO sin traer toda la tabla.
 */
const listSubscriptionCandidates = async (where: any = {}): Promise<any[]> => {
  const rows = await UserModel.findAll({
    where: {
      [Op.and]: [
        where,
        {
          [Op.or]: [
            { is_pro: true },
            {
              id: {
                [Op.in]: Sequelize.literal(
                  '(SELECT "userId" FROM "SubscriptionPlans" WHERE "userId" IS NOT NULL)'
                ),
              },
            },
          ],
        },
      ],
    },
    attributes: [
      "id",
      "username",
      "name",
      "lastname",
      "email",
      "is_pro",
      "status",
      "country",
      "createdAt",
    ],
    include: subscriptionIncludes(false),
  });
  return rows.map(mapUserWithSubscriptionInfo);
};

export const MongoUserRepository = (): IUserRepository => ({
  async save(user) {
    const payload = { ...(user as object) };
    delete (payload as any).id;
    const newUser = await UserModel.create(payload as any);
    const userJson = newUser.toJSON() as any;
    delete userJson.password;
    return userJson as IUser;
  },
  async edit(user, id) {
    const payload = user && typeof user === "object" ? { ...user } : {};
    const sanitized: Record<string, unknown> = {};
    Object.keys(payload).forEach((key) => {
      const val = (payload as any)[key];
      if (val !== undefined && val !== null) {
        sanitized[key] = val;
      }
    });
    if (Object.keys(sanitized).length === 0) return [0];
    const result = await UserModel.update(sanitized as any, { where: { id } });
    // Nombre, usuario o is_pro pueden cambiar la credencial en Wallet.
    notifyWalletPassMaybeChanged(id);
    return result;
  },
  async remove(id) {
    return await UserModel.destroy({ where: { id } });
  },
  async get(query) {
    const {
      page_count = configs.api.default_page_count,
      page_number = 0,
      ...rest
    } = query;

    const validFields = [
      'id',
      'username',
      'name',
      'lastname',
      'phone',
      'email',
      'idNumber',
      'userType',
      'birthday',
      'country',
      'province',
      'status',
      'fcmToken',
      'mpPayerId',
      'mercadopago_email',
      'is_pro',
      'createdAt',
      'updatedAt',
    ];
    const whereClause: any = {};

    Object.keys(rest).forEach((key) => {
      if (
        validFields.includes(key) &&
        rest[key] !== undefined &&
        rest[key] !== null &&
        rest[key] !== ''
      ) {
        whereClause[key] = rest[key];
      }
    });

    const users = await UserModel.findAll({
      where: whereClause,
      attributes: { exclude: ['password'] },
      include: [
        {
          model: InternalMember,
          as: "internalMember",
          required: false,
        },
        {
          model: SubscriptionPlan,
          as: 'subscriptionPlans',
          required: false,
          include: [
            {
              model: Payment,
              as: 'payments',
              required: false,
              separate: true,
              order: [['paidAt', 'DESC']],
              limit: 1,
            }
          ]
        }
      ]
    });

    const usersWithSubscriptionInfo = users.map(mapUserWithSubscriptionInfo);

    return {
      users: usersWithSubscriptionInfo,
    };
  },
  listSubscriptionCandidates,
  /**
   * Listado paginado con búsqueda y filtros (solo se usa si llegan page/per_page/q/filter/sort).
   * Respuesta: { users, pagination: { total, page, per_page, pages, counts } }.
   */
  async getPage(query: any = {}) {
    const page = Math.max(1, parseInt(String(query.page ?? "1"), 10) || 1);
    const perPage = Math.min(
      200,
      Math.max(1, parseInt(String(query.per_page ?? "25"), 10) || 25)
    );
    const search = String(query.q ?? "").trim();
    const filter = String(query.filter ?? "all").trim().toLowerCase();
    const sortable: Record<string, string> = {
      id: "id",
      username: "username",
      name: "name",
      email: "email",
      createdAt: "createdAt",
      created_at: "createdAt",
      birthday: "birthday",
    };
    const sortKey = sortable[String(query.sort ?? "createdAt")] ?? "createdAt";
    const sortDir =
      String(query.order ?? query.dir ?? "desc").toLowerCase() === "asc"
        ? "ASC"
        : "DESC";

    const conditions: any[] = [];
    for (const key of USER_FILTER_FIELDS) {
      const val = query[key];
      if (val !== undefined && val !== null && val !== "") {
        conditions.push({ [key]: val });
      }
    }
    if (search) {
      const like = `%${sanitizeIlikeLiteralFragment(search)}%`;
      const or: any[] = [
        { username: { [Op.iLike]: like } },
        { name: { [Op.iLike]: like } },
        { lastname: { [Op.iLike]: like } },
        { email: { [Op.iLike]: like } },
        { mercadopago_email: { [Op.iLike]: like } },
        { phone: { [Op.iLike]: like } },
        { idNumber: { [Op.iLike]: like } },
      ];
      if (/^\d+$/.test(search) && search.length < 10) {
        or.push({ id: Number(search) });
      }
      conditions.push({ [Op.or]: or });
    }
    if (filter === "active") conditions.push({ status: true });
    if (filter === "inactive") conditions.push({ status: false });
    const baseWhere: any = conditions.length ? { [Op.and]: conditions } : {};

    // Clasificación PRO con la misma lógica que el listado completo (resolveUserVip).
    const candidates = await listSubscriptionCandidates(baseWhere);
    const proIds: number[] = [];
    const cancelledIds: number[] = [];
    const pendingIds: number[] = [];
    for (const u of candidates as any[]) {
      if (u.vip) proIds.push(Number(u.id));
      else if (String(u.subscription?.status ?? "").toUpperCase() === "CANCELLED")
        cancelledIds.push(Number(u.id));
      else if (String(u.subscription?.status ?? "").toUpperCase() === "PENDING")
        pendingIds.push(Number(u.id));
    }
    const idsOrNone = (ids: number[]) => ({ id: { [Op.in]: ids.length ? ids : [-1] } });
    let where: any = baseWhere;
    if (filter === "pro") where = { [Op.and]: [baseWhere, idsOrNone(proIds)] };
    if (filter === "free" && proIds.length)
      where = { [Op.and]: [baseWhere, { id: { [Op.notIn]: proIds } }] };
    if (filter === "cancelled") where = { [Op.and]: [baseWhere, idsOrNone(cancelledIds)] };
    if (filter === "pending") where = { [Op.and]: [baseWhere, idsOrNone(pendingIds)] };
    // Cuentas vinculadas a una persona del staff de la gestión (GestionStaff."usuarioId").
    const staffWhere = { [Op.and]: [baseWhere, { id: { [Op.in]: Sequelize.literal(`(${STAFF_USER_IDS_SQL})`) } }] };
    if (filter === "staff") where = staffWhere;

    const [total, totalBase, totalStaff] = await Promise.all([
      UserModel.count({ where }),
      UserModel.count({ where: baseWhere }),
      UserModel.count({ where: staffWhere }),
    ]);
    const rows = await UserModel.findAll({
      where,
      attributes: { exclude: ["password"] },
      include: subscriptionIncludes(true),
      order: [
        [sortKey, sortDir],
        ["id", sortDir],
      ],
      limit: perPage,
      offset: (page - 1) * perPage,
    });

    return {
      users: await marcarStaff(rows.map(mapUserWithSubscriptionInfo)),
      pagination: {
        total,
        page,
        per_page: perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
        records: rows.length,
        counts: {
          all: totalBase,
          pro: proIds.length,
          free: totalBase - proIds.length,
          cancelled: cancelledIds.length,
          pending: pendingIds.length,
          staff: totalStaff,
        },
      },
    };
  },
  async getOneByEmailIgnoreCase(email: string, includePassword = false) {
    if (!email?.trim()) return null;
    const user = await UserModel.findOne({
      where: Sequelize.where(
        Sequelize.fn("LOWER", Sequelize.col("email")),
        Op.eq,
        email.trim().toLowerCase()
      ),
      ...(includePassword ? {} : { attributes: { exclude: ["password"] } }),
    });
    return user ? (user.toJSON() as any) : null;
  },
  async getOneByMercadopagoEmailIgnoreCase(email: string) {
    if (!email?.trim()) return null;
    const user = await UserModel.findOne({
      where: Sequelize.where(
        Sequelize.fn("LOWER", Sequelize.col("mercadopago_email")),
        Op.eq,
        email.trim().toLowerCase()
      ),
      attributes: { exclude: ["password"] },
    });
    return user ? (user.toJSON() as any) : null;
  },
  async getOneByUsernameIgnoreCase(username: string, includePassword = false) {
    if (!username?.trim()) return null;
    const user = await UserModel.findOne({
      where: Sequelize.where(
        Sequelize.fn("LOWER", Sequelize.col("username")),
        Op.eq,
        username.trim().toLowerCase()
      ),
      ...(includePassword ? {} : { attributes: { exclude: ["password"] } }),
    });
    return user ? (user.toJSON() as any) : null;
  },
  async getOneByUsernameAccentFoldIgnoreCase(username: string, includePassword = false) {
    const needle = normalizeUserLookupKey(username ?? "");
    if (!needle) return null;
    const words = needle.split(" ").filter((w) => w.length > 0);
    const w0 = sanitizeIlikeLiteralFragment(words[0] ?? "");
    if (!w0) return null;

    const attr = includePassword ? {} : { attributes: { exclude: ["password"] } };
    const needleCompact = needle.replace(/\s+/g, "");

    const pickHit = (rows: any[]): any | null => {
      return (
        rows.find((row) => {
          const u = normalizeUserLookupKey(String((row as any).username ?? ""));
          if (u === needle) return true;
          if (
            needleCompact.length >= 3 &&
            u.replace(/\s+/g, "") === needleCompact
          ) {
            return true;
          }
          return false;
        }) ?? null
      );
    };

    /** Prefijo largo, luego 2 letras (ej. "noemi" vs "Noemí…") y contiene (último recurso). */
    const wheres: WhereOptions[] = [{ username: { [Op.iLike]: `${w0}%` } }];
    if (w0.length >= 2) {
      const two = w0.slice(0, 2);
      wheres.push({ username: { [Op.iLike]: `${two}%` } });
      wheres.push({ username: { [Op.iLike]: `%${two}%` } });
    }

    const seen = new Set<string | number>();
    const merged: any[] = [];
    for (const where of wheres) {
      const rows = await UserModel.findAll({
        where,
        limit: 180,
        ...attr,
      });
      for (const row of rows) {
        const id = (row as any).id as string | number;
        if (!seen.has(id)) {
          seen.add(id);
          merged.push(row);
        }
      }
      const hit = pickHit(merged);
      if (hit) return hit.toJSON() as any;
    }

    return null;
  },
  async getById(id) {
    const user = await UserModel.findByPk(id, {
      attributes: { exclude: ['password'] },
      include: [
        {
          model: InternalMember,
          as: "internalMember",
          required: false,
        },
        {
          model: SubscriptionPlan,
          as: 'subscriptionPlans',
          required: false,
          include: [
            {
              model: Payment,
              as: 'payments',
              required: false,
              separate: true,
              order: [['paidAt', 'DESC']],
              limit: 1,
            }
          ]
        }
      ]
    });

    if (!user) return null;

    const userJson = flattenInternalMember(user.toJSON() as Record<string, unknown>) as any;
    const activeSubscription = pickLatestActiveSubscription(
      userJson.subscriptionPlans
    );
    const cancelledSubscription = activeSubscription
      ? null
      : pickLatestCancelledSubscription(userJson.subscriptionPlans);
    const subscriptionPlan = activeSubscription ?? cancelledSubscription;

    let subscriptionStatus = null;
    let isUpToDate = null;
    let lastPayment = null;
    let nextPaymentDate = null;

    if (activeSubscription) {
      subscriptionStatus = activeSubscription.status;
      nextPaymentDate = activeSubscription.nextPaymentDate;
      lastPayment = activeSubscription.payments?.[0] || null;

      if (nextPaymentDate) {
        const nextPayment = new Date(nextPaymentDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        if (nextPayment > today) {
          isUpToDate = true;
        } else if (lastPayment) {
          const lastPaymentDate = new Date(lastPayment.paidAt);
          lastPaymentDate.setHours(0, 0, 0, 0);
          isUpToDate = lastPaymentDate >= nextPayment;
        } else {
          isUpToDate = false;
        }
        } else {
          if (lastPayment) {
            const lastPaymentDate = new Date(lastPayment.paidAt);
            const today = new Date();
            const daysSinceLastPayment = Math.floor(
              (today.getTime() - lastPaymentDate.getTime()) /
                (1000 * 60 * 60 * 24)
            );
            isUpToDate = daysSinceLastPayment < 30;
          } else {
            isUpToDate = false;
          }
        }
    } else if (cancelledSubscription) {
      subscriptionStatus = "CANCELLED";
      nextPaymentDate = cancelledSubscription.nextPaymentDate;
      lastPayment = cancelledSubscription.payments?.[0] || null;
      if (nextPaymentDate) {
        const end = new Date(nextPaymentDate);
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        isUpToDate = end >= startOfToday;
      } else if (lastPayment) {
        const lastPaymentDate = new Date(lastPayment.paidAt);
        const today = new Date();
        const daysSinceLastPayment = Math.floor(
          (today.getTime() - lastPaymentDate.getTime()) / (1000 * 60 * 60 * 24)
        );
        isUpToDate = daysSinceLastPayment < 30;
      } else {
        isUpToDate = false;
      }
    }

    const displayStatus = activeSubscription
      ? subscriptionStatus
      : cancelledSubscription
        ? "CANCELLED"
        : subscriptionStatus;

    if (
      activeSubscription &&
      isInternalPreapprovalId(activeSubscription.mpPreapprovalId)
    ) {
      isUpToDate = true;
    }

    const resolvedVip = resolveUserVip({
      is_pro: userJson.is_pro,
      activeSubscription,
      cancelledSubscription,
      isUpToDate,
      subscriptionPlans: userJson.subscriptionPlans,
    });

    return {
      ...userJson,
      fullName: fullNameWithoutDuplicate(userJson.name, userJson.lastname),
      vip: resolvedVip,
      subscription: buildPendingSubscriptionView(
        userJson.subscriptionPlans,
        activeSubscription,
        cancelledSubscription,
        resolvedVip
      ) ?? (subscriptionPlan
        ? {
            id: subscriptionPlan.id,
            status: displayStatus,
            rawStatus: subscriptionStatus,
            provider: subscriptionPlan.provider ?? 'mercadopago',
            startedAt: subscriptionPlan.startedAt,
            nextPaymentDate: nextPaymentDate ?? subscriptionPlan.nextPaymentDate,
            isUpToDate: isUpToDate,
            lastPayment: lastPayment
              ? {
                  id: lastPayment.id,
                  amount: lastPayment.amount,
                  currency: lastPayment.currency,
                  paidAt: lastPayment.paidAt,
                }
              : null,
          }
        : null),
    };
  },
  async getOne(query, includePassword = false) {
    const sanitizedWhere: any = {};
    if (query && typeof query === 'object') {
      Object.keys(query).forEach((key) => {
        const val = query[key];
        if (val !== undefined && val !== null) {
          sanitizedWhere[key] = val;
        }
      });
    }
    if (Object.keys(sanitizedWhere).length === 0) {
      return null;
    }
    const options: any = {
      where: sanitizedWhere,
      include: [
        {
          model: SubscriptionPlan,
          as: 'subscriptionPlans',
          required: false,
          include: [
            {
              model: Payment,
              as: 'payments',
              required: false,
              separate: true,
              order: [['paidAt', 'DESC']],
              limit: 1,
            }
          ]
        }
      ]
    };
    if (!includePassword) {
      options.attributes = { exclude: ['password'] };
    }
    const user = await UserModel.findOne(options);
    if (!user) return null;

    const userJson = user.toJSON() as any;
    const activeSubscription = userJson.subscriptionPlans?.find((sub: any) => sub.status === 'ACTIVE');
    
    let subscriptionStatus = null;
    let isUpToDate = null;
    let lastPayment = null;
    let nextPaymentDate = null;

    if (activeSubscription) {
      subscriptionStatus = activeSubscription.status;
      nextPaymentDate = activeSubscription.nextPaymentDate;
      lastPayment = activeSubscription.payments?.[0] || null;
      
      if (nextPaymentDate) {
        const nextPayment = new Date(nextPaymentDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        
        if (lastPayment) {
          const lastPaymentDate = new Date(lastPayment.paidAt);
          lastPaymentDate.setHours(0, 0, 0, 0);
          isUpToDate = lastPaymentDate >= nextPayment;
        } else {
          isUpToDate = nextPayment >= today;
        }
      } else {
        if (lastPayment) {
          const lastPaymentDate = new Date(lastPayment.paidAt);
          const today = new Date();
          const daysSinceLastPayment = Math.floor((today.getTime() - lastPaymentDate.getTime()) / (1000 * 60 * 60 * 24));
          isUpToDate = daysSinceLastPayment < 30;
        } else {
          isUpToDate = false;
        }
      }
    }

    return {
      ...userJson,
      subscription: activeSubscription ? {
        id: activeSubscription.id,
        status: subscriptionStatus,
        startedAt: activeSubscription.startedAt,
        nextPaymentDate: nextPaymentDate,
        isUpToDate: isUpToDate,
        lastPayment: lastPayment ? {
          id: lastPayment.id,
          amount: lastPayment.amount,
          currency: lastPayment.currency,
          paidAt: lastPayment.paidAt,
        } : null,
      } : null,
    };
  },

  async listUsersWithBirthdays() {
    const fullNameWithoutDuplicate = (
      name?: string | null,
      lastname?: string | null,
    ): string => {
      const n = (name ?? "").trim();
      const l = (lastname ?? "").trim();
      if (!n) return l;
      if (!l) return n;
      if (n === l) return n;
      if (l && n.endsWith(l)) return n;
      return `${n} ${l}`.trim();
    };

    const users = await UserModel.findAll({
      where: {
        status: true,
        birthday: { [Op.ne]: null },
      },
      attributes: [
        "id",
        "username",
        "name",
        "lastname",
        "phone",
        "birthday",
        "country",
      ],
      order: [["name", "ASC"]],
    });

    return users
      .map((user) => {
        const row = user.toJSON() as {
          id: number;
          username: string;
          name: string;
          lastname: string | null;
          phone: string | null;
          birthday: string | Date | null;
          country: string | null;
        };

        if (!row.birthday) {
          return null;
        }

        const birthday =
          row.birthday instanceof Date
            ? row.birthday.toISOString().slice(0, 10)
            : String(row.birthday).slice(0, 10);

        return {
          id: row.id,
          username: row.username,
          name: row.name,
          lastname: row.lastname,
          displayName: fullNameWithoutDuplicate(row.name, row.lastname),
          phone: row.phone?.trim() ? row.phone.trim() : null,
          birthday,
          country: row.country?.trim() ? row.country.trim() : null,
        };
      })
      .filter(Boolean) as Array<{
      id: number;
      username: string;
      name: string;
      lastname: string | null;
      displayName: string;
      phone: string | null;
      birthday: string;
      country: string | null;
    }>;
  },
});
