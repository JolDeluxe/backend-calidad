import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/database";
import { NotFoundError, BadRequestError, ConflictError, UnauthorizedError, ForbiddenError } from "../../../utils/errors";
import { auditService } from "../../audit/services/audit.service";
import { offlineAuthService } from "../../auth/services/offline-auth.service";
import { permissionsService } from "../../auth/services/permissions.service";
import { inspeccionesLegacyService, type LegacyWriteResult } from "./inspecciones-legacy.service";
import { consecutivosSeriesService } from "./consecutivos-series.service";
import { matrizVisibilidadDefectosService } from "../../defectos/services/matriz-visibilidad.service";
import { terminalsService } from "../../auth/services/terminals.service";
import {
  clasificarDefectoEnTerminal,
  construirContextoEquivalenciasExternos,
  construirNomenclaturaDefecto,
  construirWhereExternosConEquivalencia,
  resolverLugarDeteccionTerminal,
  type TerminalDepartamentoSnapshotItem,
} from "../utils/nomenclatura-defectos";
import { resolverAgrupacionesKpi } from "../../kpis/kpis-agrupaciones.config";
import { esLineaAccesorios, resolverLineaActiva } from "../../../utils/lineas.utils";
import {
  NOMBRES_MESES_ES,
  formatearDiaDisponible,
  getHoyMexicoStr,
  getIsoYearAndWeek,
  getPartesFechaMexico,
  getRangoAnioIsoCompletoUtc,
  getRangoAnioUtc,
  getRangoDiaUtc,
  getRangoMesUtc,
  getRangoPersonalizadoUtc,
  getRangoSemanaIsoUtc,
  getRangoUltimosMesesUtc,
} from "../../../utils/timezone";

export interface ItemDefectoInput {
  defectoId: number;
  defDeptoId?: number;
  paresDefectuosos: number;
  notas?: string;
}

export interface CreateInspeccionParams {
  lote?: string | null;
  lista?: string | null;
  loteId?: number | null;
  modeloTexto?: string | null;
  departamentoAuditoriaId?: number | null;
  lineaId?: number | null;
  lineaTexto?: string | null;
  horma?: string | null;
  notas?: string | null;
  detalles: ItemDefectoInput[];
  usuarioId: number;
  /** Clave opcional de idempotencia (por inspector) para evitar duplicados por doble envío o reintentos. */
  claveIdempotencia?: string | null;
  /** Estado explícito de la cabecera (por defecto RECHAZADO; PENDIENTE si requiere revisión de auditoría). */
  estadoCabecera?: "RECHAZADO" | "PENDIENTE" | "APROBADO";
  terminal?: {
    id: number;
    nombre: string;
    departamentoId: number;
    departamentosIds?: number[];
    departamentosActivos?: Array<{
      departamentoId: number;
      codigo: string;
      nombre: string;
      numeroLineas?: number;
      esPrincipal: boolean;
    }>;
    lugarDeteccion?: string;
  };
  reqInfo?: {
    ip?: string;
    userAgent?: string;
    method?: string;
    url?: string;
  };
}

export interface SyncOfflineItemInput {
  idLocalCliente: string;
  inspectorId: number;
  offlineToken: string;
  fechaCapturaDispositivo: string;
  esContingencia?: boolean;
  motivoContingencia?: string | null;
  payload: {
    lote?: string | null;
    modeloTexto?: string | null;
    departamentoAuditoriaId?: number | null;
    lineaId?: number | null;
    lineaTexto?: string | null;
    horma?: string | null;
    notas?: string | null;
    detalles: ItemDefectoInput[];
  };
}

export interface SyncOfflineItemResult {
  idLocalCliente: string;
  inspectorId: number;
  estado: "SINCRONIZADA" | "REPETIDA_IDEMPOTENTE" | "CONFLICTO_IDEMPOTENCIA" | "REQUIERE_REVISION" | "RECHAZADA" | "ERROR_REINTENTABLE";
  folio?: string;
  inspeccionId?: number;
  legacySincronizado: boolean;
  yaEstabaLegacy?: boolean;
  requiereRevision?: boolean;
  motivoRevision?: string;
  mensaje: string;
  codigoHttp: number;
}

export type ModalidadPeriodoInspeccion =
  | "hoy"
  | "ultimos"
  | "todos"
  | "anio"
  | "mes"
  | "semana"
  | "dia"
  | "rango";

export interface FiltrosBaseInspeccionesParams {
  periodo?: ModalidadPeriodoInspeccion;
  busqueda?: string;
  lote?: string;
  defectoClave?: number;
  departamentoId?: number;
  departamentosIds?: number[];
  departamentoAuditoriaId?: number;
  departamentoResponsableId?: number;
  clasificacion?: "CRITICO" | "MAYOR" | "MENOR";
  lineaId?: number;
  lineaTexto?: string;
  inspectorId?: number;
  alcanceRestringido?: {
    usuarioId: number;
    departamentosIds?: number[];
    terminalId?: number;
  };
  /**
   * Departamentos autorizados cuando un usuario con alcance general (ej. COORD/ADMIN)
   * tiene restricción departamental explícita asignada.
   */
  departamentosPermitidosIds?: number[];
  dia?: string;
  semana?: number;
  anioIso?: number;
  mes?: number;
  anio?: number;
  /** Rango de fechas de inspección (`AAAA-MM-DD` en `America/Mexico_City` o `Date`). */
  fechaDesde?: string | Date;
  fechaHasta?: string | Date;
  terminalId?: number;
  soloEliminados?: boolean;
  soloExternos?: boolean;
  /** Resuelto en servidor a partir del rol efectivo: solo SUPER_ADMIN recibe IDs internos y puede buscar por id:N */
  esSuperAdmin?: boolean;
}

export interface GetInspeccionesParams extends FiltrosBaseInspeccionesParams {
  page: number;
  limit: number;
}

export interface ExportarFilasInspeccionParams extends FiltrosBaseInspeccionesParams {
  page?: number;
  limit?: number;
}

export interface GetPeriodosDisponiblesParams extends FiltrosBaseInspeccionesParams {}

export interface GetInspectoresParams {
  departamentoId?: number;
  departamentosPermitidosIds?: number[];
}

export interface EliminacionLogicaParams {
  usuarioId: number;
  motivo?: string;
  terminalPermitidaId?: number;
  esSuperAdmin?: boolean;
  reqInfo?: { ip?: string; userAgent?: string; method?: string; url?: string };
}

export interface FiltrosDashboardMetricas {
  periodo?: "hoy" | "dia" | "semana" | "mes" | "anio" | "rango";
  dia?: string;
  semana?: number;
  anioIso?: number;
  mes?: number;
  anio?: number;
  fechaDesde?: string;
  fechaHasta?: string;
}

export class InspeccionesService {
  /**
   * Resumen general del dashboard de inicio para todos los roles (global).
   * Soporta filtros temporales (hoy, dia, semana, mes, anio, rango), por defecto semana.
   * Devuelve:
   * 1. contadoresDepto: departamentos con defectos o pares en el periodo (con nombre, incidencias y pares).
   * 2. contadoresDeptoHoy: mapa de retrocompatibilidad por departamento.
   * 3. topSemanal: top 10 defectos por línea (garantizando BOTA) incluyendo departamento asociado.
   */
  async getDashboardMetricas(params?: FiltrosDashboardMetricas) {
    const hoyStr = getHoyMexicoStr();
    const partesHoy = getPartesFechaMexico();
    const { finUtc: finHoyUtc } = getRangoDiaUtc(hoyStr);
    const isoHoy = getIsoYearAndWeek(hoyStr);

    let inicioUtc: Date;
    let finUtc: Date;
    const periodo = params?.periodo || "semana";

    if (periodo === "rango" && (params?.fechaDesde || params?.fechaHasta)) {
      if (params.fechaDesde) {
        inicioUtc = getRangoDiaUtc(params.fechaDesde).inicioUtc;
      } else {
        inicioUtc = new Date(0);
      }
      if (params.fechaHasta) {
        const rHasta = getRangoDiaUtc(params.fechaHasta);
        finUtc = rHasta.finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : rHasta.finUtc;
      } else {
        finUtc = finHoyUtc;
      }
    } else if (periodo === "dia" && params?.dia) {
      const rango = getRangoDiaUtc(params.dia);
      inicioUtc = rango.inicioUtc;
      finUtc = rango.finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : rango.finUtc;
    } else if (periodo === "hoy") {
      const rango = getRangoDiaUtc(hoyStr);
      inicioUtc = rango.inicioUtc;
      finUtc = rango.finUtc;
    } else if (periodo === "mes") {
      const anio = params?.anio ? Number(params.anio) : partesHoy.anio;
      const mes = params?.mes ? Number(params.mes) : partesHoy.mes;
      const rango = getRangoMesUtc(anio, mes);
      inicioUtc = rango.inicioUtc;
      finUtc = rango.finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : rango.finUtc;
    } else if (periodo === "anio") {
      const anio = params?.anio ? Number(params.anio) : partesHoy.anio;
      const rango = getRangoAnioUtc(anio);
      inicioUtc = rango.inicioUtc;
      finUtc = rango.finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : rango.finUtc;
    } else {
      // Por defecto: semana
      const anioIso = params?.anioIso
        ? Number(params.anioIso)
        : params?.anio
          ? Number(params.anio)
          : isoHoy.anioIso;
      const semana = params?.semana ? Number(params.semana) : isoHoy.semanaIso;
      const rango = getRangoSemanaIsoUtc(anioIso, semana);
      inicioUtc = rango.inicioUtc;
      finUtc = rango.finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : rango.finUtc;
    }

    const [deptosGroup, detalles] = await Promise.all([
      prisma.inspeccionDetalle.groupBy({
        by: ["defDeptoId"],
        where: {
          eliminadoEn: null,
          inspeccion: {
            eliminadoEn: null,
            fechaInspeccion: { gte: inicioUtc, lt: finUtc },
          },
        },
        _sum: { paresDefectuosos: true },
        _count: { id: true },
      }),
      prisma.inspeccionDetalle.findMany({
        where: {
          eliminadoEn: null,
          inspeccion: {
            eliminadoEn: null,
            fechaInspeccion: { gte: inicioUtc, lt: finUtc },
          },
        },
        select: {
          defectoId: true,
          defDeptoId: true,
          paresDefectuosos: true,
          defecto: {
            select: { clave: true, defecto: true },
          },
          departamentoResponsable: {
            select: {
              id: true,
              nombre: true,
              lineasAsociadas: {
                where: { eliminadoEn: null, activo: true },
                select: { linea: { select: { nombre: true } } },
              },
            },
          },
          inspeccion: {
            select: {
              departamentoAuditoriaId: true,
              modeloTexto: true,
              lote: {
                select: { modelo: true, descripcion: true },
              },
              departamentoAuditoria: {
                select: { id: true, nombre: true },
              },
            },
          },
        },
      }),
    ]);

    // Resolver nombres de departamentos que tienen registros
    const deptoIds = deptosGroup.map((g) => g.defDeptoId).filter(Boolean) as number[];
    const deptosDb = deptoIds.length > 0
      ? await prisma.departamento.findMany({
          where: { id: { in: deptoIds } },
          select: { id: true, nombre: true },
        })
      : [];
    const deptoNombresMap = new Map(deptosDb.map((d) => [d.id, d.nombre]));

    // 1. Departamentos con registros (incidencias o pares)
    const contadoresDepto: Array<{
      departamentoId: number;
      departamentoNombre: string;
      pares: number;
      incidencias: number;
    }> = [];
    const contadoresDeptoHoy: Record<number, { pares: number; incidencias: number }> = {};

    for (const g of deptosGroup) {
      if (g.defDeptoId) {
        const pares = g._sum.paresDefectuosos || 0;
        const incidencias = g._count.id || 0;
        contadoresDeptoHoy[g.defDeptoId] = { pares, incidencias };

        if (incidencias > 0 || pares > 0) {
          contadoresDepto.push({
            departamentoId: g.defDeptoId,
            departamentoNombre: deptoNombresMap.get(g.defDeptoId) || `Depto ${g.defDeptoId}`,
            pares,
            incidencias,
          });
        }
      }
    }

    // Ordenar departamentos con mayor cantidad de defectos primero
    contadoresDepto.sort((a, b) => b.incidencias - a.incidencias);

    // 2. Agrupación por línea y top 10 con departamento asociado
    const porLinea: Record<string, Map<number, {
      clave: number;
      defecto: string;
      defectos: number;
      pares: number;
      departamentoId?: number;
      departamentoNombre?: string;
    }>> = {};

    const porDepto: Record<string, Map<number, {
      clave: number;
      defecto: string;
      defectos: number;
      pares: number;
      departamentoId?: number;
      departamentoNombre?: string;
    }>> = {};

    for (const d of detalles) {
      // Resolver la línea real asociada o por defecto BOTA
      const lineaAsociada = d.departamentoResponsable?.lineasAsociadas?.[0]?.linea?.nombre?.trim();
      const lineaNombre = lineaAsociada || "BOTA";

      if (!porLinea[lineaNombre]) {
        porLinea[lineaNombre] = new Map();
      }

      const clave = d.defecto.clave;
      const actual = porLinea[lineaNombre].get(clave) || {
        clave,
        defecto: d.defecto.defecto,
        defectos: 0,
        pares: 0,
        departamentoId: d.departamentoResponsable?.id,
        departamentoNombre: d.departamentoResponsable?.nombre || "",
      };
      actual.defectos += 1;
      actual.pares += (d.paresDefectuosos || 0);
      porLinea[lineaNombre].set(clave, actual);

      // Acumular también por departamento para que el filtro por área siempre muestre su Top 10 real
      const depId = d.defDeptoId || d.departamentoResponsable?.id;
      if (depId) {
        const depKey = String(depId);
        if (!porDepto[depKey]) {
          porDepto[depKey] = new Map();
        }
        const actualDep = porDepto[depKey].get(clave) || {
          clave,
          defecto: d.defecto.defecto,
          defectos: 0,
          pares: 0,
          departamentoId: depId,
          departamentoNombre: d.departamentoResponsable?.nombre || deptoNombresMap.get(depId) || "",
        };
        actualDep.defectos += 1;
        actualDep.pares += (d.paresDefectuosos || 0);
        porDepto[depKey].set(clave, actualDep);
      }
    }

    // 3. Defectos encontrados en otros departamentos (fuga interdepartamental de calidad)
    const mapaRutasCruzadas = new Map<string, {
      origenId: number;
      origenNombre: string;
      detectorId: number;
      detectorNombre: string;
      defectos: number;
      pares: number;
    }>();

    const mapaDefectosCruzados = new Map<string, {
      clave: number;
      defecto: string;
      origenId: number;
      origenNombre: string;
      detectorId: number;
      detectorNombre: string;
      defectos: number;
      pares: number;
    }>();

    for (const d of detalles) {
      const deptoAuditoriaId = d.inspeccion?.departamentoAuditoriaId;
      const deptoAuditoriaNombre = d.inspeccion?.departamentoAuditoria?.nombre?.trim() || "";
      const deptoResponsableId = d.defDeptoId || d.departamentoResponsable?.id;
      const deptoResponsableNombre =
        d.departamentoResponsable?.nombre?.trim() ||
        (deptoResponsableId ? deptoNombresMap.get(deptoResponsableId) || `Depto ${deptoResponsableId}` : "");

      // Si el departamento de auditoría difiere del departamento responsable, es un defecto cruzado
      if (
        deptoAuditoriaId &&
        deptoResponsableId &&
        deptoAuditoriaId !== deptoResponsableId
      ) {
        // Agrupación por flujo/ruta (Origen -> Detectado en)
        const rutaKey = `${deptoResponsableId}_${deptoAuditoriaId}`;
        const rutaActual = mapaRutasCruzadas.get(rutaKey) || {
          origenId: deptoResponsableId,
          origenNombre: deptoResponsableNombre,
          detectorId: deptoAuditoriaId,
          detectorNombre: deptoAuditoriaNombre,
          defectos: 0,
          pares: 0,
        };
        rutaActual.defectos += 1;
        rutaActual.pares += (d.paresDefectuosos || 0);
        mapaRutasCruzadas.set(rutaKey, rutaActual);

        // Agrupación por defecto específico cruzado
        const defCruzadoKey = `${d.defecto.clave}_${deptoResponsableId}_${deptoAuditoriaId}`;
        const defActual = mapaDefectosCruzados.get(defCruzadoKey) || {
          clave: d.defecto.clave,
          defecto: d.defecto.defecto,
          origenId: deptoResponsableId,
          origenNombre: deptoResponsableNombre,
          detectorId: deptoAuditoriaId,
          detectorNombre: deptoAuditoriaNombre,
          defectos: 0,
          pares: 0,
        };
        defActual.defectos += 1;
        defActual.pares += (d.paresDefectuosos || 0);
        mapaDefectosCruzados.set(defCruzadoKey, defActual);
      }
    }

    let totalDefectosCruzados = 0;
    let totalParesCruzados = 0;
    for (const r of mapaRutasCruzadas.values()) {
      totalDefectosCruzados += r.defectos;
      totalParesCruzados += r.pares;
    }

    const rutasCruzadas = Array.from(mapaRutasCruzadas.values())
      .sort((a, b) => b.defectos - a.defectos)
      .slice(0, 12);

    const defectosCruzados = Array.from(mapaDefectosCruzados.values())
      .sort((a, b) => b.defectos - a.defectos);

    const topSemanal: Record<string, Array<{
      clave: number;
      defecto: string;
      defectos: number;
      pares: number;
      departamentoId?: number;
      departamentoNombre?: string;
    }>> = {};

    for (const [lin, map] of Object.entries(porLinea)) {
      topSemanal[lin] = Array.from(map.values())
        .sort((a, b) => b.defectos - a.defectos)
        .slice(0, 10);
    }

    const topSemanalPorDepto: Record<string, Array<{
      clave: number;
      defecto: string;
      defectos: number;
      pares: number;
      departamentoId?: number;
      departamentoNombre?: string;
    }>> = {};

    for (const [depKey, map] of Object.entries(porDepto)) {
      topSemanalPorDepto[depKey] = Array.from(map.values())
        .sort((a, b) => b.pares - a.pares || b.defectos - a.defectos)
        .slice(0, 10);
    }

    // Asegurar que BOTA siempre exista en la respuesta
    if (!topSemanal["BOTA"]) {
      topSemanal["BOTA"] = [];
    }

    // 4. Top 10 combinaciones Modelo × Departamento responsable (ordenadas por pares DESC)
    const DESCRIPCIONES_NO_CONFIABLES = new Set([
      "",
      "NA",
      "N/A",
      "SIN DESCRIPCION",
      "SIN DESCRIPCIÓN",
      "-",
      "NINGUNA",
    ]);

    const limpiarDescModelo = (raw?: string | null): string | null => {
      const txt = (raw || "").trim();
      if (!txt || DESCRIPCIONES_NO_CONFIABLES.has(txt.toUpperCase())) return null;
      return txt;
    };

    type ModeloDeptoAcc = {
      modelo: string;
      descripcion: string | null;
      departamentoId: number;
      departamentoNombre: string;
      pares: number;
      incidencias: number;
    };

    const mapaModelosGlobal = new Map<string, ModeloDeptoAcc>();
    const mapaModelosPorDepto = new Map<number, Map<string, ModeloDeptoAcc>>();

    for (const d of detalles) {
      const deptoId = d.defDeptoId || d.departamentoResponsable?.id;
      if (!deptoId) continue;

      const deptoNombre =
        d.departamentoResponsable?.nombre?.trim() ||
        deptoNombresMap.get(deptoId) ||
        `Depto ${deptoId}`;

      const modeloRaw =
        (d.inspeccion?.lote?.modelo || "").trim() ||
        (d.inspeccion?.modeloTexto || "").trim();
      const modeloNorm = modeloRaw ? modeloRaw.toUpperCase() : "SIN MODELO";
      const descLimpia = limpiarDescModelo(d.inspeccion?.lote?.descripcion);
      const pares = d.paresDefectuosos || 0;

      // Clave compuesta Modelo × Departamento responsable (permite repetir modelo en distintos deptos)
      const comboKey = `${modeloNorm}|${deptoId}`;
      const accGlobal = mapaModelosGlobal.get(comboKey) || {
        modelo: modeloNorm,
        descripcion: descLimpia,
        departamentoId: deptoId,
        departamentoNombre: deptoNombre,
        pares: 0,
        incidencias: 0,
      };
      accGlobal.pares += pares;
      accGlobal.incidencias += 1;
      if (!accGlobal.descripcion && descLimpia) accGlobal.descripcion = descLimpia;
      mapaModelosGlobal.set(comboKey, accGlobal);

      let mapaDepto = mapaModelosPorDepto.get(deptoId);
      if (!mapaDepto) {
        mapaDepto = new Map();
        mapaModelosPorDepto.set(deptoId, mapaDepto);
      }
      const accDepto = mapaDepto.get(modeloNorm) || {
        modelo: modeloNorm,
        descripcion: descLimpia,
        departamentoId: deptoId,
        departamentoNombre: deptoNombre,
        pares: 0,
        incidencias: 0,
      };
      accDepto.pares += pares;
      accDepto.incidencias += 1;
      if (!accDepto.descripcion && descLimpia) accDepto.descripcion = descLimpia;
      mapaDepto.set(modeloNorm, accDepto);
    }

    const ordenarTopModelos = (mapa: Map<string, ModeloDeptoAcc>) =>
      Array.from(mapa.values())
        .sort((a, b) => {
          if (b.pares !== a.pares) return b.pares - a.pares;
          if (b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
          const cmpMod = a.modelo.localeCompare(b.modelo, "es");
          if (cmpMod !== 0) return cmpMod;
          return a.departamentoNombre.localeCompare(b.departamentoNombre, "es");
        })
        .slice(0, 10);

    const topModelos = ordenarTopModelos(mapaModelosGlobal);
    const topModelosPorDepto: Record<number, ModeloDeptoAcc[]> = {};
    for (const [deptoId, mapaDepto] of mapaModelosPorDepto.entries()) {
      topModelosPorDepto[deptoId] = ordenarTopModelos(mapaDepto);
    }

    return {
      periodo,
      rango: {
        inicioUtc: inicioUtc.toISOString(),
        finUtc: finUtc.toISOString(),
      },
      contadoresDepto,
      contadoresDeptoHoy,
      rutasCruzadas,
      defectosCruzados,
      totalDefectosCruzados,
      totalParesCruzados,
      totalTiposCruzados: mapaDefectosCruzados.size,
      topSemanal,
      topSemanalPorDepto,
      topModelos,
      topModelosPorDepto,
    };
  }
  private async resolverDetalleIdPorIdentificador(
    identificador: string | number,
    esSuperAdmin: boolean
  ): Promise<number> {
    const raw = String(identificador).trim();
    const uuidRegex =
      /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

    if (uuidRegex.test(raw)) {
      const found = await prisma.inspeccionDetalle.findUnique({
        where: { codigoPublico: raw },
        select: { id: true },
      });
      if (!found) {
        throw new NotFoundError("El registro de defecto no existe");
      }
      return found.id;
    }

    if (/^\d+$/.test(raw) && Number(raw) > 0) {
      if (!esSuperAdmin) {
        throw new ForbiddenError(
          "Acceso denegado: debe utilizar la referencia pública (UUID) del registro"
        );
      }
      return Number(raw);
    }

    throw new BadRequestError("Identificador de registro no válido");
  }

  async cancelarDetalleInspeccion(identificador: string | number, params: EliminacionLogicaParams) {
    const esSuperAdmin = params.esSuperAdmin === true;
    const detalleId = await this.resolverDetalleIdPorIdentificador(identificador, esSuperAdmin);
    const detalle = await prisma.inspeccionDetalle.findUnique({
      where: { id: detalleId },
      include: {
        inspeccion: { include: { departamentoAuditoria: true, lote: true } },
        defecto: true,
      },
    });

    if (!detalle || detalle.eliminadoEn) {
      throw new NotFoundError("El registro de defecto no existe o ya fue eliminado");
    }

    if (
      params.terminalPermitidaId !== undefined &&
      (detalle.inspeccion.terminalId !== params.terminalPermitidaId ||
        detalle.inspeccion.procedencia !== "WEB")
    ) {
      throw new ForbiddenError(
        "Acceso denegado: solo puede eliminar defectos registrados desde su propia terminal"
      );
    }

    // Regla de negocio: Solo se pueden eliminar defectos de los últimos 30 días
    const fechaInspeccion = new Date(detalle.inspeccion.fechaInspeccion);
    const limite30Dias = new Date();
    limite30Dias.setDate(limite30Dias.getDate() - 30);
    // Establecer al inicio del día límite (00:00:00) para permitir todo el día 30
    limite30Dias.setHours(0, 0, 0, 0);

    if (fechaInspeccion < limite30Dias) {
      throw new BadRequestError(
        "No es posible eliminar este registro: solo se permite eliminar defectos registrados dentro de los últimos 30 días"
      );
    }

    return prisma.$transaction(async (tx) => {
      // Actualización condicionada: evita doble eliminación concurrente
      const afectados = await tx.inspeccionDetalle.updateMany({
        where: { id: detalleId, eliminadoEn: null },
        data: {
          eliminadoEn: new Date(),
          eliminadoPor: params.usuarioId,
          eliminadoMotivo: params.motivo || "Eliminación de defecto en estación",
        },
      });
      if (afectados.count !== 1) {
        throw new NotFoundError("El registro de defecto no existe o ya fue eliminado");
      }
      const cancelado = await tx.inspeccionDetalle.findUniqueOrThrow({ where: { id: detalleId } });

      // Limpiar estructura para serialización JSON segura en auditoría
      const { inspeccion, defecto, ...detalleLimpio } = detalle;

      await auditService.registrarEvento({
        accion: "DEFECTO_INSPECCION_ELIMINADO",
        modulo: "INSPECCIONES",
        entidad: "InspeccionDetalle",
        entidadId: detalleId.toString(),
        descripcion: `Eliminación de defecto #${defecto.clave} en lote ${inspeccion.lote?.lote ?? inspeccion.modeloTexto ?? "Sin lote"} por usuario ID ${params.usuarioId}`,
        motivo: params.motivo || "Eliminación de defecto en estación",
        valoresAnteriores: {
          ...detalleLimpio,
          defectoClave: defecto.clave,
          defectoNombre: defecto.defecto,
          lote: inspeccion.lote?.lote ?? "",
        } as any,
        valoresPosteriores: cancelado as any,
        contexto: {
          usuarioId: params.usuarioId,
          departamentoId: inspeccion.departamentoAuditoriaId,
          terminalId: inspeccion.terminalId ?? undefined,
          ipOrigen: params.reqInfo?.ip,
          agenteUsuario: params.reqInfo?.userAgent,
          metodoHttp: params.reqInfo?.method,
          rutaHttp: params.reqInfo?.url,
        } as any,
      }, tx);

      if (esSuperAdmin) {
        return {
          ...cancelado,
          ref: cancelado.codigoPublico,
        };
      }
      return {
        ref: cancelado.codigoPublico,
        serieConsecutivo: cancelado.serieConsecutivo,
        consecutivoTerminal: cancelado.consecutivoTerminal,
        eliminadoEn: cancelado.eliminadoEn,
        eliminadoMotivo: cancelado.eliminadoMotivo,
      };
    });
  }

  /**
   * Recupera (revierte el borrado lógico de) un defecto registrado. No hay borrado físico.
   */
  async recuperarDetalleInspeccion(identificador: string | number, params: EliminacionLogicaParams) {
    const esSuperAdmin = params.esSuperAdmin === true;
    const detalleId = await this.resolverDetalleIdPorIdentificador(identificador, esSuperAdmin);
    const detalle = await prisma.inspeccionDetalle.findUnique({
      where: { id: detalleId },
      include: {
        inspeccion: { include: { lote: true } },
        defecto: true,
      },
    });

    if (!detalle || !detalle.eliminadoEn) {
      throw new NotFoundError("El registro de defecto no existe o no está eliminado");
    }
    if (detalle.inspeccion.eliminadoEn) {
      throw new BadRequestError("No es posible recuperar el defecto: la inspección asociada está eliminada");
    }

    if (
      params.terminalPermitidaId !== undefined &&
      (detalle.inspeccion.terminalId !== params.terminalPermitidaId ||
        detalle.inspeccion.procedencia !== "WEB")
    ) {
      throw new ForbiddenError(
        "Acceso denegado: solo puede recuperar defectos registrados desde su propia terminal"
      );
    }

    return prisma.$transaction(async (tx) => {
      const afectados = await tx.inspeccionDetalle.updateMany({
        where: { id: detalleId, eliminadoEn: { not: null } },
        data: {
          eliminadoEn: null,
          eliminadoPor: null,
          eliminadoMotivo: null,
          actualizadoPor: params.usuarioId,
        },
      });
      if (afectados.count !== 1) {
        throw new NotFoundError("El registro de defecto no existe o no está eliminado");
      }
      const recuperado = await tx.inspeccionDetalle.findUniqueOrThrow({ where: { id: detalleId } });

      await auditService.registrarEvento({
        accion: "DEFECTO_INSPECCION_RECUPERADO",
        modulo: "INSPECCIONES",
        entidad: "InspeccionDetalle",
        entidadId: detalleId.toString(),
        descripcion: `Recuperación de defecto #${detalle.defecto.clave} en lote ${detalle.inspeccion.lote?.lote ?? detalle.inspeccion.modeloTexto ?? "Sin lote"} por usuario ID ${params.usuarioId}`,
        motivo: params.motivo || "Recuperación de defecto en estación",
        valoresAnteriores: {
          eliminadoEn: detalle.eliminadoEn,
          eliminadoPor: detalle.eliminadoPor,
          eliminadoMotivo: detalle.eliminadoMotivo,
        },
        valoresPosteriores: { eliminadoEn: null, eliminadoPor: null, eliminadoMotivo: null },
        contexto: {
          usuarioId: params.usuarioId,
          departamentoId: detalle.inspeccion.departamentoAuditoriaId,
          terminalId: detalle.inspeccion.terminalId ?? undefined,
          ipOrigen: params.reqInfo?.ip,
          agenteUsuario: params.reqInfo?.userAgent,
          metodoHttp: params.reqInfo?.method,
          rutaHttp: params.reqInfo?.url,
        } as any,
      }, tx);

      if (esSuperAdmin) {
        return {
          ...recuperado,
          ref: recuperado.codigoPublico,
        };
      }
      return {
        ref: recuperado.codigoPublico,
        serieConsecutivo: recuperado.serieConsecutivo,
        consecutivoTerminal: recuperado.consecutivoTerminal,
        eliminadoEn: recuperado.eliminadoEn,
        eliminadoMotivo: recuperado.eliminadoMotivo,
      };
    });
  }

  /**
   * Detalle completo de una inspección: cabecera, lote, terminal, usuario y defectos.
   * - `departamentosPermitidosIds`: si se indica (ej. INSPECTOR acotado a la terminal activa),
   *   valida que la inspección corresponda a ese departamento auditor. Si no coincide, rechaza con 403.
   * - `incluirEliminados`: incluye defectos con borrado lógico (requiere permiso en la capa de ruta).
   * - `incluirTrazabilidad`: incluye eventos de auditoría de la inspección y sus defectos.
   */
  async getDetalleInspeccion(
    id: number,
    opts: {
      soloPropiaDeUsuarioId?: number;
      departamentosPermitidosIds?: number[];
      terminalPermitidaId?: number;
      incluirEliminados: boolean;
      incluirTrazabilidad: boolean;
    }
  ) {
    const inspeccion = await prisma.inspeccionCabecera.findFirst({
      where: {
        id,
        eliminadoEn: null,
      },
      include: {
        lote: true,
        inspector: { select: { id: true, usuario: true, nombre: true } },
        departamentoAuditoria: { select: { id: true, codigo: true, nombre: true } },
        terminal: { select: { id: true, nombre: true } },
        linea: { select: { id: true, codigo: true, nombre: true } },
        detalles: {
          where: opts.incluirEliminados ? {} : { eliminadoEn: null },
          orderBy: { id: "asc" },
          include: {
            defecto: { select: { id: true, clave: true, defecto: true, clasificacion: true } },
            departamentoResponsable: { select: { id: true, codigo: true, nombre: true } },
          },
        },
      },
    });

    if (!inspeccion) {
      throw new NotFoundError("La inspección no existe o no está disponible para su consulta");
    }

    if (
      opts.terminalPermitidaId !== undefined &&
      (inspeccion.terminalId !== opts.terminalPermitidaId || inspeccion.procedencia !== "WEB")
    ) {
      throw new ForbiddenError(
        "Acceso denegado: no tiene permiso para consultar registros de otra terminal o históricos"
      );
    }

    if (
      opts.departamentosPermitidosIds &&
      opts.departamentosPermitidosIds.length > 0 &&
      !opts.departamentosPermitidosIds.includes(inspeccion.departamentoAuditoriaId)
    ) {
      throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
    }

    let trazabilidad: unknown[] | undefined;
    if (opts.incluirTrazabilidad) {
      const detalleIds = inspeccion.detalles.map((d) => String(d.id));
      const eventos = await prisma.registroAuditoria.findMany({
        where: {
          OR: [
            { entidad: "inspeccion_cabecera", entidadId: String(inspeccion.id) },
            ...(detalleIds.length > 0 ? [{ entidad: "InspeccionDetalle", entidadId: { in: detalleIds } }] : []),
          ],
        },
        select: {
          id: true,
          fecha: true,
          accion: true,
          entidad: true,
          entidadId: true,
          detalles: true,
          motivo: true,
          usuario: { select: { id: true, usuario: true, nombre: true } },
          terminal: { select: { id: true, nombre: true } },
        },
        orderBy: { id: "asc" },
      });
      trazabilidad = eventos;
    }

    return {
      ...inspeccion,
      // Las filas de estas tablas solo se crean desde POST /inspecciones (captura web).
      // Los registros históricos TXT residen en inspecciones_historicas_origen, no en este modelo.
      origen: "WEB" as const,
      ...(trazabilidad ? { trazabilidad } : {}),
    };
  }

  /**
   * Genera un folio correlativo único para la inspección.
   */
  private async generateNextFolio(tx: any): Promise<string> {
    const today = new Date();
    const yyyy = today.getUTCFullYear();
    const mm = String(today.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(today.getUTCDate()).padStart(2, "0");
    const prefix = `INS-${yyyy}${mm}${dd}-`;

    const last = await tx.inspeccionCabecera.findFirst({
      where: {
        folio: { startsWith: prefix },
      },
      orderBy: { id: "desc" },
      select: { folio: true },
    });

    let nextNumber = 1;
    if (last && last.folio) {
      const parts = last.folio.split("-");
      const num = parseInt(parts[2], 10);
      if (!isNaN(num)) {
        nextNumber = num + 1;
      }
    }

    return `${prefix}${String(nextNumber).padStart(4, "0")}`;
  }

  /**
   * Registra una inspección de forma estrictamente atómica en MySQL ($transaction).
   * Mantiene el contrato histórico: devuelve la inspección completa.
   */
  async createInspeccion(params: CreateInspeccionParams) {
    const { inspeccion } = await this.registrarInspeccion(params);
    return inspeccion;
  }

  private async buscarPorClaveIdempotencia(inspectorId: number, clave: string) {
    return prisma.inspeccionCabecera.findUnique({
      where: { unique_inspector_clave_idempotencia: { inspectorId, claveIdempotencia: clave } },
      include: this.includeInspeccionCompleta,
    });
  }

  private readonly includeInspeccionCompleta = {
    lote: true,
    inspector: { select: { id: true, usuario: true, nombre: true } },
    departamentoAuditoria: { select: { id: true, codigo: true, nombre: true } },
    terminal: { select: { id: true, nombre: true } },
    linea: { select: { id: true, codigo: true, nombre: true } },
    detalles: {
      include: {
        defecto: { select: { id: true, clave: true, defecto: true, clasificacion: true } },
        departamentoResponsable: { select: { id: true, codigo: true, nombre: true } },
      },
    },
  } as const;

  /**
   * Compara el payload entrante contra una inspección existente para distinguir un reintento legítimo
   * de una colisión o alteración de payload bajo la misma clave de idempotencia.
   */
  private esPayloadEquivalente(
    previa: {
      lote: { lote: string } | null;
      lineaId: number | null;
      detalles: Array<{ defecto: { id: number }; paresDefectuosos: number }>;
    },
    entrante: {
      lote: string;
      lineaId?: number | null;
      detalles: ItemDefectoInput[];
    },
  ): boolean {
    if ((previa.lote?.lote ?? "").trim().toUpperCase() !== entrante.lote.trim().toUpperCase()) {
      return false;
    }
    const prevLineaId = previa.lineaId ?? null;
    const nextLineaId = entrante.lineaId ?? null;
    if (nextLineaId !== null && prevLineaId !== nextLineaId) {
      return false;
    }
    if (previa.detalles.length !== entrante.detalles.length) {
      return false;
    }
    const prevSorted = [...previa.detalles]
      .map((d) => `${d.defecto.id}:${d.paresDefectuosos}`)
      .sort()
      .join("|");
    const nextSorted = [...entrante.detalles]
      .map((d) => `${d.defectoId}:${d.paresDefectuosos}`)
      .sort()
      .join("|");
    return prevSorted === nextSorted;
  }

  /**
   * Igual que createInspeccion, pero indica si la respuesta corresponde a un reintento idempotente
   * y garantiza la reconciliación idempotente hacia el archivo TXT legacy del departamento.
   */
  async registrarInspeccion(params: CreateInspeccionParams): Promise<{
    inspeccion: any;
    repetida: boolean;
    legacyResult: LegacyWriteResult;
  }> {
    const {
      lote: codigoLote,
      lista: listaParam,
      loteId: loteIdParam,
      modeloTexto: modeloTextoParam,
      departamentoAuditoriaId: deptoAuditoriaSolicitadoId,
      lineaId,
      lineaTexto,
      horma: hormaParam,
      notas,
      detalles,
      usuarioId,
      terminal,
      reqInfo,
      claveIdempotencia,
      estadoCabecera,
    } = params;

    // Idempotencia: si la misma clave ya produjo una inspección de este inspector, se verifica
    // que el payload sea equivalente. Si difiere, se rechaza con 409 ConflictError.
    if (claveIdempotencia) {
      const previa = await this.buscarPorClaveIdempotencia(usuarioId, claveIdempotencia);
      if (previa) {
        if (
          !this.esPayloadEquivalente(previa as any, {
            lote: codigoLote || "",
            lineaId,
            detalles,
          })
        ) {
          throw new ConflictError(
            `Conflicto de idempotencia: la clave '${claveIdempotencia}' ya fue utilizada por este inspector con un contenido de inspección diferente.`,
          );
        }
        const legacyResult = await inspeccionesLegacyService.ensureLegacySynced(previa as any);
        return { inspeccion: previa, repetida: true, legacyResult };
      }
    }

    // 1. Validar terminal física y resolver departamentos asignados a la estación
    if (!terminal || !terminal.departamentoId) {
      throw new BadRequestError(
        "No es posible capturar inspecciones: se requiere una estación de trabajo física vinculada y activa."
      );
    }

    // Resolver departamentos activos asociados a la terminal (1:N o M:N)
    let departamentosActivosTerminal: TerminalDepartamentoSnapshotItem[] = [];
    if (terminal.departamentosActivos && terminal.departamentosActivos.length > 0) {
      departamentosActivosTerminal = terminal.departamentosActivos.map((d) => ({
        departamentoId: d.departamentoId,
        codigo: d.codigo,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      }));
    } else if (terminal.id) {
      const terminalDb = await prisma.terminal.findUnique({
        where: { id: terminal.id },
        include: {
          departamento: true,
          departamentos: {
            where: { activo: true },
            include: { departamento: true },
            orderBy: [{ esPrincipal: "desc" }, { departamentoId: "asc" }],
          },
        },
      });
      if (terminalDb) {
        departamentosActivosTerminal = terminalsService
          .extractDepartamentosActivos(terminalDb)
          .map((d) => ({
            departamentoId: d.departamentoId,
            codigo: d.codigo,
            nombre: d.nombre,
            esPrincipal: d.esPrincipal,
          }));
      }
    }

    const deptoPrincipalDeTerminal = await prisma.departamento.findUnique({
      where: { id: terminal.departamentoId },
      select: { id: true, codigo: true, nombre: true, numeroLineas: true },
    });

    if (departamentosActivosTerminal.length === 0 && deptoPrincipalDeTerminal) {
      departamentosActivosTerminal = [
        {
          departamentoId: deptoPrincipalDeTerminal.id,
          codigo: deptoPrincipalDeTerminal.codigo,
          nombre: deptoPrincipalDeTerminal.nombre,
          esPrincipal: true,
        },
      ];
    }

    const terminalDepartamentosIds = Array.from(
      new Set([
        terminal.departamentoId,
        ...departamentosActivosTerminal.map((d) => d.departamentoId),
      ])
    );

    if (
      deptoAuditoriaSolicitadoId &&
      !terminalDepartamentosIds.includes(deptoAuditoriaSolicitadoId)
    ) {
      throw new ForbiddenError(
        "El producto o departamento seleccionado no está asignado a esta estación de trabajo."
      );
    }

    const deptoAuditoriaId = deptoAuditoriaSolicitadoId || terminal.departamentoId;
    const deptoAuditoria =
      deptoAuditoriaId === terminal.departamentoId
        ? deptoPrincipalDeTerminal
        : await prisma.departamento.findUnique({
            where: { id: deptoAuditoriaId },
            select: { id: true, codigo: true, nombre: true, numeroLineas: true },
          });

    const lugarDeteccionTerminal = resolverLugarDeteccionTerminal({
      terminalNombre: terminal.nombre,
      departamentoPrincipalNombre: deptoAuditoria?.nombre,
      departamentosActivos: departamentosActivosTerminal,
    });

    let lineaCodigoDb: string | null = null;
    let lineaEfectivaId: number | null = lineaId || null;
    if (lineaId) {
      const linea = await prisma.linea.findUnique({
        where: { id: lineaId },
        select: { id: true, codigo: true, estado: true },
      });
      if (!linea || linea.estado !== "ACTIVO") {
        throw new BadRequestError("La línea de producción especificada no es válida o está inactiva.");
      }
      lineaCodigoDb = linea.codigo;

      const deptoEnLinea = await prisma.departamentoLinea.findFirst({
        where: {
          lineaId,
          departamentoId: { in: terminalDepartamentosIds },
          activo: true,
          eliminadoEn: null,
        },
      });
      if (!deptoEnLinea) {
        throw new BadRequestError(
          "El departamento auditor no está asignado o no está activo en la línea de producción especificada."
        );
      }
    } else {
      const deptoLinea = await prisma.departamentoLinea.findFirst({
        where: {
          departamentoId: deptoAuditoriaId,
          activo: true,
          eliminadoEn: null,
          linea: { estado: "ACTIVO", eliminadoEn: null },
        },
        orderBy: [{ orden: "asc" }, { lineaId: "asc" }],
        select: { lineaId: true },
      });
      lineaEfectivaId = deptoLinea?.lineaId ?? null;
    }

    const lineaInfo = lineaEfectivaId ? await resolverLineaActiva(lineaEfectivaId) : null;
    const esAccesorios = esLineaAccesorios(lineaInfo?.codigo);

    // 2. Validar Lote (obligatorio en BOTA, opcional en ACCESORIOS cuando es captura general)
    const loteTrim = codigoLote?.trim() || "";
    const tieneLote = Boolean(loteIdParam || loteTrim.length > 0);
    let loteExistente: Awaited<ReturnType<typeof prisma.produccionLote.findFirst>> | null = null;

    if (tieneLote) {
      loteExistente = loteIdParam
        ? await prisma.produccionLote.findFirst({
            where: {
              id: loteIdParam,
              ...(lineaEfectivaId ? { lineaId: lineaEfectivaId } : {}),
              eliminadoEn: null,
            },
          })
        : await prisma.produccionLote.findFirst({
            where: {
              ...(lineaEfectivaId ? { lineaId: lineaEfectivaId } : {}),
              OR: [
                { listaLote: loteTrim },
                listaParam
                  ? { lote: loteTrim, lista: listaParam.trim() }
                  : { lote: loteTrim },
              ],
              eliminadoEn: null,
            },
            orderBy: { id: "desc" },
          });

      if (!loteExistente) {
        throw new NotFoundError(`El lote '${loteTrim || loteIdParam}' no existe en el sistema de producción.`);
      }

      if (loteExistente.estado !== "ACTIVO") {
        throw new BadRequestError(`El lote '${loteTrim || loteExistente.lote}' no está activo en el sistema de producción.`);
      }
    } else if (!esAccesorios) {
      throw new BadRequestError("El código de lote es obligatorio.");
    }

    // Un mismo defecto no puede repetirse en una captura (la interfaz acumula unidades del mismo defecto)
    const idsRepetidos = detalles
      .map((d) => d.defectoId)
      .filter((id, idx, arr) => arr.indexOf(id) !== idx);
    if (idsRepetidos.length > 0) {
      throw new BadRequestError(
        `Defectos duplicados en la captura: IDs [${Array.from(new Set(idsRepetidos)).join(", ")}]. Acumule las unidades en una sola línea.`
      );
    }

    // Validar contra cantidad del lote únicamente cuando existe un lote asociado
    if (loteExistente) {
      const maxPares = Math.max(1, Math.floor(Number(loteExistente.cantidad)));
      const excedido = detalles.find((d) => d.paresDefectuosos > maxPares);
      if (excedido) {
        throw new BadRequestError(
          `Las unidades defectuosas (${excedido.paresDefectuosos}) exceden la cantidad del lote (${maxPares}).`
        );
      }
    }

    const defectosIds = Array.from(new Set(detalles.map((d) => d.defectoId)));
    const defectosEncontrados = await prisma.defecto.findMany({
      where: {
        id: { in: defectosIds },
        activo: true,
        eliminadoEn: null,
      },
      select: {
        id: true,
        clave: true,
        defecto: true,
        clasificacion: true,
        departamentoId: true,
        lineaExclusiva: true,
        departamento: {
          select: { id: true, codigo: true, nombre: true },
        },
        etapas: {
          where: { departamentoId: { in: terminalDepartamentosIds } },
          select: { departamentoId: true, permitido: true },
        },
      },
    });

    if (defectosEncontrados.length !== defectosIds.length) {
      const encontradosSet = new Set(defectosEncontrados.map((d) => d.id));
      const faltantes = defectosIds.filter((id) => !encontradosSet.has(id));
      throw new BadRequestError(
        `Uno o más defectos seleccionados no existen o están inactivos: IDs [${faltantes.join(", ")}]`
      );
    }

    // Validar matriz de visibilidad / etapas de detección: verificar si cada defecto está permitido
    // en al menos uno de los departamentos activos asociados a la terminal
    const defectosMap = new Map(defectosEncontrados.map((d) => [d.id, d]));
    for (const defId of defectosIds) {
      const def = defectosMap.get(defId)!;
      const etapasPorDepto = new Map(def.etapas.map((e) => [e.departamentoId, e.permitido]));
      let permitidoEnTerminal = false;

      for (const deptoTermId of terminalDepartamentosIds) {
        const excepcion = etapasPorDepto.get(deptoTermId);
        const resVisibilidad = await matrizVisibilidadDefectosService.resolverVisibilidadConEntidades(
          def.departamentoId,
          deptoTermId,
          excepcion,
          def.id
        );
        if (resVisibilidad.permitido) {
          permitidoEnTerminal = true;
          break;
        }
      }

      if (!permitidoEnTerminal) {
        throw new BadRequestError(
          `El defecto ${def.clave} ('${def.defecto}') no está permitido para inspección en la etapa de ${lugarDeteccionTerminal || deptoAuditoria?.nombre || "este departamento"}.`
        );
      }
    }

    // Validar compatibilidad de línea (exclusividad L1/L2) cuando la inspección opera con línea L1/L2 identificada
    const rawLineaOperativa =
      (deptoAuditoria?.numeroLineas ?? 1) > 1
        ? (lineaTexto || lineaCodigoDb || (lineaId ? "" : "L1"))
        : (lineaCodigoDb || "");
    const lineaOperativaNorm = rawLineaOperativa.trim().toUpperCase();
    const lineaEfectivaExclusividad =
      lineaOperativaNorm === "L1" || lineaOperativaNorm === "L2" ? lineaOperativaNorm : null;

    if (lineaEfectivaExclusividad) {
      for (const defId of defectosIds) {
        const def = defectosMap.get(defId)!;
        if (def.lineaExclusiva && def.lineaExclusiva !== lineaEfectivaExclusividad) {
          throw new BadRequestError(
            `El defecto ${def.clave} ('${def.defecto}') es exclusivo de ${def.lineaExclusiva} y no pertenece a ${lineaEfectivaExclusividad}.`
          );
        }
      }
    }

    // Resolver departamento propietario, lugar de detección, externo/propio y nomenclatura por cada defecto
    const detallesPreparados = detalles.map((item) => {
      const def = defectosMap.get(item.defectoId)!;
      const defDeptoId = def.departamentoId;
      const clasificacion = clasificarDefectoEnTerminal({
        terminalNombre: terminal.nombre,
        departamentoPrincipalNombre: deptoAuditoria?.nombre,
        departamentosActivos: departamentosActivosTerminal,
        defectoDepartamentoId: def.departamentoId,
        defectoDepartamentoNombre: def.departamento.nombre,
      });

      return {
        ...item,
        defDeptoId,
        esDeptoExterno: clasificacion.esDeptoExterno,
        lugarDeteccionTexto: clasificacion.lugarDeteccionTexto,
        nomenclaturaTexto: clasificacion.nomenclaturaTexto,
      };
    });

    const deptosResponsablesIds = Array.from(new Set(detallesPreparados.map((d) => d.defDeptoId)));
    const deptosEncontrados = await prisma.departamento.findMany({
      where: {
        id: { in: deptosResponsablesIds },
        estado: "ACTIVO",
      },
      select: { id: true, nombre: true },
    });

    if (deptosEncontrados.length !== deptosResponsablesIds.length) {
      const encontradosSet = new Set(deptosEncontrados.map((d) => d.id));
      const faltantes = deptosResponsablesIds.filter((id) => !encontradosSet.has(id));
      throw new BadRequestError(
        `Uno o más departamentos responsables no existen o están inactivos: IDs [${faltantes.join(", ")}]`
      );
    }

    const hormaEfectiva = hormaParam || loteExistente?.horma || null;
    const modeloTextoEfectivo =
      modeloTextoParam?.trim().toUpperCase() || loteExistente?.modelo || null;

    const ejecutarTransaccion = () =>
      prisma.$transaction(async (tx) => {
      const serieTerminal = await consecutivosSeriesService.validarSerieTerminalExplicita(
        tx,
        terminal.id
      );
      const bloqueConsecutivos = await consecutivosSeriesService.reservarBloqueConsecutivos(
        tx,
        serieTerminal.codigo,
        detallesPreparados.length
      );
      const folio = await this.generateNextFolio(tx);

      const cabecera = await tx.inspeccionCabecera.create({
        data: {
          folio,
          loteId: loteExistente?.id ?? null,
          modeloTexto: modeloTextoEfectivo,
          inspectorId: usuarioId,
          departamentoAuditoriaId: deptoAuditoriaId,
          terminalId: terminal?.id || null,
          terminalTexto: terminal.nombre,
          lugarDeteccionTexto: lugarDeteccionTerminal,
          departamentosTerminalSnapshot: departamentosActivosTerminal as unknown as Prisma.InputJsonValue,
          lineaId: lineaEfectivaId,
          lineaTexto:
            (deptoAuditoria?.numeroLineas ?? 1) > 1
              ? lineaTexto || (lineaId ? null : "L1")
              : null,
          horma: hormaEfectiva,
          claveIdempotencia: claveIdempotencia || null,
          estado: estadoCabecera || "RECHAZADO",
          notas: notas || null,
          creadoPor: usuarioId,
        },
      });

      await tx.inspeccionDetalle.createMany({
        data: detallesPreparados.map((item, idx) => ({
          inspeccionId: cabecera.id,
          serieConsecutivo: bloqueConsecutivos.serieCodigo,
          consecutivoTerminal: bloqueConsecutivos.inicio + idx,
          defectoId: item.defectoId,
          defDeptoId: item.defDeptoId,
          paresDefectuosos: item.paresDefectuosos,
          esDeptoExterno: item.esDeptoExterno,
          lugarDeteccionTexto: item.lugarDeteccionTexto,
          nomenclaturaTexto: item.nomenclaturaTexto,
          notas: item.notas || null,
          creadoPor: usuarioId,
        })),
      });

      const inspeccionCompleta = await tx.inspeccionCabecera.findUniqueOrThrow({
        where: { id: cabecera.id },
        include: {
          lote: true,
          inspector: {
            select: { id: true, usuario: true, nombre: true },
          },
          departamentoAuditoria: {
            select: { id: true, codigo: true, nombre: true },
          },
          terminal: {
            select: { id: true, nombre: true },
          },
          linea: {
            select: { id: true, codigo: true, nombre: true },
          },
          detalles: {
            include: {
              defecto: {
                select: { id: true, clave: true, defecto: true, clasificacion: true },
              },
              departamentoResponsable: {
                select: { id: true, codigo: true, nombre: true },
              },
            },
          },
        },
      });

      await auditService.registrarEvento(
        {
          accion: "INSPECCION_REGISTRADA",
          modulo: "CALIDAD_OPERATIVA",
          entidad: "inspeccion_cabecera",
          entidadId: String(cabecera.id),
          descripcion: loteExistente
            ? `Inspección ${folio} capturada para lote ${loteExistente.lote} con ${detalles.length} defectos registrados.`
            : `Inspección ${folio} capturada sin lote (${deptoAuditoria?.nombre ?? deptoAuditoriaId}) con ${detalles.length} defectos registrados.`,
          valoresAnteriores: null,
          valoresPosteriores: {
            folio: cabecera.folio,
            loteId: loteExistente?.id ?? null,
            loteCodigo: loteExistente?.lote ?? null,
            modelo: modeloTextoEfectivo,
            cantidadLote: loteExistente ? Number(loteExistente.cantidad) : null,
            departamentoAuditoriaId: deptoAuditoriaId,
            terminalId: terminal?.id || null,
            serieConsecutivo: bloqueConsecutivos.serieCodigo,
            rangoConsecutivos: [bloqueConsecutivos.inicio, bloqueConsecutivos.fin],
            totalDefectos: detalles.length,
            totalParesDefectuosos: detalles.reduce((acc, d) => acc + d.paresDefectuosos, 0),
          },
          contexto: {
            usuarioId,
            departamentoId: deptoAuditoriaId,
            terminalId: terminal?.id,
            ipOrigen: reqInfo?.ip,
            agenteUsuario: reqInfo?.userAgent,
            metodoHttp: reqInfo?.method,
            rutaHttp: reqInfo?.url,
          },
        },
        tx
      );

      return inspeccionCompleta;
      });

    // Reintenta ante colisión del folio correlativo (capturas simultáneas) o carrera de idempotencia.
    const MAX_INTENTOS = 20;
    for (let intento = 1; ; intento++) {
      try {
        const inspeccion = await ejecutarTransaccion();
        const legacyResult = await inspeccionesLegacyService.ensureLegacySynced(inspeccion as any);
        return { inspeccion, repetida: false, legacyResult };
      } catch (error: any) {
        if (error?.code !== "P2002") throw error;
        if (claveIdempotencia) {
          const previa = await this.buscarPorClaveIdempotencia(usuarioId, claveIdempotencia);
          if (previa) {
            if (!this.esPayloadEquivalente(previa as any, { lote: codigoLote || "", lineaId, detalles })) {
              throw new ConflictError(
                `Conflicto de idempotencia: la clave '${claveIdempotencia}' ya fue utilizada por este inspector con un contenido de inspección diferente.`,
              );
            }
            const legacyResult = await inspeccionesLegacyService.ensureLegacySynced(previa as any);
            return { inspeccion: previa, repetida: true, legacyResult };
          }
        }
        if (intento >= MAX_INTENTOS) {
          throw new BadRequestError("No fue posible asignar un folio único a la inspección. Intente nuevamente.");
        }
      }
    }
  }

  /**
   * Sincroniza un lote de capturas realizadas en modo offline desde una terminal física vinculada.
   * - MySQL (`inspecciones_cabecera` + `inspecciones_detalle`) es la fuente principal y definitiva de las nuevas capturas.
   * - Soporta múltiples inspectores distintos dentro de la misma cola de una PC compartida.
   * - Verifica la firma HMAC-SHA256 del `offlineToken` de cada captura.
   * - Verifica la autoría (`token.sub === item.inspectorId`) y la terminal (`token.terminalId === terminal.id`).
   * - NOTA DE SEGURIDAD SOBRE LA HORA DEL DISPOSITIVO: La fecha declarada por el navegador (`fechaCapturaDispositivo`)
   *   y los datos almacenados en IndexedDB NO constituyen una prueba criptográfica del instante real de captura;
   *   el reloj monotónico local solo mitiga retrocesos accidentales o casuales del reloj del cliente.
   *   La seguridad real descansa en el secreto HMAC del servidor, el aislamiento de la terminal vinculada
   *   y la auditoría explícita de cualquier captura recibida tras el vencimiento de `exp`.
   * - Maneja inspectores desactivados o sin permiso durante la desconexión: no reactiva la cuenta, pero
   *   preserva la captura histórica en estado `PENDIENTE` (requiere revisión de auditoría) para no perder datos.
   * - Garantiza idempotencia estricta en MySQL. Si la exportación legacy opcional (`LEGACY_TXT_EXPORT_ENABLED=true`)
   *   está habilitada y falla en disco, NUNCA invalida ni fuerza el reintento de una captura ya confirmada en MySQL.
   */
  async sincronizarLoteOffline(params: {
    items: SyncOfflineItemInput[];
    terminal: {
      id: number;
      nombre: string;
      departamentoId: number;
      departamentosIds?: number[];
      departamentosActivos?: Array<{
        departamentoId: number;
        codigo: string;
        nombre: string;
        numeroLineas?: number;
        esPrincipal: boolean;
      }>;
      lugarDeteccion?: string;
    };
    reqInfo?: { ip?: string; userAgent?: string; method?: string; url?: string };
  }): Promise<{
    resultados: SyncOfflineItemResult[];
    resumen: {
      total: number;
      sincronizadas: number;
      repetidasIdempotentes: number;
      requierenRevision: number;
      rechazadas: number;
      erroresReintentables: number;
    };
  }> {
    const resultados: SyncOfflineItemResult[] = [];
    const { items, terminal, reqInfo } = params;

    // Ordenación local de cortesía por fechaCapturaDispositivo ASC dentro del lote.
    // El consecutivo representa el orden de asignación en el servidor; nunca se sacrifica idempotencia ni integridad.
    const itemsOrdenados = [...items].sort((a, b) => {
      const ta = new Date(a.fechaCapturaDispositivo).getTime();
      const tb = new Date(b.fechaCapturaDispositivo).getTime();
      if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
      if (Number.isNaN(ta)) return 1;
      if (Number.isNaN(tb)) return -1;
      return ta - tb;
    });

    for (const item of itemsOrdenados) {
      try {
        // 1. Validar firma criptográfica del offlineToken (permitiendo detectar expiración diferida)
        let verifiedToken;
        try {
          verifiedToken = offlineAuthService.verifyOfflineTokenDetailed(item.offlineToken, {
            allowExpiredForSync: true,
          });
        } catch (err: any) {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "RECHAZADA",
            legacySincronizado: false,
            mensaje: err?.message || "Token offline inválido o manipulado",
            codigoHttp: 401,
          });
          continue;
        }

        const { payload: tokenPayload, expired: tokenExpiradoEnServidor } = verifiedToken;

        // 2. Validar correspondencia estricta de inspector y terminal física
        if (tokenPayload.sub !== item.inspectorId) {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "RECHAZADA",
            legacySincronizado: false,
            mensaje: "Suplantación detectada: el token offline no pertenece al inspector declarado en la captura",
            codigoHttp: 403,
          });
          continue;
        }

        if (tokenPayload.terminalId !== terminal.id) {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "RECHAZADA",
            legacySincronizado: false,
            mensaje: "El token offline pertenece a una terminal o departamento distinto a esta estación física",
            codigoHttp: 403,
          });
          continue;
        }

        const relacionesTerminalDb = await prisma.terminalDepartamento.findMany({
          where: { terminalId: terminal.id },
          include: { departamento: { select: { id: true, codigo: true, nombre: true } } },
        });

        const activosActualesIds = new Set<number>([
          terminal.departamentoId,
          ...(terminal.departamentosIds || []),
          ...relacionesTerminalDb.filter((r) => r.activo).map((r) => r.departamentoId),
        ]);

        const historicosTerminalIds = new Set<number>([
          ...activosActualesIds,
          ...relacionesTerminalDb.map((r) => r.departamentoId),
        ]);

        const tokenDeptosIds =
          Array.isArray(tokenPayload.departamentosIds) && tokenPayload.departamentosIds.length > 0
            ? Array.from(new Set([tokenPayload.departamentoId, ...tokenPayload.departamentosIds]))
            : [tokenPayload.departamentoId];

        const deptoPrincipalSigueActivo = activosActualesIds.has(tokenPayload.departamentoId);
        const todosDeptosTokenSiguenActivos = tokenDeptosIds.every((id) =>
          activosActualesIds.has(id)
        );
        const algunDeptoNuncaPertenecio = tokenDeptosIds.some(
          (id) => !historicosTerminalIds.has(id)
        );

        if (algunDeptoNuncaPertenecio) {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "RECHAZADA",
            legacySincronizado: false,
            mensaje: "El token offline pertenece a una terminal o departamento distinto a esta estación física",
            codigoHttp: 403,
          });
          continue;
        }

        const configTerminalCambioMientrasOffline =
          !deptoPrincipalSigueActivo || !todosDeptosTokenSiguenActivos;

        // 3. Evaluar instante de captura frente a la ventana de vigencia de 48 horas del token
        const fechaCapturaMs = Date.parse(item.fechaCapturaDispositivo);
        const capturaSec = Number.isNaN(fechaCapturaMs)
          ? Math.floor(Date.now() / 1000)
          : Math.floor(fechaCapturaMs / 1000);

        // Si el reloj del dispositivo indica que fue capturada DESPUÉS de que venció la ventana de 48h:
        if (capturaSec > tokenPayload.exp) {
          await auditService.registrarEvento({
            accion: "INSPECCION_OFFLINE_RECHAZADA_TOKEN_VENCIDO_EN_CAPTURA",
            modulo: "SINCRONIZACION_OFFLINE",
            entidad: "cola_inspecciones",
            entidadId: item.idLocalCliente,
            descripcion: `Captura offline ${item.idLocalCliente} rechazada por realizarse con autorización offline ya vencida.`,
            valoresPosteriores: {
              idLocalCliente: item.idLocalCliente,
              inspectorId: item.inspectorId,
              fechaCapturaDispositivo: item.fechaCapturaDispositivo,
              tokenExp: tokenPayload.exp,
            },
            contexto: {
              usuarioId: item.inspectorId,
              departamentoId: terminal.departamentoId,
              terminalId: terminal.id,
              ipOrigen: reqInfo?.ip,
              agenteUsuario: reqInfo?.userAgent,
              metodoHttp: reqInfo?.method,
              rutaHttp: reqInfo?.url,
            },
          });

          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "RECHAZADA",
            legacySincronizado: false,
            mensaje: "La captura fue realizada después de que expiró la autorización offline de 48 horas",
            codigoHttp: 401,
          });
          continue;
        }

        // 4. Verificar estado actual del inspector en MySQL (activo, rol INSPECTOR, permiso defectos.capturar)
        const usuarioDb = await prisma.usuario.findUnique({
          where: { id: item.inspectorId },
          include: { rol: true },
        });

        if (!usuarioDb) {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "RECHAZADA",
            legacySincronizado: false,
            mensaje: "El usuario inspector no existe en el sistema",
            codigoHttp: 404,
          });
          continue;
        }

        const efectivos = await permissionsService.getPermisosEfectivos(usuarioDb.id);
        const permisosActuales = efectivos.permisos;
        const rolDbUpper = usuarioDb.rol?.codigo.toUpperCase() || "";
        const inspectorSigueActivo =
          usuarioDb.estado === "ACTIVO" &&
          usuarioDb.rol?.estado === "ACTIVO" &&
          (rolDbUpper === "INSPECTOR" || rolDbUpper === "INSPECTOR_ADMIN") &&
          permisosActuales.includes("defectos.capturar");

        let requiereRevision = false;
        let motivoRevision: string | undefined;

        if (!inspectorSigueActivo) {
          // Regla 4.B.6 y 6.D.5: Si el inspector fue desactivado mientras había capturas pendientes,
          // no se reactiva la cuenta, pero NO se pierden las capturas históricas hechas durante una ventana válida:
          // se registran con bandera de revisión (estado PENDIENTE) y evento de auditoría.
          requiereRevision = true;
          motivoRevision = `El inspector '${usuarioDb.usuario}' fue desactivado o sus permisos cambiaron antes de la sincronización.`;
        } else if (tokenExpiradoEnServidor) {
          // Captura realizada dentro de las 48h válidas, pero la red tardó >48h en volver
          motivoRevision = "Sincronizada tras el vencimiento del token offline (capturada dentro de la ventana válida de 48h).";
        }

        if (configTerminalCambioMientrasOffline) {
          requiereRevision = true;
          const msgConfig =
            "La configuración de departamentos asociados de la terminal cambió antes de la sincronización.";
          motivoRevision = motivoRevision ? `${motivoRevision} | ${msgConfig}` : msgConfig;
        }

        if (item.esContingencia) {
          requiereRevision = true;
          motivoRevision = motivoRevision
            ? `${motivoRevision} | Contingencia: ${item.motivoContingencia || "Sin detalle"}`
            : `Captura en contingencia: ${item.motivoContingencia || "Lote no localizado en catálogo local"}`;
        }

        // Reconstruir snapshot de departamentos y nombre de terminal al momento de emitir el token si la terminal cambió
        const deptosTokenSnapshot = relacionesTerminalDb
          .filter((r) => tokenDeptosIds.includes(r.departamentoId))
          .map((r) => ({
            departamentoId: r.departamento.id,
            codigo: r.departamento.codigo,
            nombre: r.departamento.nombre,
            esPrincipal: r.departamentoId === tokenPayload.departamentoId,
          }));

        const terminalParaCaptura = {
          ...terminal,
          nombre: tokenPayload.terminalNombre || terminal.nombre,
          departamentoId: tokenPayload.departamentoId || terminal.departamentoId,
          departamentosIds: configTerminalCambioMientrasOffline
            ? Array.from(new Set([...activosActualesIds, ...tokenDeptosIds]))
            : Array.from(activosActualesIds),
          departamentosActivos:
            deptosTokenSnapshot.length > 0 &&
            (configTerminalCambioMientrasOffline ||
              tokenPayload.terminalNombre !== terminal.nombre)
              ? deptosTokenSnapshot
              : terminal.departamentosActivos,
        };

        // 5. Ejecutar registro idempotente en MySQL + reconciliación legacy TXT
        const { inspeccion, repetida, legacyResult } = await this.registrarInspeccion({
          lote: item.payload.lote,
          modeloTexto: item.payload.modeloTexto,
          departamentoAuditoriaId: item.payload.departamentoAuditoriaId,
          lineaId: item.payload.lineaId,
          lineaTexto: item.payload.lineaTexto,
          horma: item.payload.horma,
          notas: motivoRevision
            ? `${item.payload.notas ? `${item.payload.notas} | ` : ""}[OFFLINE: ${motivoRevision}]`.slice(0, 500)
            : item.payload.notas,
          detalles: item.payload.detalles,
          usuarioId: item.inspectorId,
          claveIdempotencia: item.idLocalCliente,
          estadoCabecera: requiereRevision ? "PENDIENTE" : "RECHAZADO",
          terminal: terminalParaCaptura,
          reqInfo,
        });

        if (requiereRevision || tokenExpiradoEnServidor) {
          await auditService.registrarEvento({
            accion: !inspectorSigueActivo
              ? "INSPECCION_OFFLINE_INSPECTOR_DESACTIVADO_REVISION"
              : item.esContingencia
              ? "INSPECCION_OFFLINE_CONTINGENCIA_REGISTRADA"
              : "INSPECCION_OFFLINE_SINCRONIZADA_POST_EXPIRACION",
            modulo: "SINCRONIZACION_OFFLINE",
            entidad: "inspeccion_cabecera",
            entidadId: String(inspeccion.id),
            descripcion: motivoRevision || "Inspección offline sincronizada con observación",
            valoresPosteriores: {
              inspeccionId: inspeccion.id,
              folio: inspeccion.folio,
              idLocalCliente: item.idLocalCliente,
              inspectorId: item.inspectorId,
              inspectorEstadoActual: usuarioDb.estado,
              tokenExpiradoEnServidor,
              esContingencia: Boolean(item.esContingencia),
            },
            contexto: {
              usuarioId: item.inspectorId,
              departamentoId: terminal.departamentoId,
              terminalId: terminal.id,
              ipOrigen: reqInfo?.ip,
              agenteUsuario: reqInfo?.userAgent,
              metodoHttp: reqInfo?.method,
              rutaHttp: reqInfo?.url,
            },
          });
        }

        // MySQL es la fuente principal y definitiva de las nuevas capturas.
        // Una vez confirmada la transacción en MySQL (o detectado el reintento idempotente en MySQL),
        // la captura queda confirmada (`SINCRONIZADA` o `REPETIDA_IDEMPOTENTE`).
        // Un fallo en la exportación TXT legacy opcional jamás invalida ni fuerza el reintento de MySQL.
        resultados.push({
          idLocalCliente: item.idLocalCliente,
          inspectorId: item.inspectorId,
          estado: repetida ? "REPETIDA_IDEMPOTENTE" : "SINCRONIZADA",
          folio: inspeccion.folio,
          inspeccionId: inspeccion.id,
          legacySincronizado: legacyResult.sincronizado,
          yaEstabaLegacy: legacyResult.yaEstabaSincronizado,
          requiereRevision,
          motivoRevision,
          mensaje: repetida
            ? "Inspección ya sincronizada previamente en MySQL (idempotente)"
            : "Inspección sincronizada exitosamente en MySQL",
          codigoHttp: repetida ? 200 : 201,
        });
      } catch (err: any) {
        if (err instanceof ConflictError) {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "CONFLICTO_IDEMPOTENCIA",
            legacySincronizado: false,
            mensaje: err.message,
            codigoHttp: 409,
          });
        } else if (err instanceof NotFoundError && item.esContingencia) {
          // Si fue capturada en contingencia porque el lote no estaba en el catálogo y aún no ha sido cargado en MySQL:
          await auditService.registrarEvento({
            accion: "INSPECCION_OFFLINE_LOTE_PENDIENTE_REVISION",
            modulo: "SINCRONIZACION_OFFLINE",
            entidad: "cola_inspecciones",
            entidadId: item.idLocalCliente,
            descripcion: `Captura en contingencia ${item.idLocalCliente} para lote '${item.payload.lote}' requiere alta del lote en producción.`,
            motivo: item.motivoContingencia || "Contingencia de lote offline",
            valoresPosteriores: {
              idLocalCliente: item.idLocalCliente,
              lote: item.payload.lote,
              inspectorId: item.inspectorId,
              detalles: item.payload.detalles,
            },
            contexto: {
              usuarioId: item.inspectorId,
              departamentoId: terminal.departamentoId,
              terminalId: terminal.id,
              ipOrigen: reqInfo?.ip,
              agenteUsuario: reqInfo?.userAgent,
              metodoHttp: reqInfo?.method,
              rutaHttp: reqInfo?.url,
            },
          });

          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "REQUIERE_REVISION",
            legacySincronizado: false,
            requiereRevision: true,
            motivoRevision: err.message,
            mensaje: `${err.message} Conservada en contingencia para revisión cuando el lote sea dado de alta.`,
            codigoHttp: 422,
          });
        } else if (err instanceof BadRequestError || err instanceof NotFoundError || err instanceof ForbiddenError || err instanceof UnauthorizedError) {
          // Si el rechazo se debe a una regla de visibilidad de defecto cambiada mientras estaba offline,
          // no descartar destructivamente el registro: marcarlo para revisión de auditoría
          const esConflictoVisibilidad =
            err instanceof BadRequestError &&
            typeof err.message === "string" &&
            err.message.includes("no está permitido para inspección en la etapa");

          if (esConflictoVisibilidad) {
            await auditService.registrarEvento({
              accion: "INSPECCION_OFFLINE_VISIBILIDAD_ALTERADA_REVISION",
              modulo: "SINCRONIZACION_OFFLINE",
              entidad: "cola_inspecciones",
              entidadId: item.idLocalCliente,
              descripcion: `Captura offline ${item.idLocalCliente} contiene defecto con permiso alterado en servidor: ${err.message}`,
              motivo: err.message,
              valoresPosteriores: {
                idLocalCliente: item.idLocalCliente,
                lote: item.payload.lote,
                inspectorId: item.inspectorId,
                detalles: item.payload.detalles,
              },
              contexto: {
                usuarioId: item.inspectorId,
                departamentoId: terminal.departamentoId,
                terminalId: terminal.id,
                ipOrigen: reqInfo?.ip,
                agenteUsuario: reqInfo?.userAgent,
                metodoHttp: reqInfo?.method,
                rutaHttp: reqInfo?.url,
              },
            });

            resultados.push({
              idLocalCliente: item.idLocalCliente,
              inspectorId: item.inspectorId,
              estado: "REQUIERE_REVISION",
              legacySincronizado: false,
              requiereRevision: true,
              motivoRevision: `Conflicto de visibilidad de defecto: ${err.message}`,
              mensaje: `${err.message} Captura conservada para revisión de auditoría (el permiso cambió en el servidor mientras la terminal estaba offline).`,
              codigoHttp: 422,
            });
          } else {
            resultados.push({
              idLocalCliente: item.idLocalCliente,
              inspectorId: item.inspectorId,
              estado: "RECHAZADA",
              legacySincronizado: false,
              mensaje: err.message,
              codigoHttp: err.statusCode || 400,
            });
          }
        } else {
          resultados.push({
            idLocalCliente: item.idLocalCliente,
            inspectorId: item.inspectorId,
            estado: "ERROR_REINTENTABLE",
            legacySincronizado: false,
            mensaje: err?.message || "Error temporal al sincronizar la inspección",
            codigoHttp: 500,
          });
        }
      }
    }

    const resumen = {
      total: resultados.length,
      sincronizadas: resultados.filter((r) => r.estado === "SINCRONIZADA").length,
      repetidasIdempotentes: resultados.filter((r) => r.estado === "REPETIDA_IDEMPOTENTE").length,
      requierenRevision: resultados.filter((r) => r.estado === "REQUIERE_REVISION" || r.requiereRevision).length,
      rechazadas: resultados.filter((r) => r.estado === "RECHAZADA" || r.estado === "CONFLICTO_IDEMPOTENCIA").length,
      erroresReintentables: resultados.filter((r) => r.estado === "ERROR_REINTENTABLE").length,
    };

    return { resultados, resumen };
  }

  /**
   * Valida que los filtros departamentales solicitados no excedan el alcance autorizado del usuario.
   */
  private validarAlcanceDepartamental(params: {
    departamentoId?: number;
    departamentosIds?: number[];
    departamentoAuditoriaId?: number;
    departamentoResponsableId?: number;
    departamentosPermitidosIds?: number[];
    alcanceRestringido?: {
      usuarioId: number;
      departamentosIds?: number[];
      terminalId?: number;
    };
  }): void {
    const permitidos =
      params.departamentosPermitidosIds && params.departamentosPermitidosIds.length > 0
        ? params.departamentosPermitidosIds
        : params.alcanceRestringido?.departamentosIds && params.alcanceRestringido.departamentosIds.length > 0
        ? params.alcanceRestringido.departamentosIds
        : undefined;

    if (!permitidos) return;

    if (params.departamentoId && !permitidos.includes(params.departamentoId)) {
      throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
    }
    if (params.departamentosIds && params.departamentosIds.length > 0) {
      for (const dId of params.departamentosIds) {
        if (!permitidos.includes(dId)) {
          throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
        }
      }
    }
    if (params.departamentoAuditoriaId && !permitidos.includes(params.departamentoAuditoriaId)) {
      throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
    }
  }

  /**
   * Resuelve el intervalo semiabierto `[inicioUtc, finUtc)` en UTC (`fecha >= inicioUtc && fecha < finUtc`)
   * interpretando los parámetros operativos en la zona horaria `America/Mexico_City` (UTC-6).
   */
  public resolverFiltroTemporalUtc(params: FiltrosBaseInspeccionesParams): {
    periodoEfectivo: ModalidadPeriodoInspeccion;
    inicioUtc?: Date;
    finUtc?: Date;
  } {
    const partesHoy = getPartesFechaMexico();
    const hoyStr = partesHoy.fechaStr;
    const { finUtc: finHoyUtc } = getRangoDiaUtc(hoyStr);

    // Normalizar fechaDesde / fechaHasta si vienen como string (AAAA-MM-DD) o como Date
    const tieneRangoExplicito = Boolean(params.fechaDesde || params.fechaHasta || params.periodo === "rango");
    if (tieneRangoExplicito) {
      let inicioUtc: Date | undefined;
      let finUtc: Date | undefined;

      if (typeof params.fechaDesde === "string") {
        inicioUtc = getRangoDiaUtc(params.fechaDesde).inicioUtc;
      } else if (params.fechaDesde instanceof Date) {
        inicioUtc = params.fechaDesde;
      }

      if (typeof params.fechaHasta === "string") {
        finUtc = getRangoDiaUtc(params.fechaHasta).finUtc;
      } else if (params.fechaHasta instanceof Date) {
        finUtc = params.fechaHasta;
      }

      if (finUtc && finUtc.getTime() > finHoyUtc.getTime()) {
        finUtc = finHoyUtc;
      }

      return {
        periodoEfectivo: params.periodo === "rango" ? "rango" : "todos",
        inicioUtc,
        finUtc: finUtc ?? finHoyUtc,
      };
    }

    // Día específico (`dia=AAAA-MM-DD` o `periodo=dia`)
    if (params.dia) {
      const { inicioUtc, finUtc } = getRangoDiaUtc(params.dia);
      return {
        periodoEfectivo: params.periodo === "dia" ? "dia" : "todos",
        inicioUtc,
        finUtc: finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : finUtc,
      };
    }

    // Semana ISO 8601 (`semana=1..53` + `anioIso`/`anio` o `periodo=semana`)
    if (params.semana !== undefined) {
      const isoHoy = getIsoYearAndWeek(hoyStr);
      const anioIso = params.anioIso || params.anio || isoHoy.anioIso;
      const { inicioUtc, finUtc } = getRangoSemanaIsoUtc(anioIso, params.semana);
      return {
        periodoEfectivo: params.periodo === "semana" ? "semana" : "todos",
        inicioUtc,
        finUtc: finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : finUtc,
      };
    }

    const periodo = params.periodo || "ultimos";

    if (params.soloEliminados && periodo === "ultimos" && !params.mes && !params.anio) {
      return { periodoEfectivo: "ultimos" };
    }

    if (periodo === "hoy") {
      const { inicioUtc, finUtc } = getRangoDiaUtc(hoyStr);
      return {
        periodoEfectivo: "hoy",
        inicioUtc,
        finUtc,
      };
    }

    // Mes específico (`periodo=mes` o `periodo=todos` con `mes`)
    if (periodo === "mes" || (params.mes !== undefined && (periodo === "todos" || periodo === "anio"))) {
      const anio = params.anio || partesHoy.anio;
      const { inicioUtc, finUtc } = getRangoMesUtc(anio, params.mes!);
      return {
        periodoEfectivo: periodo === "mes" ? "mes" : "todos",
        inicioUtc,
        finUtc: finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : finUtc,
      };
    }

    // Año completo (`periodo=anio` o `periodo=todos` con `anio` sin `mes`)
    if (periodo === "anio" || (params.anio !== undefined && periodo === "todos")) {
      const anio = params.anio!;
      const { inicioUtc, finUtc } = getRangoAnioUtc(anio);
      return {
        periodoEfectivo: periodo === "anio" ? "anio" : "todos",
        inicioUtc,
        finUtc: finUtc.getTime() > finHoyUtc.getTime() ? finHoyUtc : finUtc,
      };
    }

    if (periodo === "todos") {
      return {
        periodoEfectivo: "todos",
        finUtc: params.soloEliminados ? undefined : finHoyUtc,
      };
    }

    // Para "ultimos" (Recientes), acotar la ventana temporal a los últimos 6 meses hacia atrás
    // para evitar arrastrar registros históricos antiguos (ej. de años anteriores).
    const { inicioUtc: inicio6MesesUtc } = getRangoUltimosMesesUtc(6);
    return {
      periodoEfectivo: "ultimos",
      inicioUtc: inicio6MesesUtc,
      finUtc: params.soloEliminados ? undefined : finHoyUtc,
    };
  }

  private async resolverContextoEquivalenciasExternos() {
    const [departamentos, terminales] = await Promise.all([
      prisma.departamento.findMany({
        where: { estado: "ACTIVO", eliminadoEn: null },
        select: { id: true, codigo: true, nombre: true },
      }),
      prisma.terminal.findMany({
        where: { estado: "ACTIVO" },
        select: {
          id: true,
          nombre: true,
          departamentos: {
            where: { activo: true },
            select: { departamentoId: true },
          },
        },
      }),
    ]);

    const agrupaciones = resolverAgrupacionesKpi(departamentos);
    return construirContextoEquivalenciasExternos({
      departamentosIds: departamentos.map((d) => d.id),
      gruposEquivalentes: agrupaciones.map((g) => g.integrantesIds),
      terminalesCompartidas: terminales.map((t) => ({
        id: t.id,
        nombre: t.nombre,
        departamentosIds: t.departamentos.map((td) => td.departamentoId),
      })),
    });
  }

  /**
   * Construye la condición Prisma `where` unificada tanto para `getFilasInspeccion` como para `exportarFilasInspeccion`.
   */
  private async construirWhereFilasInspeccion(params: FiltrosBaseInspeccionesParams): Promise<{
    where: Record<string, unknown>;
    periodo: ModalidadPeriodoInspeccion;
  }> {
    this.validarAlcanceDepartamental(params);

    const where: Record<string, unknown> = {
      eliminadoEn: params.soloEliminados ? { not: null } : null,
      inspeccion: {},
    };

    const andConditions: any[] = [];

    // 1. Restricción de alcance departamental si el usuario tiene departamentos acotados
    if (params.departamentosPermitidosIds && params.departamentosPermitidosIds.length > 0) {
      andConditions.push({
        OR: [
          { inspeccion: { departamentoAuditoriaId: { in: params.departamentosPermitidosIds } } },
          { defDeptoId: { in: params.departamentosPermitidosIds } },
        ],
      });
    }

    // 2. Filtro explícito por departamentos (múltiples o individual): filtra estrictamente por departamento responsable del defecto
    if (params.departamentosIds && params.departamentosIds.length > 0) {
      andConditions.push({
        defDeptoId: { in: params.departamentosIds },
      });
    } else if (params.departamentoId) {
      andConditions.push({
        defDeptoId: params.departamentoId,
      });
    }

    if (params.departamentoAuditoriaId) {
      (where.inspeccion as any).departamentoAuditoriaId = params.departamentoAuditoriaId;
    }

    if (params.departamentoResponsableId) {
      where.defDeptoId = params.departamentoResponsableId;
    }

    if (params.clasificacion) {
      where.defecto = { ...((where.defecto as any) || {}), clasificacion: params.clasificacion };
    }

    if (params.lineaId) {
      (where.inspeccion as any).lineaId = params.lineaId;
    }

    if (params.lineaTexto) {
      if (params.departamentoAuditoriaId) {
        (where.inspeccion as any).lineaTexto = params.lineaTexto;
      } else {
        andConditions.push({
          OR: [
            // Df_Ado.txt ADORNO -> ACABADO filtra por línea responsable (ACABADO)
            {
              lineaResponsableTexto: params.lineaTexto,
              inspeccion: {
                procedencia: "LEGACY",
                departamentoAuditoria: { codigo: "ADORNO" },
              },
              departamentoResponsable: { codigo: "ACABADO" },
              historicoOrigen: { archivoOrigen: "Df_Ado.txt" },
            },
            // Resto de registros (ACABADO -> ACABADO, ADORNO -> ADORNO, WEB, Offline, Access 2024) filtran por c.lineaTexto
            {
              inspeccion: { lineaTexto: params.lineaTexto },
              NOT: {
                AND: [
                  { inspeccion: { procedencia: "LEGACY", departamentoAuditoria: { codigo: "ADORNO" } } },
                  { departamentoResponsable: { codigo: "ACABADO" } },
                  { historicoOrigen: { archivoOrigen: "Df_Ado.txt" } },
                ],
              },
            },
          ],
        });
      }
    }

    if (params.inspectorId) {
      (where.inspeccion as any).inspectorId = params.inspectorId;
    } else if (params.alcanceRestringido) {
      const { usuarioId, departamentosIds, terminalId: termId } = params.alcanceRestringido;
      const scopeOr: any[] = [{ inspeccion: { inspectorId: usuarioId } }];
      if (departamentosIds && departamentosIds.length > 0) {
        scopeOr.push({ inspeccion: { departamentoAuditoriaId: { in: departamentosIds } } });
      }
      if (termId) {
        scopeOr.push({ inspeccion: { terminalId: termId } });
      }
      andConditions.push({ OR: scopeOr });
    }

    if (params.terminalId) {
      (where.inspeccion as any).terminalId = params.terminalId;
      (where.inspeccion as any).procedencia = "WEB";
      if (!params.soloEliminados) {
        (where.inspeccion as any).eliminadoEn = null;
      }
    }

    if (params.soloExternos) {
      const contextoExternos = await this.resolverContextoEquivalenciasExternos();
      andConditions.push(construirWhereExternosConEquivalencia(contextoExternos));
    }

    // 3. Filtro temporal con intervalos semiabiertos [inicioUtc, finUtc) en America/Mexico_City
    const { periodoEfectivo, inicioUtc, finUtc } = this.resolverFiltroTemporalUtc(params);
    if (inicioUtc || finUtc) {
      (where.inspeccion as any).fechaInspeccion = {
        ...(inicioUtc ? { gte: inicioUtc } : {}),
        ...(finUtc ? { lt: finUtc } : {}),
      };
    }

    // 4. Búsqueda por prefijos (#N WEB, H-N LEGACY, id:N solo SUPER_ADMIN) o búsqueda general
    if (params.busqueda) {
      const q = params.busqueda.trim();
      const matchIdInterno = q.match(/^id\s*:\s*(\d+)$/i);
      const matchConsecutivoWeb = q.match(/^#(\d+)$/);
      const matchHistoricoLegacy = q.match(/^H-(\d+)$/i);

      if (matchIdInterno) {
        if (params.esSuperAdmin === true) {
          const idBuscado = Number(matchIdInterno[1]);
          andConditions.push({
            OR: [{ id: idBuscado }, { inspeccionId: idBuscado }],
          });
        } else {
          // Seguridad: roles no-SUPER_ADMIN no pueden buscar ni inferir IDs internos de BD
          andConditions.push({ id: -1 });
        }
      } else if (matchConsecutivoWeb) {
        const consecutivoNum = Number(matchConsecutivoWeb[1]);
        andConditions.push({
          consecutivoTerminal: consecutivoNum,
          inspeccion: { procedencia: "WEB" },
        });
      } else if (matchHistoricoLegacy) {
        const noOrigStr = matchHistoricoLegacy[1];
        andConditions.push({
          inspeccion: { procedencia: "LEGACY" },
          historicoOrigen: { noOriginal: noOrigStr },
        });
      } else {
        const qNum = parseInt(q, 10);
        const esEnteroPuro = /^\d+$/.test(q) && qNum > 0;
        const orConditions: any[] = [
          {
            inspeccion: {
              lote: {
                OR: [
                  { lote: { contains: q } },
                  { modelo: { contains: q } },
                  { lista: { contains: q } },
                  { cliente: { contains: q } },
                ],
              },
            },
          },
          {
            inspeccion: {
              modeloTexto: { contains: q },
            },
          },
          {
            inspeccion: {
              inspectorTexto: { contains: q },
            },
          },
          {
            defecto: {
              defecto: { contains: q },
            },
          },
        ];

        if (!isNaN(qNum)) {
          orConditions.push({
            defecto: {
              clave: qNum,
            },
          });
        }
        if (esEnteroPuro) {
          orConditions.push({
            consecutivoTerminal: qNum,
            inspeccion: { procedencia: "WEB" },
          });
        }

        andConditions.push({ OR: orConditions });
      }
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    if (params.lote) {
      (where.inspeccion as any).lote = {
        lote: { contains: params.lote.trim() },
      };
    }

    if (params.defectoClave) {
      where.defecto = { ...((where.defecto as any) || {}), clave: params.defectoClave };
    }

    return { where, periodo: periodoEfectivo };
  }

  private readonly includeDetalleFila = {
    inspeccion: {
      include: {
        lote: true,
        inspector: {
          select: { id: true, usuario: true, nombre: true },
        },
        departamentoAuditoria: {
          select: { id: true, codigo: true, nombre: true, numeroLineas: true },
        },
        linea: {
          select: { id: true, codigo: true, nombre: true },
        },
        terminal: {
          select: {
            id: true,
            nombre: true,
            departamentos: {
              where: { activo: true },
              select: { departamentoId: true },
            },
          },
        },
      },
    },
    defecto: {
      select: { id: true, clave: true, defecto: true, clasificacion: true },
    },
    departamentoResponsable: {
      select: { id: true, codigo: true, nombre: true, numeroLineas: true },
    },
    historicoOrigen: {
      select: { archivoOrigen: true, anioOrigen: true, noOriginal: true },
    },
  } as const;

  private async mapearDetallesAFilas(
    detalles: any[],
    opts?: { esSuperAdmin?: boolean }
  ) {
    const esSuperAdmin = opts?.esSuperAdmin === true;
    const eliminadoresIds = Array.from(
      new Set(
        detalles
          .map((d) => d.eliminadoPor)
          .filter((id): id is number => typeof id === "number" && id > 0)
      )
    );

    const usuariosEliminadores =
      eliminadoresIds.length > 0
        ? await prisma.usuario.findMany({
            where: { id: { in: eliminadoresIds } },
            select: { id: true, usuario: true, nombre: true },
          })
        : [];

    const mapEliminadores = new Map(
      usuariosEliminadores.map((u) => [u.id, u.nombre || u.usuario])
    );

    // Mapa dinámico departamentoId -> nombre de terminal multidepartamento (para registros legacy o históricos)
    const mapDeptoATerminalMulti = new Map<number, string>();
    if (detalles.length > 0) {
      const terminalesActivas = await prisma.terminal.findMany({
        where: { estado: "ACTIVO" },
        select: {
          nombre: true,
          departamentos: {
            where: { activo: true },
            select: { departamentoId: true },
          },
        },
      });
      for (const term of terminalesActivas) {
        if (term.departamentos.length >= 2) {
          for (const td of term.departamentos) {
            mapDeptoATerminalMulti.set(td.departamentoId, term.nombre);
          }
        }
      }
    }

    return detalles.map((d) => {
      const deptoAuditoriaNombre = d.inspeccion.departamentoAuditoria.nombre;
      const defDeptoNombre = d.departamentoResponsable.nombre;
      const terminalNombre =
        d.inspeccion.terminalTexto ?? d.inspeccion.terminal?.nombre ?? null;
      const esTerminalMulti =
        (Array.isArray(d.inspeccion.terminal?.departamentos) &&
          d.inspeccion.terminal.departamentos.length >= 2) ||
        (Array.isArray(d.inspeccion.departamentosTerminalSnapshot) &&
          d.inspeccion.departamentosTerminalSnapshot.length >= 2);
      const terminalMultiDeptoNombre =
        d.inspeccion.terminalId == null
          ? mapDeptoATerminalMulti.get(d.inspeccion.departamentoAuditoriaId)
          : undefined;
      const lugarDeteccion =
        (esTerminalMulti && terminalNombre) ||
        terminalMultiDeptoNombre ||
        d.lugarDeteccionTexto ||
        d.inspeccion.lugarDeteccionTexto ||
        deptoAuditoriaNombre;
      const esDeptoExterno =
        typeof d.esDeptoExterno === "boolean"
          ? d.esDeptoExterno
          : d.defDeptoId !== d.inspeccion.departamentoAuditoriaId;
      const nomenclatura =
        d.nomenclaturaTexto ??
        construirNomenclaturaDefecto(defDeptoNombre, lugarDeteccion);

      const auditNumeroLineas = (d.inspeccion.departamentoAuditoria as any)?.numeroLineas ?? 1;
      const respNumeroLineas = (d.departamentoResponsable as any)?.numeroLineas ?? 1;
      const tieneMasDeUnaLinea = auditNumeroLineas > 1 || respNumeroLineas > 1;
      const esDfAdoAdorno =
        d.inspeccion.procedencia === "LEGACY" &&
        d.inspeccion.departamentoAuditoria?.codigo?.toUpperCase() === "ADORNO" &&
        d.historicoOrigen?.archivoOrigen === "Df_Ado.txt";
      const respEsAcabado =
        d.departamentoResponsable?.codigo?.toUpperCase() === "ACABADO";

      let lineaValor: string;
      if (esDfAdoAdorno && respEsAcabado) {
        lineaValor = d.lineaResponsableTexto ?? "";
      } else if (esDfAdoAdorno) {
        lineaValor = d.inspeccion.lineaTexto ?? "";
      } else {
        lineaValor = tieneMasDeUnaLinea
          ? (d.inspeccion.lineaTexto || d.inspeccion.linea?.nombre || "L1")
          : "";
      }

      const noOriginalRaw = d.historicoOrigen?.noOriginal?.trim() || null;
      const esLegacy = d.inspeccion.procedencia === "LEGACY";
      const noOriginalLegacy = esLegacy ? noOriginalRaw : null;
      const noOriginalLegacyEsNumerico = Boolean(
        noOriginalLegacy && /^\d+$/.test(noOriginalLegacy)
      );

      const filaBase: {
        id?: number;
        inspeccionId?: number;
        ref: string;
        consecutivoTerminal: number | null;
        serieConsecutivo: string | null;
        noOriginalLegacy: string | null;
        noOriginalLegacyEsNumerico: boolean;
        archivoOrigenLegacy: string | null;
        anioOrigenLegacy: number | null;
        folio: string;
        departamentoAuditoria: string;
        departamentoAuditoriaCodigo: string;
        procedencia: string;
        fecha: Date;
        lista: string;
        lote: string;
        linea: string;
        lineaCaptura: string | null;
        lineaResponsable: string | null;
        modelo: string;
        descripcion: string | null;
        horma: string;
        cliente: string;
        cantidadLote: number;
        defDepto: string;
        defectoId: number;
        defectoClave: number;
        defectoNombre: string;
        clasificacion: string;
        paresDefectuosos: number;
        notas: string | null;
        inspectorId: number;
        usuario: string;
        terminal: string | null;
        terminalId: number | null;
        lugarDeteccion: string;
        esDeptoExterno: boolean;
        nomenclatura: string;
        departamentosTerminalSnapshot: unknown;
        eliminadoEn: Date | null;
        eliminadoPor: number | null;
        eliminadoPorNombre: string | null;
        eliminadoMotivo: string | null;
      } = {
        ref: d.codigoPublico as string,
        consecutivoTerminal: d.consecutivoTerminal ?? null,
        serieConsecutivo: d.serieConsecutivo ?? null,
        noOriginalLegacy,
        noOriginalLegacyEsNumerico,
        archivoOrigenLegacy: esLegacy ? (d.historicoOrigen?.archivoOrigen ?? null) : null,
        anioOrigenLegacy: esLegacy ? (d.historicoOrigen?.anioOrigen ?? null) : null,
        folio: d.inspeccion.folio,
        departamentoAuditoria: deptoAuditoriaNombre,
        departamentoAuditoriaCodigo: d.inspeccion.departamentoAuditoria.codigo,
        procedencia: d.inspeccion.procedencia,
        fecha: d.inspeccion.fechaInspeccion,
        lista: d.inspeccion.lote?.lista ?? "",
        lote: d.inspeccion.lote?.lote ?? "",
        linea: lineaValor,
        lineaCaptura: d.inspeccion.lineaTexto ?? null,
        lineaResponsable: d.lineaResponsableTexto ?? null,
        modelo: d.inspeccion.lote?.modelo ?? d.inspeccion.modeloTexto ?? "",
        descripcion: d.inspeccion.lote?.descripcion ?? null,
        horma: d.inspeccion.horma || d.inspeccion.lote?.horma || "",
        cliente: d.inspeccion.lote?.cliente ?? "",
        cantidadLote: d.inspeccion.lote ? Number(d.inspeccion.lote.cantidad) : 0,
        defDepto: defDeptoNombre,
        defectoId: d.defecto.id,
        defectoClave: d.defecto.clave,
        defectoNombre: d.defecto.defecto,
        clasificacion: d.defecto.clasificacion,
        paresDefectuosos: d.paresDefectuosos,
        notas: d.notas,
        inspectorId: d.inspeccion.inspectorId,
        usuario:
          d.inspeccion.inspectorTexto ||
          d.inspeccion.inspector.nombre ||
          d.inspeccion.inspector.usuario,
        terminal: terminalNombre,
        terminalId: d.inspeccion.terminal?.id ?? d.inspeccion.terminalId ?? null,
        lugarDeteccion,
        esDeptoExterno,
        nomenclatura,
        departamentosTerminalSnapshot:
          d.inspeccion.departamentosTerminalSnapshot ?? null,
        eliminadoEn: d.eliminadoEn,
        eliminadoPor: d.eliminadoPor,
        eliminadoPorNombre: d.eliminadoPor
          ? mapEliminadores.get(d.eliminadoPor) || `Usuario #${d.eliminadoPor}`
          : null,
        eliminadoMotivo: d.eliminadoMotivo,
      };

      if (esSuperAdmin) {
        return {
          id: d.id as number,
          inspeccionId: d.inspeccionId as number,
          ...filaBase,
        };
      }

      return filaBase;
    });
  }

  /**
   * Consulta a nivel de cada defecto registrado (fila unitaria como en el sistema original).
   * Soporta modalidades: 'hoy', 'ultimos', 'todos', 'anio', 'mes', 'semana', 'dia', 'rango'.
   * Distingue explícitamente entre `total` / `totalDefectos` (incidencias) y `totalInspecciones` (sesiones de lote).
   */
  async getFilasInspeccion(params: GetInspeccionesParams) {
    const { where, periodo } = await this.construirWhereFilasInspeccion(params);

    const esUltimos = !params.soloEliminados && periodo === "ultimos";
    const take = esUltimos ? 30 : params.limit;
    const skip = esUltimos ? 0 : (params.page - 1) * take;

    const [detalles, total, totalInspeccionesCount, paresAgg] = await Promise.all([
      prisma.inspeccionDetalle.findMany({
        where,
        skip,
        take,
        orderBy: [
          { inspeccion: { fechaInspeccion: "desc" } },
          { id: "desc" },
        ],
        include: this.includeDetalleFila,
      }),
      prisma.inspeccionDetalle.count({ where }),
      esUltimos
        ? Promise.resolve(0)
        : prisma.inspeccionCabecera.count({
            where: {
              detalles: { some: where },
            },
          }),
      esUltimos
        ? Promise.resolve(null)
        : prisma.inspeccionDetalle.aggregate({
            where,
            _sum: { paresDefectuosos: true },
          }),
    ]);

    const items = await this.mapearDetallesAFilas(detalles, { esSuperAdmin: params.esSuperAdmin });
    const effectiveTotal = esUltimos ? Math.min(30, total) : total;
    const effectiveTotalInspecciones = esUltimos
      ? new Set(detalles.map((d) => d.inspeccionId)).size
      : totalInspeccionesCount;
    const effectiveTotalPares = esUltimos
      ? items.reduce((acc, i) => acc + (i.paresDefectuosos || 0), 0)
      : Number(paresAgg?._sum.paresDefectuosos ?? 0);

    return {
      items,
      total: effectiveTotal,
      totalDefectos: effectiveTotal,
      totalInspecciones: effectiveTotalInspecciones,
      totalPares: effectiveTotalPares,
      periodo,
      page: esUltimos ? 1 : params.page,
      limit: take,
      totalPages: esUltimos ? 1 : Math.ceil(total / take) || 1,
    };
  }

  /**
   * Obtiene la totalidad o lotes paginados seguros de los registros de defectos correspondientes a los filtros
   * mediante lectura por páginas o lotes internos (sin truncamiento silencioso), garantizando
   * correspondencia 1:1 entre la consulta y la exportación y protegiendo la memoria del servidor.
   */
  async exportarFilasInspeccion(params: ExportarFilasInspeccionParams) {
    const { where, periodo } = await this.construirWhereFilasInspeccion(params);
    const esUltimos = !params.soloEliminados && periodo === "ultimos";

    if (esUltimos) {
      const detalles = await prisma.inspeccionDetalle.findMany({
        where,
        take: 30,
        skip: 0,
        orderBy: [
          { inspeccion: { fechaInspeccion: "desc" } },
          { id: "desc" },
        ],
        include: this.includeDetalleFila,
      });
      const items = await this.mapearDetallesAFilas(detalles, { esSuperAdmin: params.esSuperAdmin });
      const totalInspecciones = new Set(detalles.map((d) => d.inspeccionId)).size;
      const totalParesDefectuosos = items.reduce((acc, i) => acc + i.paresDefectuosos, 0);
      return {
        items,
        total: items.length,
        totalDefectos: items.length,
        totalInspecciones,
        totalParesDefectuosos,
        periodo,
        page: 1,
        limit: 30,
        totalPages: 1,
      };
    }

    // Modo paginado seguro para exportaciones masivas con barra de progreso
    if (params.page !== undefined) {
      const page = Math.max(1, params.page);
      const limit = Math.min(10000, Math.max(1, params.limit || 2500));
      const skip = (page - 1) * limit;

      const [detalles, totalDefectos] = await Promise.all([
        prisma.inspeccionDetalle.findMany({
          where,
          skip,
          take: limit,
          orderBy: [
            { inspeccion: { fechaInspeccion: "desc" } },
            { id: "desc" },
          ],
          include: this.includeDetalleFila,
        }),
        prisma.inspeccionDetalle.count({ where }),
      ]);

      const items = await this.mapearDetallesAFilas(detalles, { esSuperAdmin: params.esSuperAdmin });
      const totalPages = Math.ceil(totalDefectos / limit) || 1;
      const totalInspecciones = new Set(detalles.map((d) => d.inspeccionId)).size;
      const totalParesDefectuosos = items.reduce((acc, i) => acc + i.paresDefectuosos, 0);

      return {
        items,
        total: totalDefectos,
        totalDefectos,
        totalInspecciones,
        totalParesDefectuosos,
        page,
        limit,
        totalPages,
        periodo,
      };
    }

    const BATCH_SIZE = 2500;
    const todosDetalles: any[] = [];
    let offset = 0;

    while (true) {
      const lote = await prisma.inspeccionDetalle.findMany({
        where,
        skip: offset,
        take: BATCH_SIZE,
        orderBy: [
          { inspeccion: { fechaInspeccion: "desc" } },
          { id: "desc" },
        ],
        include: this.includeDetalleFila,
      });

      if (lote.length === 0) break;
      todosDetalles.push(...lote);
      if (lote.length < BATCH_SIZE) break;
      offset += BATCH_SIZE;
    }

    const items = await this.mapearDetallesAFilas(todosDetalles, { esSuperAdmin: params.esSuperAdmin });
    const totalInspecciones = new Set(todosDetalles.map((d) => d.inspeccionId)).size;
    const totalParesDefectuosos = items.reduce((acc, i) => acc + i.paresDefectuosos, 0);

    return {
      items,
      total: items.length,
      totalDefectos: items.length,
      totalInspecciones,
      totalParesDefectuosos,
      periodo,
      page: 1,
      limit: items.length,
      totalPages: 1,
    };
  }

  /**
   * Obtiene los periodos disponibles con registros reales en la base de datos (sin periodos vacíos ni futuros),
   * respetando el alcance departamental, permisos y filtros de borrado lógico.
   *
   * Todas las agrupaciones temporales se evalúan en la zona horaria operativa `America/Mexico_City` (UTC-6)
   * y las semanas se identifican conjuntamente mediante Año ISO + Semana ISO (`YEARWEEK(..., 3)`).
   */
  async getPeriodosDisponibles(params: GetPeriodosDisponiblesParams = {}) {
    this.validarAlcanceDepartamental(params);

    const partesHoy = getPartesFechaMexico();
    const hoyStr = partesHoy.fechaStr;
    const isoHoy = getIsoYearAndWeek(hoyStr);
    const { finUtc: finHoyUtc } = getRangoDiaUtc(hoyStr);

    const conditions: Prisma.Sql[] = [];

    if (params.soloEliminados) {
      conditions.push(Prisma.sql`d.eliminado_en IS NOT NULL`);
    } else {
      conditions.push(Prisma.sql`d.eliminado_en IS NULL AND c.eliminado_en IS NULL`);
    }

    // Regla crítica: nunca considerar registros con fechas futuras (fecha_inspeccion se guarda en UTC)
    const ahoraUtc = new Date();
    conditions.push(Prisma.sql`c.fecha_inspeccion < ${finHoyUtc} AND c.fecha_inspeccion <= ${ahoraUtc}`);

    // Alcance departamental del usuario
    if (params.departamentosPermitidosIds && params.departamentosPermitidosIds.length > 0) {
      const idsSql = Prisma.join(params.departamentosPermitidosIds);
      conditions.push(
        Prisma.sql`(c.departamento_auditoria_id IN (${idsSql}) OR d.def_depto_id IN (${idsSql}))`
      );
    }

    if (params.departamentosIds && params.departamentosIds.length > 0) {
      const idsSql = Prisma.join(params.departamentosIds);
      conditions.push(
        Prisma.sql`d.def_depto_id IN (${idsSql})`
      );
    } else if (params.departamentoId) {
      conditions.push(
        Prisma.sql`d.def_depto_id = ${params.departamentoId}`
      );
    }

    if (params.departamentoAuditoriaId) {
      conditions.push(Prisma.sql`c.departamento_auditoria_id = ${params.departamentoAuditoriaId}`);
    }
    if (params.departamentoResponsableId) {
      conditions.push(Prisma.sql`d.def_depto_id = ${params.departamentoResponsableId}`);
    }

    if (params.inspectorId) {
      conditions.push(Prisma.sql`c.inspector_id = ${params.inspectorId}`);
    } else if (params.alcanceRestringido) {
      const { usuarioId, departamentosIds, terminalId: termId } = params.alcanceRestringido;
      const scopeParts: Prisma.Sql[] = [Prisma.sql`c.inspector_id = ${usuarioId}`];
      if (departamentosIds && departamentosIds.length > 0) {
        scopeParts.push(
          Prisma.sql`c.departamento_auditoria_id IN (${Prisma.join(departamentosIds)})`
        );
      }
      if (termId) {
        scopeParts.push(Prisma.sql`c.terminal_id = ${termId}`);
      }
      conditions.push(Prisma.sql`(${Prisma.join(scopeParts, " OR ")})`);
    }

    if (params.terminalId) {
      conditions.push(Prisma.sql`c.terminal_id = ${params.terminalId}`);
    }

    if (params.lineaId) {
      conditions.push(Prisma.sql`c.linea_id = ${params.lineaId}`);
    }

    let requiereJoinDefecto = false;
    let requiereJoinLote = false;
    let requiereJoinLineaDfAdo = false;

    if (params.lineaTexto) {
      if (params.departamentoAuditoriaId) {
        conditions.push(Prisma.sql`c.linea_texto = ${params.lineaTexto}`);
      } else {
        requiereJoinLineaDfAdo = true;
        conditions.push(
          Prisma.sql`(
            CASE
              WHEN c.procedencia = 'LEGACY'
                AND da_lin.codigo = 'ADORNO'
                AND dr_lin.codigo = 'ACABADO'
                AND oho_lin.archivo_origen = 'Df_Ado.txt'
                THEN d.linea_responsable_texto
              ELSE c.linea_texto
            END = ${params.lineaTexto}
          )`
        );
      }
    }

    if (params.clasificacion) {
      requiereJoinDefecto = true;
      conditions.push(Prisma.sql`def.clasificacion = ${params.clasificacion}`);
    }

    if (params.defectoClave) {
      requiereJoinDefecto = true;
      conditions.push(Prisma.sql`def.clave = ${params.defectoClave}`);
    }

    if (params.lote) {
      requiereJoinLote = true;
      const likeLote = `%${params.lote.trim()}%`;
      conditions.push(Prisma.sql`l.lote LIKE ${likeLote}`);
    }

    if (params.busqueda) {
      requiereJoinDefecto = true;
      requiereJoinLote = true;
      const q = params.busqueda.trim();
      const likeQ = `%${q}%`;
      const qNum = parseInt(q, 10);
      if (!isNaN(qNum)) {
        conditions.push(
          Prisma.sql`(l.lote LIKE ${likeQ} OR l.modelo LIKE ${likeQ} OR c.modelo_texto LIKE ${likeQ} OR c.inspector_texto LIKE ${likeQ} OR l.lista LIKE ${likeQ} OR l.cliente LIKE ${likeQ} OR def.defecto LIKE ${likeQ} OR def.clave = ${qNum})`
        );
      } else {
        conditions.push(
          Prisma.sql`(l.lote LIKE ${likeQ} OR l.modelo LIKE ${likeQ} OR c.modelo_texto LIKE ${likeQ} OR c.inspector_texto LIKE ${likeQ} OR l.lista LIKE ${likeQ} OR l.cliente LIKE ${likeQ} OR def.defecto LIKE ${likeQ})`
        );
      }
    }

    const joinsSql = Prisma.sql`
      ${requiereJoinDefecto ? Prisma.sql`INNER JOIN defectos def ON def.id = d.defecto_id` : Prisma.empty}
      ${requiereJoinLote ? Prisma.sql`LEFT JOIN produccion_lotes l ON l.id = c.lote_id` : Prisma.empty}
      ${
        requiereJoinLineaDfAdo
          ? Prisma.sql`
            INNER JOIN departamentos da_lin ON da_lin.id = c.departamento_auditoria_id
            INNER JOIN departamentos dr_lin ON dr_lin.id = d.def_depto_id
            LEFT JOIN inspecciones_historicas_origen oho_lin ON oho_lin.id = d.historico_origen_id
          `
          : Prisma.empty
      }
    `;

    const whereSql = Prisma.join(conditions, " AND ");

    // 1. Consulta agrupada de años civiles, años ISO y rango global con registros reales
    const resumenAniosRows = await prisma.$queryRaw<
      Array<{
        anioCivil: number | bigint;
        anioIso: number | bigint;
        fechaMin: string | null;
        fechaMax: string | null;
        totalDefectos: bigint;
        totalInspecciones: bigint;
      }>
    >(Prisma.sql`
      SELECT
        YEAR(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR)) AS anioCivil,
        FLOOR(YEARWEEK(DATE_SUB(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR), INTERVAL 2 DAY), 3) / 100) AS anioIso,
        MIN(DATE_FORMAT(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR), '%Y-%m-%d')) AS fechaMin,
        MAX(DATE_FORMAT(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR), '%Y-%m-%d')) AS fechaMax,
        COUNT(d.id) AS totalDefectos,
        COUNT(DISTINCT c.id) AS totalInspecciones
      FROM inspecciones_detalle d
      INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
      ${joinsSql}
      WHERE ${whereSql}
      GROUP BY anioCivil, anioIso
      ORDER BY anioCivil DESC, anioIso DESC
    `);

    const mapAniosCiviles = new Map<number, { anio: number; totalDefectos: number; totalInspecciones: number }>();
    const mapAniosIso = new Map<number, { anioIso: number; totalDefectos: number; totalInspecciones: number }>();
    let fechaMinima: string | null = null;
    let fechaMaxima: string | null = null;

    for (const r of resumenAniosRows) {
      const defCount = Number(r.totalDefectos);
      const inspCount = Number(r.totalInspecciones);
      if (defCount <= 0) continue;

      const aCivil = Number(r.anioCivil);
      const aIso = Number(r.anioIso);

      if (aCivil <= partesHoy.anio) {
        const prev = mapAniosCiviles.get(aCivil) || { anio: aCivil, totalDefectos: 0, totalInspecciones: 0 };
        prev.totalDefectos += defCount;
        prev.totalInspecciones += inspCount;
        mapAniosCiviles.set(aCivil, prev);
      }

      if (aIso <= isoHoy.anioIso) {
        const prevIso = mapAniosIso.get(aIso) || { anioIso: aIso, totalDefectos: 0, totalInspecciones: 0 };
        prevIso.totalDefectos += defCount;
        prevIso.totalInspecciones += inspCount;
        mapAniosIso.set(aIso, prevIso);
      }

      if (r.fechaMin && (!fechaMinima || r.fechaMin < fechaMinima)) {
        fechaMinima = r.fechaMin;
      }
      if (r.fechaMax) {
        const maxCapped = r.fechaMax > hoyStr ? hoyStr : r.fechaMax;
        if (!fechaMaxima || maxCapped > fechaMaxima) {
          fechaMaxima = maxCapped;
        }
      }
    }

    const anios = Array.from(mapAniosCiviles.values()).sort((a, b) => b.anio - a.anio);
    const aniosIso = Array.from(mapAniosIso.values()).sort((a, b) => b.anioIso - a.anioIso);

    const anioSeleccionado =
      params.anio !== undefined ? params.anio : anios[0]?.anio ?? null;
    const anioIsoSeleccionado =
      params.anioIso !== undefined
        ? params.anioIso
        : params.anio !== undefined
        ? params.anio
        : aniosIso[0]?.anioIso ?? null;

    // 2. Consultar en paralelo los meses de `anioSeleccionado` y las semanas ISO de `anioIsoSeleccionado`
    const promesaMeses =
      anioSeleccionado !== null && mapAniosCiviles.has(anioSeleccionado)
        ? (async () => {
            const { inicioUtc, finUtc } = getRangoAnioUtc(anioSeleccionado);
            const rows = await prisma.$queryRaw<
              Array<{ mes: number | bigint; totalDefectos: bigint; totalInspecciones: bigint }>
            >(Prisma.sql`
              SELECT
                MONTH(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR)) AS mes,
                COUNT(d.id) AS totalDefectos,
                COUNT(DISTINCT c.id) AS totalInspecciones
              FROM inspecciones_detalle d
              INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
              ${joinsSql}
              WHERE ${whereSql}
                AND c.fecha_inspeccion >= ${inicioUtc}
                AND c.fecha_inspeccion < ${finUtc}
              GROUP BY mes
              ORDER BY mes DESC
            `);

            return rows
              .map((r) => {
                const mesNum = Number(r.mes);
                const totalDefectos = Number(r.totalDefectos);
                const totalInspecciones = Number(r.totalInspecciones);
                const nombre = NOMBRES_MESES_ES[mesNum] || `Mes ${mesNum}`;
                return {
                  mes: mesNum,
                  anio: anioSeleccionado,
                  nombre,
                  label: `${nombre} ${anioSeleccionado}`,
                  totalDefectos,
                  totalInspecciones,
                };
              })
              .filter(
                (m) =>
                  m.totalDefectos > 0 &&
                  !(anioSeleccionado === partesHoy.anio && m.mes > partesHoy.mes)
              );
          })()
        : Promise.resolve([]);

    const promesaSemanas =
      anioIsoSeleccionado !== null && mapAniosIso.has(anioIsoSeleccionado)
        ? (async () => {
            const { inicioUtc, finUtc } = getRangoAnioIsoCompletoUtc(anioIsoSeleccionado);
            const rows = await prisma.$queryRaw<
              Array<{ yearWeekIso: number | bigint; totalDefectos: bigint; totalInspecciones: bigint }>
            >(Prisma.sql`
              SELECT
                YEARWEEK(DATE_SUB(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR), INTERVAL 2 DAY), 3) AS yearWeekIso,
                COUNT(d.id) AS totalDefectos,
                COUNT(DISTINCT c.id) AS totalInspecciones
              FROM inspecciones_detalle d
              INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
              ${joinsSql}
              WHERE ${whereSql}
                AND c.fecha_inspeccion >= ${inicioUtc}
                AND c.fecha_inspeccion < ${finUtc}
              GROUP BY yearWeekIso
              ORDER BY yearWeekIso DESC
            `);

            return rows
              .map((r) => {
                const yw = Number(r.yearWeekIso);
                const aIso = Math.floor(yw / 100);
                const semIso = yw % 100;
                const totalDefectos = Number(r.totalDefectos);
                const totalInspecciones = Number(r.totalInspecciones);
                if (aIso !== anioIsoSeleccionado || totalDefectos <= 0) return null;

                const info = getRangoSemanaIsoUtc(aIso, semIso);
                // No mostrar semanas futuras
                if (info.fechaInicio > hoyStr) return null;

                return {
                  anioIso: aIso,
                  semana: semIso,
                  codigo: info.codigo,
                  fechaInicio: info.fechaInicio,
                  fechaFin: info.fechaFin,
                  label: info.label,
                  etiqueta: info.label,
                  totalDefectos,
                  totalInspecciones,
                };
              })
              .filter((s): s is NonNullable<typeof s> => s !== null);
          })()
        : Promise.resolve([]);

    const [meses, semanas] = await Promise.all([promesaMeses, promesaSemanas]);

    // 3. Consultar días disponibles para `(anioSeleccionado, mesSeleccionado)`
    const mesSeleccionado =
      params.mes !== undefined ? params.mes : meses[0]?.mes ?? null;

    const dias =
      anioSeleccionado !== null &&
      mesSeleccionado !== null &&
      meses.some((m) => m.mes === mesSeleccionado)
        ? await (async () => {
            const { inicioUtc, finUtc } = getRangoMesUtc(anioSeleccionado, mesSeleccionado);
            const rows = await prisma.$queryRaw<
              Array<{ fecha: string; totalDefectos: bigint; totalInspecciones: bigint }>
            >(Prisma.sql`
              SELECT
                DATE_FORMAT(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR), '%Y-%m-%d') AS fecha,
                COUNT(d.id) AS totalDefectos,
                COUNT(DISTINCT c.id) AS totalInspecciones
              FROM inspecciones_detalle d
              INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
              ${joinsSql}
              WHERE ${whereSql}
                AND c.fecha_inspeccion >= ${inicioUtc}
                AND c.fecha_inspeccion < ${finUtc}
              GROUP BY fecha
              ORDER BY fecha DESC
            `);

            return rows
              .filter((r) => Boolean(r.fecha) && r.fecha <= hoyStr && Number(r.totalDefectos) > 0)
              .map((r) => ({
                ...formatearDiaDisponible(r.fecha),
                totalDefectos: Number(r.totalDefectos),
                totalInspecciones: Number(r.totalInspecciones),
              }));
          })()
        : [];

    return {
      anios,
      aniosIso,
      anioSeleccionado,
      anioIsoSeleccionado,
      mesSeleccionado,
      meses,
      semanas,
      dias,
      rangoTotal: {
        fechaMinima,
        fechaMaxima,
        hoy: hoyStr,
      },
    };
  }

  /**
   * Obtiene el catálogo de inspectores para los selectores de filtros:
   * - Exclusivamente cuentas con rol `INSPECTOR` y estado `ACTIVO`.
   * - Excluye `SUPER_ADMIN`, `ADMIN`, `COORD` y usuarios inactivos.
   * - Respeta el alcance departamental autorizado y el filtro opcional `departamentoId`.
   */
  async getInspectores(params: GetInspectoresParams = {}) {
    this.validarAlcanceDepartamental({
      departamentoId: params.departamentoId,
      departamentosPermitidosIds: params.departamentosPermitidosIds,
    });

    let deptosFiltroIds: number[] | undefined;
    if (params.departamentoId) {
      deptosFiltroIds = [params.departamentoId];
    } else if (params.departamentosPermitidosIds && params.departamentosPermitidosIds.length > 0) {
      deptosFiltroIds = params.departamentosPermitidosIds;
    }

    const usuarios = await prisma.usuario.findMany({
      where: {
        estado: "ACTIVO",
        rol: {
          codigo: { in: ["INSPECTOR", "INSPECTOR_ADMIN"] },
          estado: "ACTIVO",
        },
        ...(deptosFiltroIds
          ? {
              departamentos: {
                some: {
                  departamentoId: { in: deptosFiltroIds },
                  estado: "ACTIVO",
                  departamento: {
                    estado: "ACTIVO",
                    eliminadoEn: null,
                  },
                },
              },
            }
          : {}),
      },
      select: {
        id: true,
        nombre: true,
        usuario: true,
        estado: true,
        rol: {
          select: {
            id: true,
            codigo: true,
            nombre: true,
          },
        },
        departamentos: {
          where: {
            estado: "ACTIVO",
            departamento: {
              estado: "ACTIVO",
              eliminadoEn: null,
            },
          },
          select: {
            departamentoId: true,
            departamento: {
              select: {
                id: true,
                codigo: true,
                nombre: true,
              },
            },
          },
        },
      },
      orderBy: { nombre: "asc" },
    });

    return usuarios;
  }
}

export const inspeccionesService = new InspeccionesService();
