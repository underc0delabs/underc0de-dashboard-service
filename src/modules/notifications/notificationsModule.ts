import { DependencyManager } from "../../dependencyManager.js";
import { onDomainEvent } from "../../helpers/domainEvents.js";
import type { IUserRepository } from "../users/core/repository/IMongoUserRepository.js";
import { NotificationActions } from "./core/inboxActions.js";
import { NotificationDispatcher } from "./core/NotificationDispatcher.js";
import type { PushMessenger } from "./core/ports.js";
import { NotificationTriggers } from "./core/triggers.js";
import { NotificationRepository } from "./infrastructure/repository/NotificationRepository.js";
import { NotificationSourcesRepository } from "./infrastructure/repository/NotificationSourcesRepository.js";

/** Requiere userRepository (UserModule) y pushMessenger (ServicesInitializer). */
export const NotificationModuleInitializer = (dependencyManager: DependencyManager) => {
  const repository = NotificationRepository(
    dependencyManager.resolve("userRepository") as IUserRepository,
  );
  const dispatcher = NotificationDispatcher(
    repository,
    dependencyManager.resolve("pushMessenger") as PushMessenger,
  );
  const reminderHour = Number(process.env.NOTIFICATIONS_EVENT_REMINDER_HOUR);
  const triggers = NotificationTriggers(dispatcher, NotificationSourcesRepository(), {
    eventReminderHour:
      Number.isInteger(reminderHour) && reminderHour >= 0 && reminderHour <= 23
        ? reminderHour
        : 10,
  });

  dependencyManager.register("notificationDispatcher", dispatcher);
  dependencyManager.register("notificationTriggers", triggers);
  dependencyManager.register("notificationActions", NotificationActions(repository, dispatcher));

  if (process.env.NOTIFICATIONS_AUTO_DISABLED !== "true") {
    onDomainEvent((event) => triggers.handleDomainEvent(event));
  }
};
