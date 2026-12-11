import ISubscriptionPlan from "../entities/ISubscriptionPlan.js";

export interface ISubscriptionPlanRepository {
    save: (subscriptionPlan: ISubscriptionPlan) => Promise<ISubscriptionPlan>,
    edit: (subscriptionPlan: ISubscriptionPlan, id: string) => Promise<any>,
    remove: (id: string) => Promise<any>,
    get: (query: any) => Promise<any>,
    getOne: (query: any) => Promise<any>,
    getById: (id: string) => Promise<any>,
    /** Filas de Apple ACTIVE con expirationDate anterior a `cutoff` (para el job de vencimiento). */
    listAppleActiveExpiredBefore: (cutoff: Date, limit: number) => Promise<any[]>,
    /**
     * Marca EXPIRED la fila solo si sigue siendo Apple ACTIVE y vencida antes de `cutoff`
     * (si una renovación la actualizó entre medio, no la toca). Devuelve las filas afectadas.
     */
    markAppleExpired: (id: string, cutoff: Date) => Promise<number>,
}

