import IEvent from "./entities/IEvent.js";

/**
 * Los eventos de la app y los de la gestión interna son la misma tabla (Events). Lo que sale
 * por las rutas de la app (/events) y por la sección Eventos de la app en el panel
 * (/admin/events, Admin y Editor) se arma SIEMPRE con estas listas blancas: nunca las notas
 * internas, el staff, el merchandising, los speakers ni el id del sistema viejo.
 *
 * "notes" es el texto que ya se mostraba en la app (no es interno): se mantiene.
 */
export const APP_EVENT_FIELDS = [
  "id",
  "title",
  "eventType",
  "startDate",
  "endDate",
  "startTime",
  "endTime",
  "place",
  "modality",
  "description",
  "notes",
  "imageUrl",
  "visibleInApp",
] as const;

export type AppEvent = Pick<IEvent, (typeof APP_EVENT_FIELDS)[number]>;

/** Para la app móvil (/events). */
export const toAppEvent = (event: IEvent): AppEvent => {
  const out: Record<string, unknown> = {};
  for (const k of APP_EVENT_FIELDS) out[k] = (event as Record<string, unknown>)[k] ?? null;
  out.visibleInApp = event.visibleInApp !== false;
  return out as AppEvent;
};

/** Para la sección Eventos de la app en el panel (Admin/Editor): + origen y fechas de alta. */
export const toAdminEvent = (event: IEvent) => ({
  ...toAppEvent(event),
  origen: event.origen === "gestion" ? "gestion" : "app",
  createdAt: event.createdAt,
  updatedAt: event.updatedAt,
});
