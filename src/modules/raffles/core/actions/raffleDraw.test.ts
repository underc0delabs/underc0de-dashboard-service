import assert from "node:assert/strict";
import test from "node:test";
import { RaffleActionsProvider } from "./raffleActionsProvider.js";
import type { IRaffleRepository, RaffleRow } from "../../infrastructure/repository/RaffleRepository.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";

const RAFFLE_ID = "11111111-1111-4111-8111-111111111111";

const completeProfile = {
  name: "Ada",
  lastname: "L",
  phone: "1",
  birthday: new Date("1990-01-01"),
  country: "Argentina",
  province: "Córdoba",
};

type FakeState = {
  raffle: RaffleRow;
  participants: number[];
  bonus: Map<number, number>;
  forfeited: number[];
  pickedPools: Array<Array<{ userId: number; entries: number }>>;
  draws: unknown[];
  events: Array<{ type: string; payload: unknown }>;
  /** Simula que otro proceso sorteó mientras se calculaban las entradas. */
  stealDraw?: boolean;
};

const baseRaffle = (overrides: Partial<RaffleRow> = {}): RaffleRow => ({
  id: RAFFLE_ID,
  title: "Sorteo",
  description: "Desc",
  imageUrl: null,
  participationDeadline: new Date(Date.now() - 60_000),
  claimDeadline: new Date(Date.now() + 86_400_000),
  proOnly: false,
  allowedCountry: "Argentina",
  allowedProvince: null,
  status: "closed",
  createdByAdminId: 1,
  winnerUserId: null,
  currentDrawId: null,
  publishedAt: new Date(),
  visibleInApp: true,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

const makeRepo = (state: FakeState) =>
  ({
    async findById() {
      return { ...state.raffle };
    },
    async update(_id: string, data: Partial<RaffleRow>) {
      state.raffle = { ...state.raffle, ...data };
      return { ...state.raffle };
    },
    async markDrawnIfClosed(_id: string, winnerUserId: number) {
      if (state.stealDraw) {
        state.raffle = { ...state.raffle, status: "drawn", winnerUserId: 999 };
        return false;
      }
      if (state.raffle.status !== "closed") return false;
      state.raffle = { ...state.raffle, status: "drawn", winnerUserId };
      return true;
    },
    async listParticipantUserIds() {
      return [...state.participants];
    },
    async listForfeitedWinnerIds() {
      return [...state.forfeited];
    },
    async supersedeDraws() {},
    async sumBonusEntriesByUser() {
      return new Map(state.bonus);
    },
    async sumUserBonusEntries(_raffleId: string, userId: number) {
      return state.bonus.get(userId) ?? 0;
    },
    pickWeightedParticipant(pool: Array<{ userId: number; entries: number }>) {
      state.pickedPools.push(pool);
      // Gana el de más entradas para que el test sea determinístico.
      return [...pool].sort((a, b) => b.entries - a.entries)[0]!.userId;
    },
    async getNextDrawNumber() {
      return state.draws.length + 1;
    },
    async createDraw(data: unknown) {
      state.draws.push(data);
      return { id: `draw-${state.draws.length}` };
    },
    async addEvent(data: { type: string; payload: unknown }) {
      state.events.push(data);
      return data;
    },
    async findUserById(id: number) {
      return { id, name: `U${id}`, lastname: "X", username: `u${id}`, status: true, is_pro: false };
    },
    async getLatestEvent() {
      return null;
    },
    async countParticipants() {
      return state.participants.length;
    },
    async hasParticipated() {
      return false;
    },
    async listEvents() {
      return [];
    },
  }) as unknown as IRaffleRepository;

const users: Record<number, Record<string, unknown>> = {
  1: { id: 1 }, // perfil incompleto, free
  2: { id: 2, ...completeProfile }, // perfil completo
  3: { id: 3, ...completeProfile, vip: true }, // completo + PRO
  4: { id: 4, is_pro: true }, // PRO sin perfil
};

const userRepo = {
  async getById(id: string) {
    const user = users[Number(id)];
    if (!user) throw new Error("boom");
    return user;
  },
} as unknown as IUserRepository;

const newState = (overrides: Partial<FakeState> = {}): FakeState => ({
  raffle: baseRaffle(),
  participants: [1, 2, 3, 4],
  bonus: new Map(),
  forfeited: [],
  pickedPools: [],
  draws: [],
  events: [],
  ...overrides,
});

const fileStorage = { saveFile: async () => "x" };

test("drawAdmin pondera por entradas (perfil, PRO y referidos)", async () => {
  const state = newState({ bonus: new Map([[1, 2], [4, 50]]) });
  const actions = RaffleActionsProvider(makeRepo(state), fileStorage, userRepo);
  await actions.drawAdmin(RAFFLE_ID, 7);

  assert.deepEqual(state.pickedPools[0], [
    { userId: 1, entries: 3 }, // base + 2 referidos
    { userId: 2, entries: 2 }, // base + perfil
    { userId: 3, entries: 3 }, // base + perfil + PRO
    { userId: 4, entries: 7 }, // base + PRO + 5 referidos (tope)
  ]);
  assert.equal(state.raffle.status, "drawn");
  assert.equal(state.raffle.winnerUserId, 4);
  assert.equal(state.draws.length, 1);
  const drawn = state.events.find(e => e.type === "drawn");
  assert.ok(drawn);
  assert.deepEqual(
    {
      participantCount: (drawn!.payload as any).participantCount,
      totalEntries: (drawn!.payload as any).totalEntries,
    },
    { participantCount: 4, totalEntries: 15 },
  );
});

test("drawAdmin: si falla la lectura de un usuario participa con 1 entrada", async () => {
  const state = newState({ participants: [2, 404] });
  const actions = RaffleActionsProvider(makeRepo(state), fileStorage, userRepo);
  await actions.drawAdmin(RAFFLE_ID, 7);
  assert.deepEqual(state.pickedPools[0], [
    { userId: 2, entries: 2 },
    { userId: 404, entries: 1 },
  ]);
});

test("drawAdmin sin participantes no sortea", async () => {
  const state = newState({ participants: [] });
  const actions = RaffleActionsProvider(makeRepo(state), fileStorage, userRepo);
  await assert.rejects(actions.drawAdmin(RAFFLE_ID, 7), /No hay participantes/);
  assert.equal(state.draws.length, 0);
  assert.equal(state.raffle.status, "closed");
});

test("drawAdmin no duplica el sorteo si otro proceso ganó la carrera", async () => {
  const state = newState({ stealDraw: true });
  const actions = RaffleActionsProvider(makeRepo(state), fileStorage, userRepo);
  await actions.drawAdmin(RAFFLE_ID, 7);
  assert.equal(state.draws.length, 0);
  assert.equal(state.events.length, 0);
  assert.equal(state.raffle.winnerUserId, 999);
});

test("redrawAdmin excluye ganadores anteriores y sigue ponderando", async () => {
  const state = newState({
    raffle: baseRaffle({ status: "expired", winnerUserId: 4 }),
    forfeited: [4],
  });
  const actions = RaffleActionsProvider(makeRepo(state), fileStorage, userRepo);
  await actions.redrawAdmin(RAFFLE_ID, 7);
  assert.deepEqual(
    state.pickedPools[0]!.map(p => p.userId),
    [1, 2, 3],
  );
  assert.equal(state.raffle.winnerUserId, 3);
  const redrawn = state.events.find(e => e.type === "redrawn");
  assert.equal((redrawn!.payload as any).totalEntries, 6);
});

test("redrawAdmin sin elegibles tira conflicto", async () => {
  const state = newState({
    raffle: baseRaffle({ status: "expired", winnerUserId: 1 }),
    participants: [1],
    forfeited: [1],
  });
  const actions = RaffleActionsProvider(makeRepo(state), fileStorage, userRepo);
  await assert.rejects(actions.redrawAdmin(RAFFLE_ID, 7), /No hay participantes elegibles/);
});
