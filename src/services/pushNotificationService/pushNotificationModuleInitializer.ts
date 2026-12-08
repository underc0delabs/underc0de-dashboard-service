import { DependencyManager } from "../../dependencyManager";
import { firebaseNotificationService } from "./service/firebaseNotificationService.js";
import { firebasePushMessenger } from "./service/firebasePushMessenger.js";

export const pushNotificationModuleInitializer = (
  dependencyManager: DependencyManager
) => {
  const pushNotificationService = firebaseNotificationService();
  dependencyManager.register(
    "pushNotificationService",
    pushNotificationService
  );
  dependencyManager.register("pushMessenger", firebasePushMessenger());
};
