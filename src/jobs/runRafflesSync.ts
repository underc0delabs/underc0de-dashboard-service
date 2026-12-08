import { DependencyManager } from "../dependencyManager.js";
import { syncAllRaffleDeadlines } from "../modules/raffles/core/actions/raffleActionsProvider.js";
import type { IRaffleRepository } from "../modules/raffles/infrastructure/repository/RaffleRepository.js";
import { createParticipantEntriesResolver } from "../modules/raffles/core/participantEntries.js";
import type { IUserRepository } from "../modules/users/core/repository/IMongoUserRepository.js";

export type RafflesSyncResult = {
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
};

export const runRafflesSync = async (
  dependencyManager: DependencyManager,
): Promise<RafflesSyncResult> => {
  const raffleRepository = dependencyManager.resolve(
    "raffleRepository",
  ) as IRaffleRepository;
  const userRepository = dependencyManager.resolve(
    "userRepository",
  ) as IUserRepository;
  // El sorteo automático también pondera por entradas (perfil, PRO, referidos).
  return syncAllRaffleDeadlines(
    raffleRepository,
    createParticipantEntriesResolver(raffleRepository, userRepository),
  );
};
