import { emitDomainEvent } from "../../../../helpers/domainEvents.js";
import { normalizeUploadPath } from "../../../../helpers/file-url.js";
import { UserNotActiveException } from "../../../users/core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../../users/core/exceptions/UserNotExistException.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import {
  RaffleConflictException,
  RaffleForbiddenException,
  RaffleNotFoundException,
  RaffleValidationException,
} from "../exceptions/RaffleExceptions.js";
import { RAFFLE_STATUS } from "../../infrastructure/models/RaffleModel.js";
import { RAFFLE_EVENT_TYPE } from "../../infrastructure/models/RaffleEventModel.js";
import type { IRaffleRepository, RaffleRow } from "../../infrastructure/repository/RaffleRepository.js";
import {
  isDeadlinePassed,
  parseAdminDateTime,
  serializeRaffleDateTime,
  deadlineToInstant,
} from "../raffleDateTime.js";
import { formatWinnerDisplayName, toRaffleWinner, type RaffleWinnerView } from "../raffleWinnerDisplayName.js";
import {
  createParticipantEntriesResolver,
  isProUser,
  resolveViewerEntries,
  type ParticipantEntriesResolver,
} from "../participantEntries.js";
import { totalEntries } from "../raffleEntries.js";

const dateFieldLabels: Record<string, string> = {
  participationDeadline: "Fecha de cierre de participación",
  claimDeadline: "Fecha límite para reclamar el premio",
};

const parseDate = (value: unknown, field: string): Date => {
  try {
    return parseAdminDateTime(value, dateFieldLabels[field] ?? field);
  } catch (error) {
    throw new RaffleValidationException(
      error instanceof Error
        ? error.message
        : `${dateFieldLabels[field] ?? field} inválida`,
    );
  }
};

/** FormData sends booleans as strings; Boolean("false") is true. */
const parseBoolean = (value: unknown, defaultValue = false): boolean => {
  if (value === true || value === 1) {
    return true;
  }
  if (value === false || value === 0) {
    return false;
  }
  if (value == null) {
    return defaultValue;
  }

  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (
    normalized === "false" ||
    normalized === "0" ||
    normalized === "no" ||
    normalized === ""
  ) {
    return false;
  }

  return defaultValue;
};

const parseOptionalString = (value: unknown): string | null => {
  if (value == null) {
    return null;
  }
  const normalized = String(value).trim();
  return normalized.length > 0 ? normalized : null;
};

const parseRaffleLocationInput = (input: Record<string, unknown>) => {
  const allowedCountry = parseOptionalString(input.allowedCountry);
  const allowedProvince = parseOptionalString(input.allowedProvince);
  if (allowedProvince && !allowedCountry) {
    throw new RaffleValidationException(
      "Seleccioná un país antes de definir la provincia del sorteo",
    );
  }
  return { allowedCountry, allowedProvince };
};

const assertUserLocationEligibleForRaffle = (
  raffle: RaffleRow,
  user: { country?: string | null; province?: string | null },
) => {
  const requiredCountry = raffle.allowedCountry?.trim();
  if (!requiredCountry) {
    return;
  }

  const userCountry = user.country?.trim() ?? "";
  const userProvince = user.province?.trim() ?? "";

  if (!userCountry || !userProvince) {
    throw new RaffleForbiddenException(
      "Completá tu país y provincia en el perfil para participar en este sorteo",
    );
  }

  if (userCountry !== requiredCountry) {
    throw new RaffleForbiddenException(
      "Este sorteo no está disponible para tu país",
    );
  }

  const requiredProvince = raffle.allowedProvince?.trim();
  if (requiredProvince && userProvince !== requiredProvince) {
    throw new RaffleForbiddenException(
      "Este sorteo no está disponible para tu provincia",
    );
  }
};

const assertActiveUser = async (
  repo: IRaffleRepository,
  userId: number,
) => {
  const user = await repo.findUserById(userId);
  if (!user) {
    throw new UserNotExistException();
  }
  if (!user.status) {
    throw new UserNotActiveException();
  }
  return user;
};

const winnerDisplayName = async (
  repo: IRaffleRepository,
  userId: number,
): Promise<string> => {
  const user = await repo.findUserById(userId);
  if (!user) {
    return "Participante";
  }
  return formatWinnerDisplayName(user);
};

const drawWinnerIfClosed = async (
  repo: IRaffleRepository,
  raffleId: string,
  adminId: number | null,
  resolveEntries: ParticipantEntriesResolver,
): Promise<RaffleRow | null> => {
  const raffle = await repo.findById(raffleId);
  if (!raffle || raffle.status !== RAFFLE_STATUS.CLOSED) {
    return null;
  }

  const userIds = await repo.listParticipantUserIds(raffleId);
  if (userIds.length === 0) {
    return null;
  }

  // Cada participante pesa según sus entradas (base + perfil completo + PRO + referidos).
  const pool = await resolveEntries(raffleId, userIds);
  const winnerUserId = repo.pickWeightedParticipant(pool);

  // Calcular las entradas lleva varias consultas: si otro pedido (cron, otra
  // pantalla) sorteó mientras tanto, gana el primero y no se duplica el sorteo.
  const claimed = await repo.markDrawnIfClosed(raffleId, winnerUserId);
  if (!claimed) {
    return repo.findById(raffleId);
  }

  const drawNumber = await repo.getNextDrawNumber(raffleId);
  const draw = await repo.createDraw({
    raffleId,
    drawNumber,
    winnerUserId,
    participantCount: pool.length,
    drawnByAdminId: adminId,
  });

  const winnerName = await winnerDisplayName(repo, winnerUserId);
  const updated = await repo.update(raffleId, {
    status: RAFFLE_STATUS.DRAWN,
    winnerUserId,
    currentDrawId: String(draw.id),
  });

  await repo.addEvent({
    raffleId,
    type: RAFFLE_EVENT_TYPE.DRAWN,
    payload: {
      drawNumber,
      participantCount: pool.length,
      totalEntries: totalEntries(pool),
      winnerDisplayName: winnerName,
      automatic: adminId == null,
    },
    actorType: adminId != null ? "admin" : "system",
    actorId: adminId != null ? String(adminId) : null,
  });

  emitDomainEvent({
    type: "raffle.drawn",
    raffleId,
    winnerUserId,
    drawNumber,
    redraw: false,
  });

  return updated ?? null;
};

export const syncRaffleDeadlines = async (
  repo: IRaffleRepository,
  raffle: RaffleRow,
  resolveEntries: ParticipantEntriesResolver,
): Promise<RaffleRow> => {
  const nowMs = Date.now();
  let updated = raffle;

  if (
    updated.status === RAFFLE_STATUS.CLOSED &&
    !isDeadlinePassed(updated.participationDeadline, nowMs)
  ) {
    const lastClose = await repo.getLatestEvent(
      updated.id,
      RAFFLE_EVENT_TYPE.PARTICIPATION_CLOSED,
    );
    if (lastClose?.actorType === "system") {
      const row = await repo.update(updated.id, {
        status: RAFFLE_STATUS.PUBLISHED,
      });
      if (row) {
        updated = row;
      }
    }
  }

  if (
    updated.status === RAFFLE_STATUS.PUBLISHED &&
    isDeadlinePassed(updated.participationDeadline, nowMs)
  ) {
    const row = await repo.update(raffle.id, { status: RAFFLE_STATUS.CLOSED });
    if (row) {
      updated = row;
      await repo.addEvent({
        raffleId: raffle.id,
        type: RAFFLE_EVENT_TYPE.PARTICIPATION_CLOSED,
        payload: { participantCount: await repo.countParticipants(raffle.id) },
        actorType: "system",
      });
    }
  }

  if (
    updated.status === RAFFLE_STATUS.DRAWN &&
    isDeadlinePassed(updated.claimDeadline, nowMs)
  ) {
    const row = await repo.update(updated.id, { status: RAFFLE_STATUS.EXPIRED });
    if (row) {
      updated = row;
      await repo.addEvent({
        raffleId: updated.id,
        type: RAFFLE_EVENT_TYPE.CLAIM_EXPIRED,
        payload: {},
        actorType: "system",
      });
    }
  }

  if (updated.status === RAFFLE_STATUS.CLOSED) {
    const drawn = await drawWinnerIfClosed(repo, updated.id, null, resolveEntries);
    if (drawn) {
      updated = drawn;
    }
  }

  return updated;
};

export const syncAllRaffleDeadlines = async (
  repo: IRaffleRepository,
  resolveEntries: ParticipantEntriesResolver,
): Promise<{
  processed: number;
  updated: number;
  details: Array<{
    id: string;
    title: string;
    status: string;
    participationDeadline: string;
    deadlineMs: number | null;
    nowMs: number;
    participationPassed: boolean;
    action: string;
  }>;
}> => {
  const rows = await repo.listForDeadlineSync();
  const nowMs = Date.now();
  let updated = 0;
  const details: Array<{
    id: string;
    title: string;
    status: string;
    participationDeadline: string;
    deadlineMs: number | null;
    nowMs: number;
    participationPassed: boolean;
    action: string;
  }> = [];

  for (const raffle of rows) {
    const beforeStatus = raffle.status;
    const beforeWinner = raffle.winnerUserId;
    const participationPassed = isDeadlinePassed(
      raffle.participationDeadline,
      nowMs,
    );
    const synced = await syncRaffleDeadlines(repo, raffle, resolveEntries);

    let action = "none";
    if (synced.status !== beforeStatus && synced.winnerUserId !== beforeWinner) {
      action = `${beforeStatus}->${synced.status}+draw`;
    } else if (synced.status !== beforeStatus) {
      action = `${beforeStatus}->${synced.status}`;
    } else if (synced.winnerUserId !== beforeWinner) {
      action = "draw";
    }

    if (
      synced.status !== beforeStatus ||
      synced.winnerUserId !== beforeWinner
    ) {
      updated += 1;
    }

    details.push({
      id: raffle.id,
      title: raffle.title,
      status: beforeStatus,
      participationDeadline: String(raffle.participationDeadline),
      deadlineMs: deadlineToInstant(raffle.participationDeadline),
      nowMs,
      participationPassed,
      action,
    });
  }

  return { processed: rows.length, updated, details };
};

const mapPublicRaffle = async (
  repo: IRaffleRepository,
  raffle: RaffleRow,
  viewerUserId?: number,
) => {
  const participantCount = await repo.countParticipants(raffle.id);
  const hasEntered =
    viewerUserId != null
      ? await repo.hasParticipated(raffle.id, viewerUserId)
      : false;

  let winnerDisplay: string | null = null;
  let winner: RaffleWinnerView | null = null;
  if (raffle.winnerUserId != null) {
    const winnerUser = await repo.findUserById(raffle.winnerUserId);
    winnerDisplay = winnerUser ? formatWinnerDisplayName(winnerUser) : "Participante";
    winner = toRaffleWinner(winnerUser);
  }

  const participationOpen =
    raffle.status === RAFFLE_STATUS.PUBLISHED &&
    !isDeadlinePassed(raffle.participationDeadline);

  return {
    id: raffle.id,
    title: raffle.title,
    description: raffle.description,
    imageUrl: normalizeUploadPath(raffle.imageUrl),
    participationDeadline: serializeRaffleDateTime(raffle.participationDeadline),
    claimDeadline: serializeRaffleDateTime(raffle.claimDeadline),
    proOnly: raffle.proOnly,
    allowedCountry: raffle.allowedCountry ?? null,
    allowedProvince: raffle.allowedProvince ?? null,
    status: raffle.status,
    publishedAt: serializeRaffleDateTime(raffle.publishedAt),
    participationOpen,
    participantCount,
    hasEntered,
    winnerDisplayName: winnerDisplay,
    winner,
  };
};

const mapAdminRaffle = async (
  repo: IRaffleRepository,
  raffle: RaffleRow,
  viewerUserId?: number,
) => ({
  ...(await mapPublicRaffle(repo, raffle, viewerUserId)),
  visibleInApp: raffle.visibleInApp !== false,
});

const assertVisibleInApp = (raffle: RaffleRow) => {
  if (raffle.visibleInApp === false) {
    throw new RaffleNotFoundException();
  }
};

export interface IRaffleActions {
  listAdmin(): Promise<unknown[]>;
  getAdminById(id: string): Promise<unknown>;
  createAdmin(input: Record<string, unknown>, adminId: number, file?: Express.Multer.File): Promise<unknown>;
  updateAdmin(id: string, input: Record<string, unknown>, file?: Express.Multer.File): Promise<unknown>;
  publishAdmin(id: string, adminId: number): Promise<unknown>;
  closeAdmin(id: string, adminId: number): Promise<unknown>;
  drawAdmin(id: string, adminId: number): Promise<unknown>;
  redrawAdmin(id: string, adminId: number): Promise<unknown>;
  claimAdmin(id: string, adminId: number): Promise<unknown>;
  deleteAdmin(id: string, adminId: number): Promise<{ id: string }>;
  duplicateAdmin(id: string, adminId: number): Promise<unknown>;
  setVisibleInAppAdmin(
    id: string,
    visibleInApp: boolean,
    adminId: number,
  ): Promise<unknown>;
  listParticipantsAdmin(id: string): Promise<unknown[]>;
  listEventsAdmin(id: string): Promise<unknown[]>;
  listApp(userId: number): Promise<unknown[]>;
  getAppById(id: string, userId: number): Promise<unknown>;
  enterApp(id: string, userId: number): Promise<unknown>;
}

const isProMember = async (
  userRepository: IUserRepository,
  userId: number,
): Promise<boolean> => {
  const user = await userRepository.getById(String(userId));
  if (!user) {
    return false;
  }
  return isProUser(user);
};

type RaffleFileStorage = {
  saveFile: (file: Express.Multer.File, subfolder: string) => Promise<string>;
};

export const RaffleActionsProvider = (
  raffleRepository: IRaffleRepository,
  fileStorageService: RaffleFileStorage,
  userRepository: IUserRepository,
): IRaffleActions =>
  buildRaffleActions(
    raffleRepository,
    fileStorageService,
    userRepository,
    createParticipantEntriesResolver(raffleRepository, userRepository),
  );

const buildRaffleActions = (
  raffleRepository: IRaffleRepository,
  fileStorageService: RaffleFileStorage,
  userRepository: IUserRepository,
  resolveEntries: ParticipantEntriesResolver,
): IRaffleActions => ({
  async listAdmin() {
    const rows = await raffleRepository.listAll();
    const synced = await Promise.all(
      rows.map(r => syncRaffleDeadlines(raffleRepository, r, resolveEntries)),
    );
    return Promise.all(
      synced.map(r => mapAdminRaffle(raffleRepository, r)),
    );
  },

  async getAdminById(id: string) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    const synced = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);
    return mapAdminRaffle(raffleRepository, synced);
  },

  async createAdmin(input, adminId, file) {
    const participationDeadline = parseDate(
      input.participationDeadline,
      "participationDeadline",
    );
    const claimDeadline = parseDate(input.claimDeadline, "claimDeadline");
    if (claimDeadline < participationDeadline) {
      throw new RaffleValidationException(
        "La fecha de reclamo debe ser posterior a la de participación",
      );
    }

    let imageUrl: string | null = null;
    if (file) {
      imageUrl = await fileStorageService.saveFile(file, "raffles");
    }

    const location = parseRaffleLocationInput(input);

    const raffle = await raffleRepository.create({
      title: String(input.title ?? "").trim(),
      description: String(input.description ?? "").trim(),
      imageUrl,
      participationDeadline,
      claimDeadline,
      proOnly: parseBoolean(input.proOnly, false),
      allowedCountry: location.allowedCountry,
      allowedProvince: location.allowedProvince,
      createdByAdminId: adminId,
    });

    if (!raffle.title || !raffle.description) {
      throw new RaffleValidationException("Título y descripción son obligatorios");
    }

    await raffleRepository.addEvent({
      raffleId: raffle.id,
      type: RAFFLE_EVENT_TYPE.CREATED,
      payload: { title: raffle.title },
      actorType: "admin",
      actorId: String(adminId),
    });

    return mapAdminRaffle(raffleRepository, raffle);
  },

  async updateAdmin(id, input, file) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    if (
      raffle.status !== RAFFLE_STATUS.DRAFT &&
      raffle.status !== RAFFLE_STATUS.PUBLISHED
    ) {
      throw new RaffleConflictException("No se puede editar en este estado");
    }

    const participationDeadline = input.participationDeadline
      ? parseDate(input.participationDeadline, "participationDeadline")
      : new Date(raffle.participationDeadline);
    const claimDeadline = input.claimDeadline
      ? parseDate(input.claimDeadline, "claimDeadline")
      : new Date(raffle.claimDeadline);
    if (claimDeadline < participationDeadline) {
      throw new RaffleValidationException(
        "La fecha de reclamo debe ser posterior a la de participación",
      );
    }

    let imageUrl = raffle.imageUrl;
    if (file) {
      imageUrl = await fileStorageService.saveFile(file, "raffles");
    } else if (input.removeImage === true || input.removeImage === "true") {
      imageUrl = null;
    }

    const location =
      input.allowedCountry !== undefined || input.allowedProvince !== undefined
        ? parseRaffleLocationInput(input)
        : {
            allowedCountry: raffle.allowedCountry,
            allowedProvince: raffle.allowedProvince,
          };

    const updated = await raffleRepository.update(id, {
      title: input.title != null ? String(input.title).trim() : raffle.title,
      description:
        input.description != null
          ? String(input.description).trim()
          : raffle.description,
      imageUrl,
      participationDeadline,
      claimDeadline,
      proOnly:
        input.proOnly != null
          ? parseBoolean(input.proOnly, raffle.proOnly)
          : raffle.proOnly,
      allowedCountry: location.allowedCountry,
      allowedProvince: location.allowedProvince,
    });

    return mapAdminRaffle(raffleRepository, updated!);
  },

  async publishAdmin(id, adminId) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    if (raffle.status !== RAFFLE_STATUS.DRAFT) {
      throw new RaffleConflictException("Solo se pueden publicar borradores");
    }

    const updated = await raffleRepository.update(id, {
      status: RAFFLE_STATUS.PUBLISHED,
      publishedAt: new Date(),
    });

    await raffleRepository.addEvent({
      raffleId: id,
      type: RAFFLE_EVENT_TYPE.PUBLISHED,
      payload: {},
      actorType: "admin",
      actorId: String(adminId),
    });

    emitDomainEvent({ type: "raffle.published", raffleId: id });

    const synced = await syncRaffleDeadlines(raffleRepository, updated!, resolveEntries);
    return mapAdminRaffle(raffleRepository, synced);
  },

  async closeAdmin(id, adminId) {
    let raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }

    raffle = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);

    if (raffle.status === RAFFLE_STATUS.COMPLETED) {
      return mapAdminRaffle(raffleRepository, raffle);
    }

    const participationAlreadyClosed =
      raffle.status === RAFFLE_STATUS.CLOSED ||
      raffle.status === RAFFLE_STATUS.DRAWN ||
      raffle.status === RAFFLE_STATUS.EXPIRED;

    if (!participationAlreadyClosed) {
      const participantCount = await raffleRepository.countParticipants(id);
      const updated = await raffleRepository.update(id, {
        status: RAFFLE_STATUS.CLOSED,
      });

      await raffleRepository.addEvent({
        raffleId: id,
        type: RAFFLE_EVENT_TYPE.PARTICIPATION_CLOSED,
        payload: {
          participantCount,
          forced: true,
          previousStatus: raffle.status,
        },
        actorType: "admin",
        actorId: String(adminId),
      });

      raffle = updated ?? raffle;
    }

    if (raffle.status === RAFFLE_STATUS.CLOSED) {
      const drawn = await drawWinnerIfClosed(
        raffleRepository,
        id,
        adminId,
        resolveEntries,
      );
      raffle = drawn ?? raffle;
    }

    return mapAdminRaffle(raffleRepository, raffle);
  },

  async drawAdmin(id, adminId) {
    let raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    raffle = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);

    if (raffle.status === RAFFLE_STATUS.DRAWN) {
      return mapAdminRaffle(raffleRepository, raffle);
    }

    if (raffle.status !== RAFFLE_STATUS.CLOSED) {
      throw new RaffleConflictException("El sorteo debe estar cerrado para sortear");
    }

    const drawn = await drawWinnerIfClosed(
      raffleRepository,
      id,
      adminId,
      resolveEntries,
    );
    if (!drawn) {
      throw new RaffleConflictException("No hay participantes");
    }

    return mapAdminRaffle(raffleRepository, drawn);
  },

  async redrawAdmin(id, adminId) {
    let raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    raffle = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);

    if (
      raffle.status !== RAFFLE_STATUS.EXPIRED &&
      raffle.status !== RAFFLE_STATUS.DRAWN
    ) {
      throw new RaffleConflictException(
        "Solo se puede re-sortear cuando expiró el reclamo o se marca forfeit",
      );
    }

    await raffleRepository.supersedeDraws(id);
    const forfeited = await raffleRepository.listForfeitedWinnerIds(id);
    const all = await raffleRepository.listParticipantUserIds(id);
    const eligible = all.filter(uid => !forfeited.includes(uid));

    if (eligible.length === 0) {
      throw new RaffleConflictException("No hay participantes elegibles");
    }

    const pool = await resolveEntries(id, eligible);
    const winnerUserId = raffleRepository.pickWeightedParticipant(pool);
    const drawNumber = await raffleRepository.getNextDrawNumber(id);
    const draw = await raffleRepository.createDraw({
      raffleId: id,
      drawNumber,
      winnerUserId,
      participantCount: pool.length,
      drawnByAdminId: adminId,
    });

    const winnerName = await winnerDisplayName(raffleRepository, winnerUserId);
    const updated = await raffleRepository.update(id, {
      status: RAFFLE_STATUS.DRAWN,
      winnerUserId,
      currentDrawId: String(draw.id),
    });

    await raffleRepository.addEvent({
      raffleId: id,
      type: RAFFLE_EVENT_TYPE.REDRAWN,
      payload: {
        drawNumber,
        participantCount: pool.length,
        totalEntries: totalEntries(pool),
        winnerDisplayName: winnerName,
      },
      actorType: "admin",
      actorId: String(adminId),
    });

    emitDomainEvent({
      type: "raffle.drawn",
      raffleId: id,
      winnerUserId,
      drawNumber,
      redraw: true,
    });

    return mapAdminRaffle(raffleRepository, updated!);
  },

  async claimAdmin(id, adminId) {
    let raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    raffle = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);

    if (raffle.status === RAFFLE_STATUS.COMPLETED) {
      return mapAdminRaffle(raffleRepository, raffle);
    }

    if (
      raffle.status !== RAFFLE_STATUS.DRAWN &&
      raffle.status !== RAFFLE_STATUS.EXPIRED
    ) {
      throw new RaffleConflictException(
        "Solo se puede finalizar un sorteo con ganador sorteado o con reclamo vencido",
      );
    }

    const updated = await raffleRepository.update(id, {
      status: RAFFLE_STATUS.COMPLETED,
    });

    await raffleRepository.addEvent({
      raffleId: id,
      type: RAFFLE_EVENT_TYPE.PRIZE_CLAIMED,
      payload: {
        previousStatus: raffle.status,
        manualCompletion: raffle.status === RAFFLE_STATUS.EXPIRED,
      },
      actorType: "admin",
      actorId: String(adminId),
    });

    return mapAdminRaffle(raffleRepository, updated!);
  },

  async deleteAdmin(id, adminId) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }

    await raffleRepository.addEvent({
      raffleId: id,
      type: RAFFLE_EVENT_TYPE.DELETED,
      payload: { title: raffle.title, status: raffle.status },
      actorType: "admin",
      actorId: String(adminId),
    });

    const deleted = await raffleRepository.softDelete(id);
    if (!deleted) {
      throw new RaffleNotFoundException();
    }

    return { id };
  },

  async duplicateAdmin(id, adminId) {
    const source = await raffleRepository.findById(id);
    if (!source) {
      throw new RaffleNotFoundException();
    }

    const copy = await raffleRepository.create({
      title: `${source.title} (copia)`,
      description: source.description,
      imageUrl: source.imageUrl,
      participationDeadline: new Date(source.participationDeadline),
      claimDeadline: new Date(source.claimDeadline),
      proOnly: source.proOnly,
      allowedCountry: source.allowedCountry,
      allowedProvince: source.allowedProvince,
      createdByAdminId: adminId,
    });

    await raffleRepository.addEvent({
      raffleId: copy.id,
      type: RAFFLE_EVENT_TYPE.CREATED,
      payload: { title: copy.title, duplicatedFrom: source.id },
      actorType: "admin",
      actorId: String(adminId),
    });

    await raffleRepository.addEvent({
      raffleId: source.id,
      type: RAFFLE_EVENT_TYPE.DUPLICATED,
      payload: { newRaffleId: copy.id, title: copy.title },
      actorType: "admin",
      actorId: String(adminId),
    });

    return mapAdminRaffle(raffleRepository, copy);
  },

  async setVisibleInAppAdmin(id, visibleInApp, adminId) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }

    const nextVisible = parseBoolean(visibleInApp, true);
    if (raffle.visibleInApp === nextVisible) {
      return mapAdminRaffle(raffleRepository, raffle);
    }

    const updated = await raffleRepository.update(id, {
      visibleInApp: nextVisible,
    });

    await raffleRepository.addEvent({
      raffleId: id,
      type: RAFFLE_EVENT_TYPE.VISIBILITY_CHANGED,
      payload: { visibleInApp: nextVisible },
      actorType: "admin",
      actorId: String(adminId),
    });

    // Un sorteo publicado oculto que se hace visible se anuncia recién ahora (una sola vez).
    if (nextVisible) {
      emitDomainEvent({ type: "raffle.published", raffleId: id });
    }

    return mapAdminRaffle(raffleRepository, updated!);
  },

  async listParticipantsAdmin(id: string) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    const participants = await raffleRepository.listParticipants(id);
    return participants.map(p => ({
      id: p.id,
      userId: p.userId,
      displayName: p.user?.name ?? "",
      username: p.user?.username ?? "",
      enteredAt: p.enteredAt,
    }));
  },

  async listEventsAdmin(id: string) {
    const raffle = await raffleRepository.findById(id);
    if (!raffle) {
      throw new RaffleNotFoundException();
    }
    return raffleRepository.listEvents(id);
  },

  async listApp(userId: number) {
    await assertActiveUser(raffleRepository, userId);
    const rows = await raffleRepository.listForApp(userId);
    const synced = await Promise.all(
      rows.map(r => syncRaffleDeadlines(raffleRepository, r, resolveEntries)),
    );
    return Promise.all(
      synced.map(r => mapPublicRaffle(raffleRepository, r, userId)),
    );
  },

  async getAppById(id: string, userId: number) {
    await assertActiveUser(raffleRepository, userId);
    const raffle = await raffleRepository.findById(id);
    if (!raffle || raffle.status === RAFFLE_STATUS.DRAFT) {
      throw new RaffleNotFoundException();
    }
    assertVisibleInApp(raffle);
    const synced = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);
    const detail = await mapPublicRaffle(raffleRepository, synced, userId);
    const events = await raffleRepository.listEvents(id);
    return {
      ...detail,
      myEntries: await resolveViewerEntries(
        raffleRepository,
        userRepository,
        id,
        userId,
      ),
      timeline: events.map(e => ({
        type: e.type,
        createdAt: e.createdAt,
        payload: e.payload,
      })),
    };
  },

  async enterApp(id: string, userId: number) {
    const user = await assertActiveUser(raffleRepository, userId);
    let raffle = await raffleRepository.findById(id);
    if (!raffle || raffle.status === RAFFLE_STATUS.DRAFT) {
      throw new RaffleNotFoundException();
    }
    assertVisibleInApp(raffle);
    raffle = await syncRaffleDeadlines(raffleRepository, raffle, resolveEntries);

    if (raffle.status !== RAFFLE_STATUS.PUBLISHED) {
      throw new RaffleConflictException("El sorteo ya no acepta participantes");
    }

    if (isDeadlinePassed(raffle.participationDeadline)) {
      throw new RaffleConflictException("Plazo de participación vencido");
    }

    if (raffle.proOnly && !(await isProMember(userRepository, userId))) {
      throw new RaffleForbiddenException("Sorteo exclusivo para miembros PRO");
    }

    assertUserLocationEligibleForRaffle(raffle, user);

    if (await raffleRepository.hasParticipated(id, userId)) {
      throw new RaffleConflictException("Ya participás en este sorteo");
    }

    await raffleRepository.addParticipant(id, userId);
    await raffleRepository.addEvent({
      raffleId: id,
      type: RAFFLE_EVENT_TYPE.ENTERED,
      payload: { displayName: user.name },
      actorType: "user",
      actorId: String(userId),
    });

    const entered = await mapPublicRaffle(
      raffleRepository,
      (await raffleRepository.findById(id))!,
      userId,
    );
    return {
      ...entered,
      myEntries: await resolveViewerEntries(
        raffleRepository,
        userRepository,
        id,
        userId,
      ),
    };
  },
});
