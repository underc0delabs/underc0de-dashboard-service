export default interface IEvent {
  id?: string;
  title?: string | null;
  eventType?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  place?: string | null;
  modality?: string | null;
  description?: string | null;
  notes?: string | null;
  imageUrl?: string | null;
  visibleInApp?: boolean;
  /** Solo gestión interna: nunca sale por la app (ver publicEvent.ts). */
  internalNotes?: string | null;
  origen?: "app" | "gestion";
  legacyId?: number | null;
  createdAt?: string;
  updatedAt?: string;
}
