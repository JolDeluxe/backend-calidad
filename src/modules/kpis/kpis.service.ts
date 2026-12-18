import { Prisma } from "@prisma/client";
import { prisma } from "../../config/database";
import {
  esLineaBota,
  listarLineasNegocioActivas,
  resolverLineaActiva,
  type LineaNegocioInfo,
} from "../../utils/lineas.utils";
import {
  desplazarSemanaOperativa,
  resolverSemanaObjetivoJunta,
  validarYObtenerSemanaOperativa,
} from "../datos-g/services/datos-g-calendario.utils";
import {
  resolverConfiguracionDepartamentosEnSemana,
  resolverMetaGeneralEnSemana,
} from "../datos-g/services/datos-g-config.utils";
import { resolverAgrupacionesKpi } from "./kpis-agrupaciones.config";
import { resolverPeriodoKpis, type PeriodoKpis } from "./kpis-periodo.utils";
import {
  adornoSyncSchedulerService,
  GLOBAL_ADORNO_LOCK_KEY,
} from "../inspecciones/services/adorno-sync-scheduler.service";
import {
  ARCHIVOS_PRODUCCION_LEGACY,
  legacyIncrementalSyncService,
} from "../inspecciones/services/legacy-incremental-sync.service";
import { legacySyncSchedulerService } from "../inspecciones/services/legacy-sync-scheduler.service";

export interface KpiTopDefectoItem {
  clave: number;
  defecto: string;
  clasificacion: string;
  totalPares: number;
}

export interface KpiTopDefectoApiladoItem {
  clave: number;
  defecto: string;
  totalPares: number;
  desglosePorArea: Record<string, number>;
}

export interface KpiDesgloseCapturaItem {
  departamentoAuditorId: number;
  departamentoAuditor: string;
  cantidad: number;
  porcentaje: number;
}

export interface KpiTendenciaPunto {
  anioIso: number;
  semanaIso: number;
  yearWeek: number;
  defectos: number;
  produccion: number;
  porcentaje: number;
}

export interface KpiFichaDepartamento {
  fichaId: string;
  departamentoId: number | null;
  codigo: string;
  nombre: string;
  lineaCodigo: string | null;
  esAcabadoPorLinea: boolean;
  esAgrupacion?: boolean;
  integrantesIds?: number[];
  mostrarIndiceDefectos?: boolean;
  mostrarTendenciaSemanal?: boolean;
  mostrarEficiencia?: boolean;
  kpis: {
    semana: number;
    anio: number;
    defectosTotales: number;
    produccionLograda: number;
    indiceDefectosPct: number;
    metaDefectoPct: number | null;
  };
  desgloseCaptura: KpiDesgloseCapturaItem[];
  eficienciaInspector: {
    defectosEnOtrasAreas: number;
    devoluciones: number;
    porcentajeEficiencia: number;
  };
  topDefectosSemana: KpiTopDefectoItem[];
  topDefectosApilados: KpiTopDefectoApiladoItem[];
  tendenciaSemanal: KpiTendenciaPunto[];
  top10Anual: KpiTopDefectoItem[];
}

export interface KpiTopCorteAdornoItem {
  defectoId: number;
  clave: number;
  nombre: string;
  departamentoId: number;
  departamentoCodigo: string;
  departamentoNombre: string;
  pares: number;
  porcentaje: number;
}

export interface KpisReporteResponse {
  linea?: LineaNegocioInfo;
  lineasNegocioDisponibles?: LineaNegocioInfo[];
  periodo?: PeriodoKpis;
  periodoDetalle?: {
    periodo: PeriodoKpis;
    anio?: number;
    mes?: number;
    fechaInicio: string;
    fechaFin: string;
    label: string;
    labelCorto: string;
  };
  semana: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    label: string;
  };
  ultimaConcluida: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
  };
  aniosDisponibles: number[];
  lineasDisponibles: Array<{ id: number; codigo: string; nombre: string }>;
  departamentosCatalogo: Array<{ id: number; codigo: string; nombre: string }>;
  resumenPlanta: {
    defectosTotales: number;
    produccionTotal: number;
    indiceGeneralPct: number;
    metaGeneralPct: number;
  };
  tendenciaGeneralPlanta: KpiTendenciaPunto[];
  tendenciaCsc: KpiTendenciaPunto[];
  top10CorteAdorno: KpiTopCorteAdornoItem[];
  fichas: KpiFichaDepartamento[];
}

interface SemanaAggRow {
  defDeptoId: number;
  audDeptoId: number;
  defectoId: number;
  lineaTexto: string | null;
  totalPares: bigint | number;
}

interface TendenciaDiaRow {
  defDeptoId: number;
  lineaTexto: string | null;
  diaMex: string;
  totalPares: bigint | number;
}

interface AnualAggRow {
  defDeptoId: number;
  defectoId: number;
  lineaTexto: string | null;
  totalPares: bigint | number;
}

function normalizarLineaProd(txt: string | null | undefined): string | null {
  const clean = (txt || "").trim().toUpperCase();
  if (clean === "L1" || clean === "1") return "L1";
  if (clean === "L2" || clean === "2") return "L2";
  if (/^L\d+$/.test(clean)) return clean;
  return null;
}

export type ResultadoEstadoSync =
  | "EN_CURSO"
  | "EXITOSO"
  | "CON_ERRORES"
  | "DESCONOCIDO";

export interface EstadoSincronizacionArchivosResponse {
  enCurso: boolean;
  procesoActivo: boolean;
  finalizado: boolean;
  resultadoEstado: ResultadoEstadoSync;
  ejecucionId: string | null;
  completados: number;
  total: number;
  porcentaje: number;
  resumen: {
    totalInsertados: number;
    totalActualizados: number;
    cambiosArchivos: Array<{
      archivo: string;
      insertados: number;
      actualizados: number;
    }>;
  };
  detalle: {
    legacyCompletados: number;
    legacyTotal: number;
    adorno: "PENDIENTE" | "EN_PROCESO" | "EXITOSO" | "FALLIDO";
  };
  errores: string[];
}

interface RegistroEjecucionSync {
  ejecucionId: string;
  desde: Date;
  hasta: Date | null;
  archivosLegacy: string[];
  completadaEnFondo: boolean;
  errorFondo: string | null;
  snapshotFinal: EstadoSincronizacionArchivosResponse | null;
}

export class KpisService {
  private readonly ejecucionesSync = new Map<string, RegistroEjecucionSync>();
  private ejecucionActivaId: string | null = null;

  private limpiarEjecucionesAntiguas(): void {
    if (this.ejecucionesSync.size <= 30) return;
    const limite = Date.now() - 60 * 60 * 1000;
    for (const [id, reg] of this.ejecucionesSync.entries()) {
      if (id !== this.ejecucionActivaId && reg.desde.getTime() < limite) {
        this.ejecucionesSync.delete(id);
      }
    }
  }
  async obtenerKpisSemana(params: {
    periodo?: PeriodoKpis;
    anioIso?: number;
    semanaIso?: number;
    anio?: number;
    mes?: number;
    fechaDesde?: string;
    fechaHasta?: string;
    departamentoId?: number;
    lineaId?: number;
  }): Promise<KpisReporteResponse> {
    const periodoResuelto = resolverPeriodoKpis(params);
    const objetivo = periodoResuelto.semanaReferencia;
    const enCursoPlanta = periodoResuelto.enCursoPlanta;
    const [lineaActiva, lineasNegocioDisponibles] = await Promise.all([
      resolverLineaActiva(params.lineaId),
      listarLineasNegocioActivas(),
    ]);
    const esBota = esLineaBota(lineaActiva.codigo);

    const ventanaTendencia =
      periodoResuelto.periodo === "semana"
        ? Array.from({ length: 10 }, (_, idx) =>
            desplazarSemanaOperativa(objetivo.anioIso, objetivo.semanaIso, idx - 9)
          )
        : periodoResuelto.semanasSolapadas.length > 0
          ? periodoResuelto.semanasSolapadas.map((s) => s.info)
          : [objetivo];
    const yearWeeksConsulta = Array.from(
      new Set([
        ...ventanaTendencia.map((s) => s.yearWeek),
        ...periodoResuelto.semanasSolapadas.map((s) => s.yearWeek),
      ])
    );
    const inicioVentana = ventanaTendencia[0]!.inicioUtc;
    const inicioAnio = validarYObtenerSemanaOperativa(
      periodoResuelto.anioReferencia,
      1
    ).inicioUtc;
    const finObjetivo = periodoResuelto.finUtc;

    const [
      configs,
      deptosCatalogoDb,
      defectosCatalogoDb,
      produccionesVentana,
      calidadCscVentana,
      aniosProdDb,
      metaGeneralPct,
    ] = await Promise.all([
      resolverConfiguracionDepartamentosEnSemana(objetivo.yearWeek, lineaActiva.id),
      prisma.departamento.findMany({
        where: { estado: "ACTIVO", eliminadoEn: null },
        select: { id: true, codigo: true, nombre: true },
        orderBy: { id: "asc" },
      }),
      prisma.defecto.findMany({
        select: { id: true, clave: true, defecto: true, clasificacion: true },
      }),
      prisma.produccionSemanalDepartamento.findMany({
        where: {
          yearWeek: { in: yearWeeksConsulta },
        },
        select: {
          yearWeek: true,
          departamentoId: true,
          produccionPares: true,
          devolucionesPares: true,
        },
      }),
      esBota
        ? prisma.calidadCscSemanal.findMany({
            where: {
              yearWeek: { in: yearWeeksConsulta },
            },
            select: {
              yearWeek: true,
              totalRechazos: true,
              paresSinIncidencia: true,
            },
          })
        : Promise.resolve([]),
      prisma.produccionSemanalDepartamento.findMany({
        select: { anioIso: true },
        distinct: ["anioIso"],
      }),
      resolverMetaGeneralEnSemana(objetivo.yearWeek, lineaActiva.id),
    ]);

    const deptoIdsLinea = configs
      .map((c) => c.departamentoId)
      .filter((id): id is number => id !== null);

    const deptoAcabado = esBota
      ? deptosCatalogoDb.find((d) => d.codigo.toUpperCase().includes("ACABADO"))
      : undefined;
    const acabadoId = deptoAcabado?.id ?? -1;
    const deptoAdorno = esBota
      ? deptosCatalogoDb.find((d) => d.codigo.toUpperCase().includes("ADORNO"))
      : undefined;
    const adornoId = deptoAdorno?.id ?? -1;

    const [semanaAggRows, tendenciaDiaRows, anualAggRows, anualAcabadoRows] =
      deptoIdsLinea.length === 0
        ? [[], [], [], []]
        : await Promise.all([
            prisma.$queryRaw<SemanaAggRow[]>`
        SELECT
          t.defDeptoId,
          t.audDeptoId,
          t.defectoId,
          t.lineaTexto,
          CAST(SUM(t.paresDefectuosos) AS UNSIGNED) AS totalPares
        FROM (
          SELECT
            d.def_depto_id AS defDeptoId,
            c.departamento_auditoria_id AS audDeptoId,
            d.defecto_id AS defectoId,
            CASE
              WHEN c.procedencia = 'LEGACY'
                AND c.departamento_auditoria_id = ${adornoId}
                AND d.def_depto_id = ${acabadoId}
                AND oho.archivo_origen = 'Df_Ado.txt'
                THEN d.linea_responsable_texto
              ELSE c.linea_texto
            END AS lineaTexto,
            d.pares_defectuosos AS paresDefectuosos
          FROM inspecciones_detalle d
          INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
          LEFT JOIN inspecciones_historicas_origen oho ON oho.id = d.historico_origen_id
          WHERE d.eliminado_en IS NULL
            AND c.eliminado_en IS NULL
            AND d.def_depto_id IN (${Prisma.join(deptoIdsLinea)})
            AND c.fecha_inspeccion >= ${periodoResuelto.inicioUtc}
            AND c.fecha_inspeccion < ${periodoResuelto.finUtc}
        ) t
        GROUP BY t.defDeptoId, t.audDeptoId, t.defectoId, t.lineaTexto
      `,
            prisma.$queryRaw<TendenciaDiaRow[]>`
        SELECT
          t.defDeptoId,
          t.lineaTexto,
          t.diaMex,
          CAST(SUM(t.paresDefectuosos) AS UNSIGNED) AS totalPares
        FROM (
          SELECT
            d.def_depto_id AS defDeptoId,
            CASE
              WHEN c.procedencia = 'LEGACY'
                AND c.departamento_auditoria_id = ${adornoId}
                AND d.def_depto_id = ${acabadoId}
                AND oho.archivo_origen = 'Df_Ado.txt'
                THEN d.linea_responsable_texto
              ELSE c.linea_texto
            END AS lineaTexto,
            DATE_FORMAT(DATE_SUB(c.fecha_inspeccion, INTERVAL 6 HOUR), '%Y-%m-%d') AS diaMex,
            d.pares_defectuosos AS paresDefectuosos
          FROM inspecciones_detalle d
          INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
          LEFT JOIN inspecciones_historicas_origen oho ON oho.id = d.historico_origen_id
          WHERE d.eliminado_en IS NULL
            AND c.eliminado_en IS NULL
            AND d.def_depto_id IN (${Prisma.join(deptoIdsLinea)})
            AND c.fecha_inspeccion >= ${inicioVentana}
            AND c.fecha_inspeccion < ${finObjetivo}
        ) t
        GROUP BY t.defDeptoId, t.lineaTexto, t.diaMex
      `,
            prisma.$queryRaw<AnualAggRow[]>`
        SELECT
          d.def_depto_id AS defDeptoId,
          d.defecto_id AS defectoId,
          NULL AS lineaTexto,
          CAST(SUM(d.pares_defectuosos) AS UNSIGNED) AS totalPares
        FROM inspecciones_detalle d
        INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
        WHERE d.eliminado_en IS NULL
          AND c.eliminado_en IS NULL
          AND d.def_depto_id IN (${Prisma.join(deptoIdsLinea)})
          AND c.fecha_inspeccion >= ${inicioAnio}
          AND c.fecha_inspeccion < ${finObjetivo}
        GROUP BY d.def_depto_id, d.defecto_id
      `,
            acabadoId > 0
              ? prisma.$queryRaw<AnualAggRow[]>`
        SELECT
          t.defDeptoId,
          t.defectoId,
          t.lineaTexto,
          CAST(SUM(t.paresDefectuosos) AS UNSIGNED) AS totalPares
        FROM (
          SELECT
            d.def_depto_id AS defDeptoId,
            d.defecto_id AS defectoId,
            CASE
              WHEN c.procedencia = 'LEGACY'
                AND c.departamento_auditoria_id = ${adornoId}
                AND d.def_depto_id = ${acabadoId}
                AND oho.archivo_origen = 'Df_Ado.txt'
                THEN d.linea_responsable_texto
              ELSE c.linea_texto
            END AS lineaTexto,
            d.pares_defectuosos AS paresDefectuosos
          FROM inspecciones_detalle d
          INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
          LEFT JOIN inspecciones_historicas_origen oho ON oho.id = d.historico_origen_id
          WHERE d.eliminado_en IS NULL
            AND c.eliminado_en IS NULL
            AND d.def_depto_id = ${acabadoId}
            AND c.fecha_inspeccion >= ${inicioAnio}
            AND c.fecha_inspeccion < ${finObjetivo}
        ) t
        GROUP BY t.defDeptoId, t.defectoId, t.lineaTexto
      `
              : Promise.resolve([]),
          ]);

    const aniosSet = new Set<number>([2024, 2025, objetivo.anioIso, enCursoPlanta.anioIso]);
    for (const a of aniosProdDb) aniosSet.add(a.anioIso);
    const aniosDisponibles = Array.from(aniosSet).sort((a, b) => b - a);

    const mapaNombreDepto = new Map<number, string>(
      deptosCatalogoDb.map((d) => [d.id, d.nombre])
    );
    const mapaDefecto = new Map(defectosCatalogoDb.map((d) => [d.id, d]));

    const deptosReporte = configs.filter(
      (c) => c.incluirEnReporte && c.departamentoId !== null
    );
    const idsIncluidos = new Set(deptosReporte.map((c) => c.departamentoId!));

    const prodPorSemDepto = new Map<string, { prod: number; dev: number }>();
    for (const p of produccionesVentana) {
      if (p.departamentoId === null) continue;
      const k = `${p.yearWeek}:${p.departamentoId}`;
      const prev = prodPorSemDepto.get(k);
      prodPorSemDepto.set(k, {
        prod: (prev?.prod || 0) + p.produccionPares,
        dev: (prev?.dev || 0) + (p.devolucionesPares || 0),
      });
    }

    // `deptoAdorno` ya resuelto arriba para la regla de línea responsable ACABADO vs captura ADORNO

    // Pre-indexar día -> yearWeek dentro de las 10 semanas
    const findYearWeek = (dia: string): number | null => {
      for (const sem of ventanaTendencia) {
        if (dia >= sem.fechaInicio && dia <= sem.fechaFin) {
          return sem.yearWeek;
        }
      }
      return null;
    };

    const defPorSemDepto = new Map<string, number>();
    const defPorSemDeptoLinea = new Map<string, number>();

    for (const row of tendenciaDiaRows) {
      const yw = findYearWeek(row.diaMex);
      if (yw === null) continue;
      const pares = Number(row.totalPares) || 0;
      const k = `${yw}:${row.defDeptoId}`;
      defPorSemDepto.set(k, (defPorSemDepto.get(k) || 0) + pares);

      const lin = normalizarLineaProd(row.lineaTexto);
      if (lin) {
        const kl = `${yw}:${row.defDeptoId}:${lin}`;
        defPorSemDeptoLinea.set(kl, (defPorSemDeptoLinea.get(kl) || 0) + pares);
      }
    }

    const cscPorYearWeek = new Map<number, { totalRechazos: number; paresSinIncidencia: number }>();
    for (const row of calidadCscVentana) {
      cscPorYearWeek.set(row.yearWeek, {
        totalRechazos: row.totalRechazos,
        paresSinIncidencia: row.paresSinIncidencia,
      });
    }

    // Tendencia general de planta y de % de Calidad CSC
    const tendenciaGeneralPlanta: KpiTendenciaPunto[] = [];
    const tendenciaCsc: KpiTendenciaPunto[] = [];

    for (const sem of ventanaTendencia) {
      let defPlanta = 0;
      let prodPlanta = 0;

      for (const dId of idsIncluidos) {
        defPlanta += defPorSemDepto.get(`${sem.yearWeek}:${dId}`) || 0;
        prodPlanta += prodPorSemDepto.get(`${sem.yearWeek}:${dId}`)?.prod || 0;
      }

      tendenciaGeneralPlanta.push({
        anioIso: sem.anioIso,
        semanaIso: sem.semanaIso,
        yearWeek: sem.yearWeek,
        defectos: defPlanta,
        produccion: prodPlanta,
        porcentaje:
          prodPlanta > 0 ? Number(((defPlanta / prodPlanta) * 100).toFixed(2)) : 0,
      });

      if (esBota) {
        const csc = cscPorYearWeek.get(sem.yearWeek);
        const defCsc = csc ? csc.totalRechazos : 0;
        const prodCsc = csc ? csc.totalRechazos + csc.paresSinIncidencia : 0;

        tendenciaCsc.push({
          anioIso: sem.anioIso,
          semanaIso: sem.semanaIso,
          yearWeek: sem.yearWeek,
          defectos: defCsc,
          produccion: prodCsc,
          porcentaje: prodCsc > 0 ? Number(((defCsc / prodCsc) * 100).toFixed(2)) : 0,
        });
      }
    }

    const construirFicha = (opts: {
      fichaId: string;
      departamentoId: number | null;
      departamentoIds: number[];
      codigo: string;
      nombre: string;
      lineaCodigo: string | null;
      esAcabadoPorLinea: boolean;
      esAgrupacion?: boolean;
      mostrarIndiceDefectos?: boolean;
      mostrarTendenciaSemanal?: boolean;
      mostrarEficiencia?: boolean;
      metaDefectoPct: number | null;
    }): KpiFichaDepartamento => {
      const deptoSet = new Set(opts.departamentoIds);
      const filasSemana = semanaAggRows.filter((r) => {
        if (!deptoSet.has(r.defDeptoId)) return false;
        if (
          opts.lineaCodigo !== null &&
          normalizarLineaProd(r.lineaTexto) !== opts.lineaCodigo
        ) {
          return false;
        }
        return true;
      });

      let defectosTotales = 0;
      let defectosEnOtrasAreas = 0;
      const desgloseMap = new Map<number, number>();
      const topSemanaMap = new Map<
        number,
        {
          clave: number;
          defecto: string;
          clasificacion: string;
          totalPares: number;
          desglosePorArea: Record<string, number>;
        }
      >();

      for (const r of filasSemana) {
        const pares = Number(r.totalPares) || 0;
        defectosTotales += pares;
        desgloseMap.set(r.audDeptoId, (desgloseMap.get(r.audDeptoId) || 0) + pares);
        if (!deptoSet.has(r.audDeptoId)) {
          defectosEnOtrasAreas += pares;
        }

        const defInfo = mapaDefecto.get(r.defectoId);
        if (!defInfo) continue;
        const areaNombre =
          mapaNombreDepto.get(r.audDeptoId) || `Depto ${r.audDeptoId}`;
        let entry = topSemanaMap.get(defInfo.clave);
        if (!entry) {
          entry = {
            clave: defInfo.clave,
            defecto: defInfo.defecto,
            clasificacion: defInfo.clasificacion,
            totalPares: 0,
            desglosePorArea: {},
          };
          topSemanaMap.set(defInfo.clave, entry);
        }
        entry.totalPares += pares;
        entry.desglosePorArea[areaNombre] =
          (entry.desglosePorArea[areaNombre] || 0) + pares;
      }

      let produccionFloat = 0;
      let devolucionesFloat = 0;
      for (const semSol of periodoResuelto.semanasSolapadas) {
        for (const depId of opts.departamentoIds) {
          const reg = prodPorSemDepto.get(`${semSol.yearWeek}:${depId}`);
          if (!reg) continue;
          produccionFloat += reg.prod * semSol.factor;
          if (!opts.esAgrupacion && !opts.esAcabadoPorLinea && opts.departamentoId === depId) {
            devolucionesFloat += reg.dev * semSol.factor;
          }
        }
      }
      const produccionLograda = Math.round(produccionFloat);
      const devoluciones =
        opts.esAgrupacion || opts.esAcabadoPorLinea ? 0 : Math.round(devolucionesFloat);
      const indiceDefectosPct =
        opts.mostrarIndiceDefectos !== false && produccionLograda > 0
          ? Number(((defectosTotales / produccionLograda) * 100).toFixed(2))
          : 0;

      const desgloseCaptura: KpiDesgloseCapturaItem[] = Array.from(
        desgloseMap.entries()
      )
        .map(([audId, cant]) => ({
          departamentoAuditorId: audId,
          departamentoAuditor: mapaNombreDepto.get(audId) || `Depto ${audId}`,
          cantidad: cant,
          porcentaje:
            defectosTotales > 0
              ? Number(((cant / defectosTotales) * 100).toFixed(2))
              : 0,
        }))
        .sort((a, b) => b.cantidad - a.cantidad);

      const porcentajeEficiencia =
        opts.mostrarEficiencia === false
          ? 0
          : produccionLograda > 0
            ? Number(
                Math.max(
                  0,
                  100 -
                    ((defectosEnOtrasAreas + devoluciones) / produccionLograda) * 100
                ).toFixed(2)
              )
            : 100;

      const ordenadosSemana = Array.from(topSemanaMap.values()).sort(
        (a, b) => b.totalPares - a.totalPares
      );

      const topDefectosSemana: KpiTopDefectoItem[] = ordenadosSemana
        .slice(0, 10)
        .map((x) => ({
          clave: x.clave,
          defecto: x.defecto,
          clasificacion: x.clasificacion,
          totalPares: x.totalPares,
        }));

      const topDefectosApilados: KpiTopDefectoApiladoItem[] = ordenadosSemana
        .slice(0, 10)
        .map((x) => ({
          clave: x.clave,
          defecto: x.defecto,
          totalPares: x.totalPares,
          desglosePorArea: x.desglosePorArea,
        }));

      const tendenciaSemanal: KpiTendenciaPunto[] =
        opts.mostrarTendenciaSemanal === false
          ? []
          : ventanaTendencia.map((sem) => {
              let defs = 0;
              if (opts.lineaCodigo !== null && opts.departamentoId !== null) {
                defs =
                  defPorSemDeptoLinea.get(
                    `${sem.yearWeek}:${opts.departamentoId}:${opts.lineaCodigo}`
                  ) || 0;
              } else {
                for (const depId of opts.departamentoIds) {
                  defs += defPorSemDepto.get(`${sem.yearWeek}:${depId}`) || 0;
                }
              }
              const prod =
                !opts.esAgrupacion && opts.departamentoId !== null
                  ? prodPorSemDepto.get(`${sem.yearWeek}:${opts.departamentoId}`)
                      ?.prod || 0
                  : 0;
              return {
                anioIso: sem.anioIso,
                semanaIso: sem.semanaIso,
                yearWeek: sem.yearWeek,
                defectos: defs,
                produccion: prod,
                porcentaje: prod > 0 ? Number(((defs / prod) * 100).toFixed(2)) : 0,
              };
            });

      const fuenteAnual = opts.lineaCodigo !== null ? anualAcabadoRows : anualAggRows;
      const topAnualMap = new Map<number, KpiTopDefectoItem>();
      for (const r of fuenteAnual) {
        if (!deptoSet.has(r.defDeptoId)) continue;
        if (
          opts.lineaCodigo !== null &&
          normalizarLineaProd(r.lineaTexto) !== opts.lineaCodigo
        ) {
          continue;
        }
        const defInfo = mapaDefecto.get(r.defectoId);
        if (!defInfo) continue;
        const pares = Number(r.totalPares) || 0;
        let entry = topAnualMap.get(defInfo.clave);
        if (!entry) {
          entry = {
            clave: defInfo.clave,
            defecto: defInfo.defecto,
            clasificacion: defInfo.clasificacion,
            totalPares: 0,
          };
          topAnualMap.set(defInfo.clave, entry);
        }
        entry.totalPares += pares;
      }

      const top10Anual = Array.from(topAnualMap.values())
        .sort((a, b) => b.totalPares - a.totalPares)
        .slice(0, 10);

      return {
        fichaId: opts.fichaId,
        departamentoId: opts.departamentoId,
        codigo: opts.codigo,
        nombre: opts.nombre,
        lineaCodigo: opts.lineaCodigo,
        esAcabadoPorLinea: opts.esAcabadoPorLinea,
        ...(opts.esAgrupacion
          ? {
              esAgrupacion: true,
              integrantesIds: opts.departamentoIds,
              mostrarIndiceDefectos: opts.mostrarIndiceDefectos ?? false,
              mostrarTendenciaSemanal: opts.mostrarTendenciaSemanal ?? false,
              mostrarEficiencia: opts.mostrarEficiencia ?? false,
            }
          : {}),
        kpis: {
          semana: objetivo.semanaIso,
          anio: objetivo.anioIso,
          defectosTotales,
          produccionLograda,
          indiceDefectosPct,
          metaDefectoPct: opts.metaDefectoPct,
        },
        desgloseCaptura,
        eficienciaInspector: {
          defectosEnOtrasAreas,
          devoluciones,
          porcentajeEficiencia,
        },
        topDefectosSemana,
        topDefectosApilados,
        tendenciaSemanal,
        top10Anual,
      };
    };

    const agrupacionesResueltas =
      esBota && !params.departamentoId
        ? resolverAgrupacionesKpi(
            deptosReporte
              .filter((c) => c.departamentoId !== null)
              .map((c) => ({
                id: c.departamentoId!,
                codigo: c.codigo,
                nombre: c.nombre,
              }))
          )
        : [];
    const agrupacionesInsertadas = new Set<string>();

    const fichas: KpiFichaDepartamento[] = [];
    for (const cfg of deptosReporte) {
      const deptoId = cfg.departamentoId!;
      if (params.departamentoId && params.departamentoId !== deptoId) continue;

      const esAcabado = esBota && cfg.codigo.toUpperCase().includes("ACABADO");

      fichas.push(
        construirFicha({
            fichaId: `DEPTO:${deptoId}:GENERAL`,
            departamentoId: deptoId,
            departamentoIds: [deptoId],
            codigo: cfg.codigo,
            nombre: cfg.nombre,
            lineaCodigo: null,
            esAcabadoPorLinea: false,
            metaDefectoPct: cfg.metaDefectoPct,
          })
      );

      if (esAcabado) {
        const lineasSet = new Set<string>(["L1", "L2"]);
        for (const r of anualAcabadoRows) {
          const lin = normalizarLineaProd(r.lineaTexto);
          if (lin) lineasSet.add(lin);
        }
        const lineasOrdenadas = Array.from(lineasSet).sort((a, b) =>
          a.localeCompare(b, "es", { numeric: true })
        );
        for (const linCod of lineasOrdenadas) {
          fichas.push(
            construirFicha({
              fichaId: `DEPTO:${deptoId}:${linCod}`,
              departamentoId: deptoId,
              departamentoIds: [deptoId],
              codigo: cfg.codigo,
              nombre: `${cfg.nombre} — Línea ${linCod.slice(1)}`,
              lineaCodigo: linCod,
              esAcabadoPorLinea: true,
              metaDefectoPct: cfg.metaDefectoPct,
            })
          );
        }
      }

      // Insertar agrupaciones inmediatamente después del departamento ancla configurado
      const codigoCfgNorm = cfg.codigo.trim().toUpperCase().replace(/\s+/g, "_");
      for (const agr of agrupacionesResueltas) {
        if (
          !agrupacionesInsertadas.has(agr.claveDeptoReporte) &&
          agr.insertarDespuesDeCodigo === codigoCfgNorm
        ) {
          agrupacionesInsertadas.add(agr.claveDeptoReporte);
          fichas.push(
            construirFicha({
              fichaId: agr.claveDeptoReporte,
              departamentoId: null,
              departamentoIds: agr.integrantesIds,
              codigo: agr.codigo,
              nombre: agr.nombre,
              lineaCodigo: null,
              esAcabadoPorLinea: false,
              esAgrupacion: true,
              mostrarIndiceDefectos: agr.mostrarIndiceDefectos,
              mostrarTendenciaSemanal: agr.mostrarTendenciaSemanal,
              mostrarEficiencia: agr.mostrarEficiencia,
              metaDefectoPct: null,
            })
          );
        }
      }
    }

    for (const agr of agrupacionesResueltas) {
      if (!agrupacionesInsertadas.has(agr.claveDeptoReporte)) {
        fichas.push(
          construirFicha({
            fichaId: agr.claveDeptoReporte,
            departamentoId: null,
            departamentoIds: agr.integrantesIds,
            codigo: agr.codigo,
            nombre: agr.nombre,
            lineaCodigo: null,
            esAcabadoPorLinea: false,
            esAgrupacion: true,
            mostrarIndiceDefectos: agr.mostrarIndiceDefectos,
            mostrarTendenciaSemanal: agr.mostrarTendenciaSemanal,
            mostrarEficiencia: agr.mostrarEficiencia,
            metaDefectoPct: null,
          })
        );
      }
    }

    const puntoActualPlanta =
      tendenciaGeneralPlanta[tendenciaGeneralPlanta.length - 1];

    let defectosResumenPlanta = puntoActualPlanta?.defectos || 0;
    let produccionResumenPlanta = puntoActualPlanta?.produccion || 0;
    let indiceResumenPlanta = puntoActualPlanta?.porcentaje || 0;

    if (periodoResuelto.periodo !== "semana") {
      defectosResumenPlanta = semanaAggRows.reduce((acc, r) => {
        if (!idsIncluidos.has(r.defDeptoId)) return acc;
        return acc + (Number(r.totalPares) || 0);
      }, 0);

      let prodPlantaFloat = 0;
      for (const semSol of periodoResuelto.semanasSolapadas) {
        for (const dId of idsIncluidos) {
          prodPlantaFloat +=
            (prodPorSemDepto.get(`${semSol.yearWeek}:${dId}`)?.prod || 0) * semSol.factor;
        }
      }
      produccionResumenPlanta = Math.round(prodPlantaFloat);
      indiceResumenPlanta =
        produccionResumenPlanta > 0
          ? Number(((defectosResumenPlanta / produccionResumenPlanta) * 100).toFixed(2))
          : 0;
    }

    // Top 10 Defectos de CORTE - ADORNO (semana objetivo, departamentos incluidos en planta)
    const topCorteAdornoMap = new Map<
      string,
      { defectoId: number; deptoId: number; pares: number }
    >();
    let totalParesCorteAdorno = 0;

    for (const r of semanaAggRows) {
      if (!idsIncluidos.has(r.defDeptoId)) continue;
      const pares = Number(r.totalPares) || 0;
      if (pares <= 0) continue;
      totalParesCorteAdorno += pares;
      const key = `${r.defDeptoId}:${r.defectoId}`;
      const prev = topCorteAdornoMap.get(key) || {
        defectoId: r.defectoId,
        deptoId: r.defDeptoId,
        pares: 0,
      };
      prev.pares += pares;
      topCorteAdornoMap.set(key, prev);
    }

    const mapaDeptoCatalogo = new Map(deptosCatalogoDb.map((d) => [d.id, d]));

    const top10CorteAdorno: KpiTopCorteAdornoItem[] = Array.from(
      topCorteAdornoMap.values()
    )
      .sort((a, b) => b.pares - a.pares)
      .slice(0, 10)
      .map((item) => {
        const def = mapaDefecto.get(item.defectoId);
        const depto = mapaDeptoCatalogo.get(item.deptoId);
        return {
          defectoId: item.defectoId,
          clave: def?.clave ?? 0,
          nombre: def?.defecto ?? `Defecto #${item.defectoId}`,
          departamentoId: item.deptoId,
          departamentoCodigo: depto?.codigo ?? String(item.deptoId),
          departamentoNombre: depto?.nombre ?? `Depto #${item.deptoId}`,
          pares: item.pares,
          porcentaje:
            totalParesCorteAdorno > 0
              ? Number(((item.pares / totalParesCorteAdorno) * 100).toFixed(2))
              : 0,
        };
      });

    return {
      linea: lineaActiva,
      lineasNegocioDisponibles,
      periodo: periodoResuelto.periodo,
      periodoDetalle: {
        periodo: periodoResuelto.periodo,
        anio: periodoResuelto.anio,
        mes: periodoResuelto.mes,
        fechaInicio: periodoResuelto.fechaInicio,
        fechaFin: periodoResuelto.fechaFin,
        label: periodoResuelto.label,
        labelCorto: periodoResuelto.labelCorto,
      },
      semana: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        codigo: objetivo.codigo,
        fechaInicio: periodoResuelto.fechaInicio,
        fechaFin: periodoResuelto.fechaFin,
        label: periodoResuelto.label,
      },
      ultimaConcluida: {
        anioIso: enCursoPlanta.anioIso,
        semanaIso: enCursoPlanta.semanaIso,
        yearWeek: enCursoPlanta.yearWeek,
      },
      aniosDisponibles,
      lineasDisponibles: [
        { id: 1, codigo: "L1", nombre: "Línea 1" },
        { id: 2, codigo: "L2", nombre: "Línea 2" },
      ],
      departamentosCatalogo: deptosReporte.map((c) => ({
        id: c.departamentoId!,
        codigo: c.codigo,
        nombre: c.nombre,
      })),
      resumenPlanta: {
        defectosTotales: defectosResumenPlanta,
        produccionTotal: produccionResumenPlanta,
        indiceGeneralPct: indiceResumenPlanta,
        metaGeneralPct,
      },
      tendenciaGeneralPlanta,
      tendenciaCsc,
      top10CorteAdorno,
      fichas,
    };
  }

  async obtenerCalidadCsc(params: { anioIso?: number; semanaIso?: number }) {
    const { objetivo } = resolverSemanaObjetivoJunta(params.anioIso, params.semanaIso);
    const registro = await prisma.calidadCscSemanal.findUnique({
      where: { yearWeek: objetivo.yearWeek },
      select: {
        anioIso: true,
        semanaIso: true,
        yearWeek: true,
        totalRechazos: true,
        paresSinIncidencia: true,
        fechaActualizacion: true,
      },
    });

    if (!registro) {
      return {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        totalRechazos: null,
        paresSinIncidencia: null,
        totalProducidos: null,
        porcentajeCalidad: null,
        fechaActualizacion: null,
      };
    }

    const totalProducidos = registro.totalRechazos + registro.paresSinIncidencia;
    const porcentajeCalidad =
      totalProducidos > 0
        ? Number(((registro.totalRechazos / totalProducidos) * 100).toFixed(2))
        : 0;

    return {
      anioIso: registro.anioIso,
      semanaIso: registro.semanaIso,
      yearWeek: registro.yearWeek,
      totalRechazos: registro.totalRechazos,
      paresSinIncidencia: registro.paresSinIncidencia,
      totalProducidos,
      porcentajeCalidad,
      fechaActualizacion: registro.fechaActualizacion.toISOString(),
    };
  }

  async guardarCalidadCsc(params: {
    anioIso: number;
    semanaIso: number;
    totalRechazos: number;
    paresSinIncidencia: number;
    usuarioId: number;
  }) {
    const yearWeek = params.anioIso * 100 + params.semanaIso;
    const guardado = await prisma.calidadCscSemanal.upsert({
      where: { yearWeek },
      create: {
        anioIso: params.anioIso,
        semanaIso: params.semanaIso,
        yearWeek,
        totalRechazos: params.totalRechazos,
        paresSinIncidencia: params.paresSinIncidencia,
        creadoPor: params.usuarioId,
      },
      update: {
        totalRechazos: params.totalRechazos,
        paresSinIncidencia: params.paresSinIncidencia,
        actualizadoPor: params.usuarioId,
      },
      select: {
        anioIso: true,
        semanaIso: true,
        yearWeek: true,
        totalRechazos: true,
        paresSinIncidencia: true,
        fechaActualizacion: true,
      },
    });

    const totalProducidos = guardado.totalRechazos + guardado.paresSinIncidencia;
    const porcentajeCalidad =
      totalProducidos > 0
        ? Number(((guardado.totalRechazos / totalProducidos) * 100).toFixed(2))
        : 0;

    return {
      anioIso: guardado.anioIso,
      semanaIso: guardado.semanaIso,
      yearWeek: guardado.yearWeek,
      totalRechazos: guardado.totalRechazos,
      paresSinIncidencia: guardado.paresSinIncidencia,
      totalProducidos,
      porcentajeCalidad,
      fechaActualizacion: guardado.fechaActualizacion.toISOString(),
    };
  }

  private obtenerArchivosLegacyActivos(): string[] {
    const deptosWeb = legacyIncrementalSyncService.getDepartamentosEnModoWeb();
    return ARCHIVOS_PRODUCCION_LEGACY.filter(
      (c) => !deptosWeb.has(c.departamentoCodigo)
    ).map((c) => c.archivo);
  }

  async iniciarSincronizacionArchivos() {
    this.limpiarEjecucionesAntiguas();
    const startedAt = new Date(Date.now() - 1000);
    const archivosLegacy = this.obtenerArchivosLegacyActivos();

    if (archivosLegacy.length === 0) {
      const ahora = new Date();
      const lockAdorno = await prisma.bloqueoSincronizacionLegacy.findUnique({
        where: { archivo: GLOBAL_ADORNO_LOCK_KEY },
        select: { expiraEn: true },
      });
      const adornoYaActivo =
        Boolean(lockAdorno?.expiraEn && lockAdorno.expiraEn > ahora) ||
        adornoSyncSchedulerService.getStatus().isRunningInMemory;

      if (adornoYaActivo) {
        const regActivo = this.ejecucionActivaId
          ? this.ejecucionesSync.get(this.ejecucionActivaId)
          : undefined;
        return {
          desde: (regActivo?.desde ?? startedAt).toISOString(),
          ejecucionId:
            regActivo?.ejecucionId ??
            adornoSyncSchedulerService.getStatus().currentCycleId ??
            null,
          yaEnCurso: true,
          skipReason: "ADORNO_ALREADY_RUNNING",
          totalFuentes: 1,
          archivosLegacy: [] as string[],
          legacyAccepted: false,
        };
      }

      // Si ya no hay departamentos en modo Legacy TXT, omitir Legacy y sincronizar únicamente Adorno
      const ejecucionId = crypto.randomUUID();
      const reg: RegistroEjecucionSync = {
        ejecucionId,
        desde: startedAt,
        hasta: null,
        archivosLegacy: [],
        completadaEnFondo: false,
        errorFondo: null,
        snapshotFinal: null,
      };
      this.ejecucionesSync.set(ejecucionId, reg);
      this.ejecucionActivaId = ejecucionId;

      void (async () => {
        try {
          await adornoSyncSchedulerService.runCycle("WAIT_AFTER_LEGACY");
        } catch (err) {
          console.error("Error al sincronizar Adorno:", err);
          reg.errorFondo =
            err instanceof Error ? err.message : "Error al sincronizar Adorno";
        } finally {
          reg.hasta = new Date();
          reg.completadaEnFondo = true;
          if (this.ejecucionActivaId === ejecucionId) {
            this.ejecucionActivaId = null;
          }
        }
      })();

      return {
        desde: startedAt.toISOString(),
        ejecucionId,
        yaEnCurso: false,
        skipReason: null,
        totalFuentes: 1,
        archivosLegacy: [] as string[],
        legacyAccepted: false,
      };
    }

    const legacyTicket = await legacySyncSchedulerService.startAsyncManualRun();

    if (!legacyTicket.accepted) {
      const regActivo = this.ejecucionActivaId
        ? this.ejecucionesSync.get(this.ejecucionActivaId)
        : undefined;
      return {
        desde: (regActivo?.desde ?? startedAt).toISOString(),
        ejecucionId:
          regActivo?.ejecucionId ??
          legacySyncSchedulerService.getStatus().currentCycleId ??
          legacyTicket.cycleId,
        yaEnCurso: true,
        skipReason: legacyTicket.skipReason ?? "ALREADY_RUNNING",
        totalFuentes: archivosLegacy.length + 1,
        archivosLegacy,
        legacyAccepted: false,
      };
    }

    // Identificador unificado estable para toda la operación Legacy -> Adorno -> Finalización
    const ejecucionId = legacyTicket.cycleId;
    const desdeEjecucion = new Date(legacyTicket.startedAt.getTime() - 1000);
    const reg: RegistroEjecucionSync = {
      ejecucionId,
      desde: desdeEjecucion,
      hasta: null,
      archivosLegacy,
      completadaEnFondo: false,
      errorFondo: null,
      snapshotFinal: null,
    };
    this.ejecucionesSync.set(ejecucionId, reg);
    this.ejecucionActivaId = ejecucionId;

    // Encadenar Df_Ado.txt inmediatamente al terminar la sincronización Legacy
    void (async () => {
      try {
        if (legacyTicket.completionPromise) {
          await legacyTicket.completionPromise;
        }
        await adornoSyncSchedulerService.runCycle("WAIT_AFTER_LEGACY");
      } catch (err) {
        console.error("Error al encadenar sincronización de Adorno:", err);
        reg.errorFondo =
          err instanceof Error ? err.message : "Error al encadenar sincronización de Adorno";
      } finally {
        reg.hasta = new Date();
        reg.completadaEnFondo = true;
        if (this.ejecucionActivaId === ejecucionId) {
          this.ejecucionActivaId = null;
        }
      }
    })();

    return {
      desde: desdeEjecucion.toISOString(),
      ejecucionId,
      yaEnCurso: false,
      skipReason: null,
      totalFuentes: archivosLegacy.length + 1,
      archivosLegacy,
      legacyAccepted: true,
    };
  }

  async obtenerEstadoSincronizacionArchivos(
    desdeIso: string,
    ejecucionId?: string
  ): Promise<EstadoSincronizacionArchivosResponse> {
    const reg = ejecucionId ? this.ejecucionesSync.get(ejecucionId) : undefined;
    if (reg?.snapshotFinal) {
      return reg.snapshotFinal;
    }

    const desde = reg?.desde ?? new Date(desdeIso);
    const hasta = reg?.hasta ?? null;
    const archivosLegacy = reg?.archivosLegacy ?? this.obtenerArchivosLegacyActivos();
    const ahora = new Date();

    const [legacyRows, legacyActivo, lockAdorno] = await Promise.all([
      prisma.controlSincronizacionLegacy.findMany({
        where: {
          iniciadoEn: {
            gte: desde,
            ...(hasta ? { lte: hasta } : {}),
          },
        },
        orderBy: { id: "desc" },
        select: {
          archivo: true,
          estado: true,
          detalleErrores: true,
          registrosDetectados: true,
          registrosInsertados: true,
          registrosActualizados: true,
        },
      }),
      adornoSyncSchedulerService.isLegacySyncActive(ahora),
      prisma.bloqueoSincronizacionLegacy.findUnique({
        where: { archivo: GLOBAL_ADORNO_LOCK_KEY },
        select: { expiraEn: true },
      }),
    ]);

    const adornoActivo = Boolean(lockAdorno?.expiraEn && lockAdorno.expiraEn > ahora);

    const estadoPorArchivo = new Map<
      string,
      {
        estado: string;
        error: string | null;
        detectados: number;
        insertados: number;
        actualizados: number;
      }
    >();
    for (const row of legacyRows) {
      if (!estadoPorArchivo.has(row.archivo)) {
        const errText =
          row.detalleErrores === null || row.detalleErrores === undefined
            ? null
            : typeof row.detalleErrores === "string"
              ? row.detalleErrores
              : JSON.stringify(row.detalleErrores);
        estadoPorArchivo.set(row.archivo, {
          estado: row.estado,
          error: errText,
          detectados: row.registrosDetectados,
          insertados: row.registrosInsertados,
          actualizados: row.registrosActualizados,
        });
      }
    }

    const errores: string[] = [];
    if (reg?.errorFondo) {
      errores.push(reg.errorFondo);
    }
    const cambiosArchivos: Array<{
      archivo: string;
      insertados: number;
      actualizados: number;
    }> = [];
    let legacyCompletados = 0;
    let totalInsertados = 0;
    let totalActualizados = 0;

    for (const archivo of archivosLegacy) {
      const info = estadoPorArchivo.get(archivo);
      if (info && (info.estado === "EXITOSO" || info.estado === "FALLIDO")) {
        legacyCompletados++;
        totalInsertados += info.insertados;
        totalActualizados += info.actualizados;
        if (info.insertados > 0 || info.actualizados > 0) {
          cambiosArchivos.push({
            archivo,
            insertados: info.insertados,
            actualizados: info.actualizados,
          });
        }
        if (info.estado === "FALLIDO" && info.error) {
          errores.push(`${archivo}: ${info.error}`);
        } else if (info.estado === "FALLIDO") {
          errores.push(`${archivo}: Sincronización fallida`);
        }
      }
    }

    const adornoInfo = estadoPorArchivo.get("Df_Ado.txt");
    const estadoAdorno: "PENDIENTE" | "EN_PROCESO" | "EXITOSO" | "FALLIDO" = adornoInfo
      ? (adornoInfo.estado as "EN_PROCESO" | "EXITOSO" | "FALLIDO")
      : adornoActivo
        ? "EN_PROCESO"
        : "PENDIENTE";
    if (adornoInfo && (adornoInfo.estado === "EXITOSO" || adornoInfo.estado === "FALLIDO")) {
      totalInsertados += adornoInfo.insertados;
      totalActualizados += adornoInfo.actualizados;
      if (adornoInfo.insertados > 0 || adornoInfo.actualizados > 0) {
        cambiosArchivos.push({
          archivo: "Df_Ado.txt",
          insertados: adornoInfo.insertados,
          actualizados: adornoInfo.actualizados,
        });
      }
    }
    if (adornoInfo?.estado === "FALLIDO") {
      errores.push(adornoInfo.error ? `Df_Ado.txt: ${adornoInfo.error}` : "Df_Ado.txt: Sincronización fallida");
    }

    const adornoDone = estadoAdorno === "EXITOSO" || estadoAdorno === "FALLIDO" ? 1 : 0;
    const completados = legacyCompletados + adornoDone;
    const total = archivosLegacy.length + 1;
    const porcentaje =
      total > 0 ? Math.min(100, Math.round((completados / total) * 100)) : 100;

    const procesoActivo =
      legacyActivo ||
      adornoActivo ||
      estadoAdorno === "EN_PROCESO" ||
      Boolean(reg && !reg.completadaEnFondo);

    // Si la ejecución no está registrada localmente (ej. cron externo o reinicio) y ya no hay proceso activo
    // sin haber completado todos los archivos visibles desde `desde`, el resultado es DESCONOCIDO.
    const resultadoDesconocidoExterno = !reg && !procesoActivo && completados < total;
    const finalizado =
      (!procesoActivo && completados >= total) ||
      Boolean(reg?.completadaEnFondo && !procesoActivo) ||
      resultadoDesconocidoExterno;

    const resultadoEstado: ResultadoEstadoSync = !finalizado
      ? "EN_CURSO"
      : errores.length > 0
        ? "CON_ERRORES"
        : completados >= total
          ? "EXITOSO"
          : "DESCONOCIDO";

    const respuesta: EstadoSincronizacionArchivosResponse = {
      enCurso: !finalizado,
      procesoActivo,
      finalizado,
      resultadoEstado,
      ejecucionId: ejecucionId ?? null,
      completados,
      total,
      porcentaje: finalizado && resultadoEstado !== "EN_CURSO" ? 100 : porcentaje,
      resumen: {
        totalInsertados,
        totalActualizados,
        cambiosArchivos,
      },
      detalle: {
        legacyCompletados,
        legacyTotal: archivosLegacy.length,
        adorno: estadoAdorno,
      },
      errores,
    };

    if (reg && finalizado) {
      reg.snapshotFinal = respuesta;
    }

    return respuesta;
  }
}

export const kpisService = new KpisService();
