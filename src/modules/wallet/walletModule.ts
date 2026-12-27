import { DependencyManager } from "../../dependencyManager.js";
import { setWalletPassChangeListener } from "../../services/wallet/walletPassChangeHook.js";
import { IUserRepository } from "../users/core/repository/IMongoUserRepository.js";
import { IConnectionRepository } from "../connections/infrastructure/repository/ConnectionRepository.js";
import { WalletActions } from "./core/actions/walletActionsProvider.js";
import { readAppleWalletConfig, readGoogleWalletConfig } from "./core/domain/walletConfig.js";
import { WalletRepository } from "./infrastructure/repository/WalletRepository.js";
import {
  loadAppleCertificates,
  loadPassModelFiles,
  signApplePass,
} from "./infrastructure/services/applePassSigner.js";
import { sendPassUpdatePushes } from "./infrastructure/services/apnsPassPusher.js";
import { esStaffDeUsuario } from "../gestion/infrastructure/staffDeUsuarios.js";
import {
  ensureGenericClass,
  loadServiceAccount,
  updateGenericObject,
} from "./infrastructure/services/googleWalletApi.js";

/** Va después de Users y Connections (usa sus repositorios). */
export const WalletModuleInitializer = (dependencyManager: DependencyManager) => {
  const userRepository = dependencyManager.resolve("userRepository") as IUserRepository;
  const connectionRepository = dependencyManager.resolve(
    "connectionRepository"
  ) as IConnectionRepository;

  const walletActions = WalletActions(WalletRepository(), {
    readAppleConfig: () => readAppleWalletConfig(),
    readGoogleConfig: () => readGoogleWalletConfig(),
    getUserById: (userId) => userRepository.getById(String(userId)),
    isStaff: (userId) => esStaffDeUsuario(userId),
    ensureShareCode: async (userId) => {
      const existing = await connectionRepository.getUserShareCode(userId);
      if (existing) return existing;
      const shareCode = await connectionRepository.generateUniqueShareCode();
      await connectionRepository.setUserShareCode(userId, shareCode);
      return shareCode;
    },
    signApplePass: (passJson, config) =>
      signApplePass(passJson, loadPassModelFiles(), loadAppleCertificates(config)),
    pushPassUpdates: (tokens, config) =>
      sendPassUpdatePushes(tokens, config.passTypeIdentifier, loadAppleCertificates(config)),
    loadGoogleServiceAccount: (config) => loadServiceAccount(config.serviceAccountPath),
    ensureGoogleClass: (account, config) => ensureGenericClass(account, config),
    updateGoogleObject: (account, object) => updateGenericObject(account, object),
  });

  dependencyManager.register("walletActions", walletActions);
  setWalletPassChangeListener((userId) => walletActions.onUserMaybeChanged(userId));
};
