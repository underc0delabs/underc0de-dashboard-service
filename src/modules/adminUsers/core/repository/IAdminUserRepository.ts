import IAdminUser from "../../core/entities/IAdminUser.js";

export interface IAdminUserRepository {
    save: (user:IAdminUser) => Promise<IAdminUser>,
    edit: (user:Partial<IAdminUser> & Record<string, unknown>, id:string) => Promise<any>,
    remove:(id:string) => Promise<any>,
    /** scope.roles: si viene, solo cuentas con esos roles (GestionAdmin). */
    get: (query:any, scope?: { roles?: readonly string[] }) => Promise<any>,
    getOne: (query:any, includePassword?: boolean) => Promise<any>,
    getById: (id:string) => Promise<any>,
    /** Búsqueda por nombre de usuario sin distinguir mayúsculas. */
    getByUsername: (username: string, includePassword?: boolean) => Promise<any>,
    /** Login por email: exacto y, si no hay, sin distinguir mayúsculas (si hay una sola cuenta). */
    getByEmailLogin?: (email: string, includePassword?: boolean) => Promise<any>,
    /** "email" | "username" si otra cuenta ya los usa; null si están libres. */
    findConflict: (q: { email?: string | null; username?: string | null; excludeId?: string | number | null }) => Promise<"email" | "username" | null>,
    countActiveByRole: (rol: string, excludeId?: string | number | null) => Promise<number>,
}
