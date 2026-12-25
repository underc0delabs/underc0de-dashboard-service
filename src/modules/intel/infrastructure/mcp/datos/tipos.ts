import type { ObjectSchema } from "../../../core/validar.js";
import type { Alcance } from "../alcances.js";

/** Contexto de una herramienta de datos: alcances efectivos del token y si puede ver datos personales. */
export type DatosCtx = { pii: boolean; alcances: ReadonlySet<Alcance> };

export type HerramientaDatos = {
  descripcion: string;
  esquema: ObjectSchema;
  /**
   * Permisos del panel (alcances del token) que habilitan la herramienta: alcanza con UNO.
   * "datos": cualquier sección de datos (resumen_general arma solo las partes permitidas).
   */
  permisos: readonly string[] | "datos";
  /** Solo tiene sentido con datos personales: sin el alcance pii la herramienta ni se lista. */
  requierePii?: boolean;
  fn: (args: Record<string, any>, ctx: DatosCtx) => Promise<unknown>;
};

export type Filas = (sql: string, replacements?: Record<string, unknown>) => Promise<any[]>;

/**
 * Lo que usan las herramientas de datos. Todo de solo lectura. Los servicios son los mismos que usan
 * las rutas del panel (mismos filtros y reglas); `filas` es para consultas de columnas elegidas y
 * agregados simples (Postgres 9.2: sin FILTER, LATERAL, jsonb ni ON CONFLICT).
 */
export type DatosDeps = {
  filas: Filas;
  app: {
    /** GET /admin/dashboard/stats (mismo cálculo, con su caché de 60 s). */
    dashboardStats: () => Promise<any>;
    /** GET /admin/dashboard/metrics (DAU/WAU/MAU, retención, adopción). */
    metricasUso: () => Promise<any>;
    usersSummary: () => Promise<Record<string, number>>;
    signupsByMonth: (meses: number) => Promise<Array<{ month: string; count: number }>>;
    usersByCountry: (limite: number) => Promise<Array<{ country: string; count: number }>>;
    whatsappBot: () => { snapshot: any; receivedAt: number | null; uptime: unknown };
  };
  gestion: {
    staff: (query: Record<string, unknown>) => Promise<any[]>;
    areas: (query: Record<string, unknown>) => Promise<any[]>;
    empresas: (query: Record<string, unknown>) => Promise<any[]>;
    pasantes: (query: Record<string, unknown>) => Promise<any[]>;
    pasantias: (query: Record<string, unknown>) => Promise<any[]>;
    publicaciones: (query: Record<string, unknown>) => Promise<any[]>;
    catalogo: (kind: "institutos" | "tiposDonacion" | "proveedores" | "speakers" | "merchandising", query: Record<string, unknown>) => Promise<any[]>;
    dashboard: () => Promise<unknown>;
  };
  eventos: {
    listar: (query: Record<string, unknown>) => Promise<any[]>;
    detalle: (id: string) => Promise<any>;
    calendario: (mes: string | undefined) => Promise<unknown>;
  };
  ucday: {
    ediciones: () => Promise<Array<{ id: number; nombre: string; anio: number } & Record<string, unknown>>>;
    listar: (entidad: string, edicionId: number, q: string | null) => Promise<any[]>;
    tareas: (edicionId: number) => Promise<any[]>;
    dashboard: (edicionId: number) => Promise<unknown>;
    comparativo: () => Promise<unknown>;
  };
};
