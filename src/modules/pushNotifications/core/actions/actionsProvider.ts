import type { INotificationDispatcher } from "../../../notifications/core/NotificationDispatcher.js";
import { IPushNotificationRepository } from "../repository/IPushNotificationRepository.js";
import { EditPushNotificationAction, IEditPushNotificationAction } from "./EditPushNotificationAction.js";
import { GetAllPushNotificationsAction, IGetAllPushNotificationsAction } from "./GetAllPushNotificationsAction.js";
import { GetOnePushNotificationAction, IGetOnePushNotificationAction } from "./GetOnePushNotificationAction.js";
import { GetPushNotificationByIdAction, IGetPushNotificationByIdAction } from "./GetPushNotificationByIdAction.js";
import { IRemovePushNotificationAction, RemovePushNotificationAction } from "./RemovePushNotificationAction.js";
import { ISavePushNotificationAction, SavePushNotificationAction } from "./SavePushNotificationAction.js";

export interface IPushNotificationActions {
  save: ISavePushNotificationAction;
  edit: IEditPushNotificationAction;
  remove: IRemovePushNotificationAction;
  getAll: IGetAllPushNotificationsAction;
  getOne: IGetOnePushNotificationAction;
  getById: IGetPushNotificationByIdAction;
}
export const getPushNotificationActions = (
  PushNotificationRepository: IPushNotificationRepository,
  dispatcher: INotificationDispatcher
) => {
  const PushNotificationActions: IPushNotificationActions = {
    save: SavePushNotificationAction(PushNotificationRepository, dispatcher),
    edit: EditPushNotificationAction(PushNotificationRepository),
    remove: RemovePushNotificationAction(PushNotificationRepository),
    getAll: GetAllPushNotificationsAction(PushNotificationRepository),
    getById: GetPushNotificationByIdAction(PushNotificationRepository),
    getOne: GetOnePushNotificationAction(PushNotificationRepository),
  };
  return PushNotificationActions;
};

