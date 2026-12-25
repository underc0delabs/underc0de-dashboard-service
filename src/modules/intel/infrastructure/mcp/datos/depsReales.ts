import configs from "../../../../../configs.js";
import { getFileUrl } from "../../../../../helpers/file-url.js";
import type { DependencyManager } from "../../../../../dependencyManager.js";
import { GetDashboardStatsAction } from "../../../../dashboard/core/actions/GetDashboardStatsAction.js";
import { GetEngagementMetricsAction } from "../../../../dashboard/core/actions/GetEngagementMetricsAction.js";
import { DashboardStatsRepository } from "../../../../dashboard/infrastructure/repository/DashboardStatsRepository.js";
import { EngagementMetricsRepository } from "../../../../dashboard/infrastructure/repository/EngagementMetricsRepository.js";
import { FeatureAdoptionRepository } from "../../../../dashboard/infrastructure/repository/FeatureAdoptionRepository.js";
import { CatalogosService } from "../../../../gestion/core/catalogosService.js";
import { GestionE3Service } from "../../../../gestion/core/e3Service.js";
import { GestionEventosService } from "../../../../gestion/core/eventosService.js";
import { GestionService } from "../../../../gestion/core/gestionService.js";
import { CatalogosRepository } from "../../../../gestion/infrastructure/catalogosRepository.js";
import { GestionE3Repository } from "../../../../gestion/infrastructure/e3Repository.js";
import { GestionEventosRepository } from "../../../../gestion/infrastructure/eventosRepository.js";
import { GestionArchivosDisco } from "../../../../gestion/infrastructure/gestionArchivos.js";
import { GestionRepository } from "../../../../gestion/infrastructure/gestionRepository.js";
import { ENTIDADES, type EntidadKey } from "../../../../ucday/core/domain/entidades.js";
import { UcdayService } from "../../../../ucday/core/ucdayService.js";
import { TareasRepository } from "../../../../ucday/infrastructure/tareasRepository.js";
import { UcdayArchivosDisco } from "../../../../ucday/infrastructure/ucdayArchivos.js";
import { UcdayRepository } from "../../../../ucday/infrastructure/ucdayRepository.js";
import { httpGetJson } from "../../../../ucday/infrastructure/UcdayRoutes.js";
import { dailyUptime, uptimePct } from "../../../../whatsappBot/core/uptime.js";
import { WhatsappBotStore } from "../../../../whatsappBot/infrastructure/WhatsappBotStore.js";
import type { IUserRepository } from "../../../../users/core/repository/IMongoUserRepository.js";
import { dbRows } from "../../db.js";
import type { DatosDeps } from "./tipos.js";

const sinEscritura = async (): Promise<never> => {
  throw new Error("El MCP es de solo lectura.");
};

/**
 * Servicios reales (los mismos de las rutas del panel). Se crean una sola vez y de forma perezosa:
 * userRepository se registra en el DependencyManager al iniciar los módulos.
 */
export const datosDepsReales = (dm: DependencyManager | null): DatosDeps => {
  const userRepo = (): IUserRepository => {
    if (!dm) throw new Error("userRepository no disponible");
    return dm.resolve("userRepository") as IUserRepository;
  };
  const statsRepo = DashboardStatsRepository();
  let stats: ReturnType<typeof GetDashboardStatsAction> | null = null;
  let metricas: ReturnType<typeof GetEngagementMetricsAction> | null = null;

  const gestion = GestionService(GestionRepository());
  const e3 = GestionE3Service(GestionE3Repository(), GestionArchivosDisco(), { secret: String(configs.secret_key ?? "") });
  const catalogos = CatalogosService(CatalogosRepository());
  const eventos = GestionEventosService(GestionEventosRepository(), { guardarImagen: sinEscritura, imageUrl: (p) => getFileUrl(p) });
  const ucdayRepo = UcdayRepository();
  const ucday = UcdayService(ucdayRepo, UcdayArchivosDisco(), { secret: String(configs.secret_key ?? ""), httpGetJson });
  const tareas = TareasRepository();

  return {
    filas: (sql, rep = {}) => dbRows(sql, rep),
    app: {
      dashboardStats: () => {
        stats ??= GetDashboardStatsAction(statsRepo, userRepo());
        return stats.execute({}) as Promise<any>;
      },
      metricasUso: () => {
        metricas ??= GetEngagementMetricsAction(EngagementMetricsRepository(), userRepo(), FeatureAdoptionRepository());
        return metricas.execute({}) as Promise<any>;
      },
      usersSummary: () => statsRepo.usersSummary(),
      signupsByMonth: (m) => statsRepo.signupsByMonth(m),
      usersByCountry: (l) => statsRepo.usersByCountry(l),
      whatsappBot: () => {
        const { snapshot, receivedAt, samples } = WhatsappBotStore.get();
        const now = Date.now();
        return {
          snapshot,
          receivedAt,
          uptime: {
            ultimas24h: uptimePct(samples, now - 86400_000, now),
            ultimos7d: uptimePct(samples, now - 7 * 86400_000, now),
            diario: dailyUptime(samples, now, 7),
          },
        };
      },
    },
    gestion: {
      staff: (q) => gestion.listStaff(q),
      areas: (q) => gestion.listAreas(q),
      empresas: (q) => e3.listEmpresas(q),
      pasantes: (q) => e3.listPasantes(q),
      pasantias: (q) => e3.listPasantias(q),
      publicaciones: (q) => e3.listPublicaciones(q),
      catalogo: (kind, q) => catalogos.list(kind, q),
      dashboard: () => eventos.dashboard(),
    },
    eventos: {
      listar: (q) => eventos.list(q, "admin"),
      detalle: (id) => eventos.get(id, "admin"),
      calendario: (mes) => eventos.calendario({ mes }),
    },
    ucday: {
      ediciones: () => ucday.listEdiciones() as Promise<any>,
      listar: async (entidad, ed, q) => {
        const e = ENTIDADES[entidad as EntidadKey];
        if (!e) return [];
        const r = await ucdayRepo.list(e, ed, { q, filtros: {}, sort: null, dir: "asc", page: 1, perPage: 0 });
        return r.rows;
      },
      tareas: async (ed) => {
        const [cols, filas] = await Promise.all([tareas.listColumnas(ed), tareas.listTareas(ed)]);
        const nombre = new Map(cols.map((c) => [c.id, c.nombre]));
        return filas.map((t) => ({ ...t, columna: nombre.get(t.columnaId) ?? null }));
      },
      dashboard: (ed) => ucday.dashboard(ed),
      comparativo: () => ucday.comparativo(),
    },
  };
};
