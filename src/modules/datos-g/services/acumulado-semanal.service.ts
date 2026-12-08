import { prisma } from "../../../config/database";
import { getMaxSemanasIsoEnAnio, getRangoSemanaIsoUtc } from "../../../utils/timezone";
import {
  desplazarSemanaOperativa,
  resolverSemanaObjetivoJunta,
  type SemanaOperativaInfo,
} from "./datos-g-calendario.utils";
import {
  calcularMetaPonderadaPorProduccion,
  debeParticiparEnReporteHistorico,
  obtenerCapacidadesDatosG,
  resolverConfiguracionDepartamentosEnSemana,
  resolverLineaActivaDatosG,
  resolverMetaVigenteEnSemana,
  type CapacidadesDatosG,
  type LineaDatosGItem,
  type VigenciaMetaItem,
} from "./datos-g-config.utils";

export type EstadoProduccionSemanal =
  | "SIN_CAPTURA"
  | "CAPTURADA_CERO"
  | "CAPTURADA_POSITIVA";

export type TipoInconsistenciaCelda =
  | "NINGUNA"
  | "SIN_PRODUCCION_CON_DEFECTOS"
  | "PRODUCCION_CERO_CON_DEFECTOS";

export interface CeldaSemanaDepto {
  anioIso: number;
  semanaIso: number;
  yearWeek: number;
  codigo: string;
  estadoProduccion: EstadoProduccionSemanal;
  produccionPares: number | null;
  paresDefectuosos: number;
  porcentajeDefecto: number | null;
  metaDefectoPct: number | null;
  cumpleMeta: boolean | null;
  inconsistencia: TipoInconsistenciaCelda;
}

export interface SemanaIncompletaDetalle {
  anioIso: number;
  semanaIso: number;
  yearWeek: number;
  defectosPares: number;
  motivo: "SIN_PRODUCCION" | "PRODUCCION_CERO_CON_DEFECTOS";
}

export interface AcumuladoDeptoResumen {
  anioIso: number;
  desdeSemanaIso: number;
  hastaSemanaIso: number;
  produccionAcumulada: number;
  defectosConProduccionValida: number;
  defectosSinProduccion: number;
  defectosEnProduccionCero: number;
  defectosTotalesPeriodo: number;
  porcentajeAcumulado: number | null;
  metaAcumuladaPonderadaPct: number | null;
  metaAcumuladaCompleta: boolean;
  semanasSinMetaCount: number;
  cumpleMetaAcumulado: boolean | null;
  acumuladoCompleto: boolean;
  semanasCapturadasCount: number;
  semanasIncompletas: SemanaIncompletaDetalle[];
}

export interface TopDefectoComparativoItem {
  posicion: 1 | 2 | 3;
  defectoId: number;
  clave: number;
  nombre: string;
  paresActual: number;
  paresAnterior: number;
  incidenciasActual: number;
  esNuevo: boolean;
  comparativoTexto: string; // ej. "86 / 41" o "14 / 0"
}

export interface FilaDepartamentoAcumulado {
  claveDeptoReporte: string;
  departamentoId: number | null;
  codigo: string;
  nombre: string;
  esExternoSinCatalogo: boolean;
  ordenReporte: number;
  metaDefectoPct: number | null;
  vigenteDesdeYearWeek: number | null;

  // Semana objetivo (S) y comparación contra anterior (S-1)
  estadoProduccionActual: EstadoProduccionSemanal;
  produccionActual: number | null;
  defectosActual: number;
  porcentajeActual: number | null;
  inconsistenciaActual: TipoInconsistenciaCelda;
  cumpleMetaActual: boolean | null;

  estadoProduccionAnterior: EstadoProduccionSemanal;
  produccionAnterior: number | null;
  defectosAnterior: number;
  porcentajeAnterior: number | null;

  variacionDefectosPares: number;
  variacionPorcentajePuntos: number | null;

  // Ventana móvil S-3, S-2, S-1, S
  cuatroSemanas: CeldaSemanaDepto[];

  // Acumulado anual 1..S
  acumulado: AcumuladoDeptoResumen;

  // Top 3 determinista S vs S-1
  topDefectos: TopDefectoComparativoItem[];
}

export interface PendienteIdentificacionItem {
  claveDeptoReporte: string;
  departamentoId: number | null;
  codigo: string;
  nombre: string;
  clasificacionEstado: "CATALOGADO_PENDIENTE_CONFIRMACION" | "REFERENCIA_HISTORICA_SIN_CATALOGO";
  motivoExclusion: string;
  produccionSemanaActual: number | null;
  estadoProduccionActual: EstadoProduccionSemanal;
  defectosMaterializadosSemanaActual: number;
  defectosMaterializadosSemanaAnterior: number;
  registrosHistoricosSinMaterializarSemanaActual: number;
  paresHistoricosSinMaterializarSemanaActual: number;
  registrosHistoricosSinMaterializarTotal: number;
  paresHistoricosSinMaterializarTotal: number;
}

export interface AlertaOperativaDatosG {
  tipo:
    | "METAS_INCOMPLETAS"
    | "PRODUCCION_PENDIENTE_SEMANA_ACTUAL"
    | "INCONSISTENCIA_PRODUCCION_CERO"
    | "ACUMULADO_INCOMPLETO";
  severidad: "warning" | "error" | "info";
  mensaje: string;
  detalles?: string[];
}

export interface AcumuladoSemanalResponse {
  semanaObjetivo: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    label: string;
    maxSemanasAnio: number;
  };
  semanaAnterior: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    label: string;
  };
  semanaEnCursoPlanta: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    label: string;
  };
  ventanaCuatroSemanas: Array<{
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    esSemanaActual: boolean;
    esSemanaAnterior: boolean;
  }>;
  semanasDisponiblesAnteriores: number[];
  capacidades: CapacidadesDatosG;
  lineaActiva: LineaDatosGItem | null;
  lineasDisponibles: LineaDatosGItem[];
  configuracionMetas: {
    completa: boolean;
    departamentosSinMeta: string[];
    metaGeneralPct: number | null;
  };
  departamentos: FilaDepartamentoAcumulado[];
  totales: {
    departamentosIncluidosCount: number;
    departamentosConCapturaActualCount: number;
    capturaSemanaActualCompleta: boolean;
    produccionActual: number | null;
    defectosActual: number;
    porcentajeActual: number | null;
    produccionAnterior: number | null;
    defectosAnterior: number;
    porcentajeAnterior: number | null;
    variacionDefectosPares: number;
    variacionPorcentajePuntos: number | null;
    metaGeneralPct: number | null;
    cumpleMetaGeneralActual: boolean | null;
    cuatroSemanas: Array<{
      anioIso: number;
      semanaIso: number;
      yearWeek: number;
      codigo: string;
      produccionTotal: number | null;
      defectosTotal: number;
      porcentajeDefecto: number | null;
      metaDefectoPct: number | null;
      cumpleMeta: boolean | null;
      capturaCompleta: boolean;
    }>;
    acumulado: {
      anioIso: number;
      desdeSemanaIso: number;
      hastaSemanaIso: number;
      produccionAcumulada: number;
      defectosConProduccionValida: number;
      defectosSinProduccion: number;
      defectosEnProduccionCero: number;
      defectosTotalesPeriodo: number;
      porcentajeAcumulado: number | null;
      metaAcumuladaPonderadaPct: number | null;
      metaAcumuladaCompleta: boolean;
      semanasSinMetaCount: number;
      cumpleMetaGeneralAcumulado: boolean | null;
      acumuladoCompleto: boolean;
      departamentosConAcumuladoIncompleto: string[];
    };
  };
  pendientesIdentificacion: PendienteIdentificacionItem[];
  alertas: AlertaOperativaDatosG[];
}

interface DefectoAgregadoSemanaRow {
  def_depto_id: number;
  year_week: number | bigint;
  total_pares: number | bigint | string;
}

interface TopDefectoRawRow {
  def_depto_id: number;
  defecto_id: number;
  clave: number;
  nombre: string;
  year_week: number | bigint;
  total_pares: number | bigint | string;
  total_incidencias: number | bigint | string;
}

function evaluarCelda(
  sem: SemanaOperativaInfo,
  prodRow: { produccionPares: number } | undefined,
  paresDefectuosos: number,
  metaDefectoPct: number | null
): CeldaSemanaDepto {
  if (!prodRow) {
    return {
      anioIso: sem.anioIso,
      semanaIso: sem.semanaIso,
      yearWeek: sem.yearWeek,
      codigo: sem.codigo,
      estadoProduccion: "SIN_CAPTURA",
      produccionPares: null,
      paresDefectuosos,
      porcentajeDefecto: null,
      metaDefectoPct,
      cumpleMeta: null,
      inconsistencia: paresDefectuosos > 0 ? "SIN_PRODUCCION_CON_DEFECTOS" : "NINGUNA",
    };
  }

  if (prodRow.produccionPares === 0) {
    const pct = paresDefectuosos === 0 ? 0 : null;
    return {
      anioIso: sem.anioIso,
      semanaIso: sem.semanaIso,
      yearWeek: sem.yearWeek,
      codigo: sem.codigo,
      estadoProduccion: "CAPTURADA_CERO",
      produccionPares: 0,
      paresDefectuosos,
      porcentajeDefecto: pct,
      metaDefectoPct,
      cumpleMeta: pct !== null && metaDefectoPct !== null ? pct <= metaDefectoPct : null,
      inconsistencia: paresDefectuosos > 0 ? "PRODUCCION_CERO_CON_DEFECTOS" : "NINGUNA",
    };
  }

  const pct = Number(((paresDefectuosos / prodRow.produccionPares) * 100).toFixed(2));
  return {
    anioIso: sem.anioIso,
    semanaIso: sem.semanaIso,
    yearWeek: sem.yearWeek,
    codigo: sem.codigo,
    estadoProduccion: "CAPTURADA_POSITIVA",
    produccionPares: prodRow.produccionPares,
    paresDefectuosos,
    porcentajeDefecto: pct,
    metaDefectoPct,
    cumpleMeta: metaDefectoPct !== null ? pct <= metaDefectoPct : null,
    inconsistencia: "NINGUNA",
  };
}

export class AcumuladoSemanalService {
  async obtenerAcumuladoSemanal(params: {
    usuarioId: number;
    anioIso?: number;
    semanaIso?: number;
    lineaId?: number;
    semanasVentana?: number[];
  }): Promise<AcumuladoSemanalResponse> {
    const { objetivo, enCursoPlanta } = resolverSemanaObjetivoJunta(
      params.anioIso,
      params.semanaIso
    );
    const ultimaSemanaConsultable = desplazarSemanaOperativa(
      enCursoPlanta.anioIso,
      enCursoPlanta.semanaIso,
      -1
    );
    const { lineasDisponibles, lineaActiva } = await resolverLineaActivaDatosG(params.lineaId);

    const semMenos1 = desplazarSemanaOperativa(objetivo.anioIso, objetivo.semanaIso, -1);

    // El acumulado no depende de la semana seleccionada: cubre el año completo
    // si ya terminó, o hasta la semana operativa actual si sigue en curso.
    const hastaSemanaAcumulado =
      objetivo.anioIso < ultimaSemanaConsultable.anioIso
        ? getMaxSemanasIsoEnAnio(objetivo.anioIso)
        : objetivo.anioIso === ultimaSemanaConsultable.anioIso
          ? ultimaSemanaConsultable.semanaIso
          : objetivo.semanaIso;
    const hastaYearWeekAcumulado = objetivo.anioIso * 100 + hastaSemanaAcumulado;

    // Semanas del año objetivo 1..S para cálculo exacto del acumulado anual y ventana móvil del mismo año
    const semanasAnioHastaObjetivo: SemanaOperativaInfo[] = [];
    for (let w = 1; w <= objetivo.semanaIso; w++) {
      const r = getRangoSemanaIsoUtc(objetivo.anioIso, w);
      semanasAnioHastaObjetivo.push({
        ...r,
        yearWeek: objetivo.anioIso * 100 + w,
      });
    }

    const semanasAnioAcumulado: SemanaOperativaInfo[] = [];
    for (let w = 1; w <= hastaSemanaAcumulado; w++) {
      const r = getRangoSemanaIsoUtc(objetivo.anioIso, w);
      semanasAnioAcumulado.push({ ...r, yearWeek: objetivo.anioIso * 100 + w });
    }

    const sem1AnioActual = semanasAnioHastaObjetivo[0]!;
    const inicioConsultaDefectosUtc = sem1AnioActual.inicioUtc;
    const finConsultaDefectosUtc = semanasAnioAcumulado.at(-1)!.finUtc;

    const minYearWeekNecesario = sem1AnioActual.yearWeek;

    const [
      capacidades,
      configsResueltas,
      vigenciasDb,
      produccionesDb,
      defectosPorSemanaRows,
      topDefectosRawRows,
    ] = await Promise.all([
      obtenerCapacidadesDatosG(params.usuarioId),
      resolverConfiguracionDepartamentosEnSemana(objetivo.yearWeek, lineaActiva?.id),
      prisma.configuracionReporteDeptoVigencia.findMany({
        where: {
          vigenteDesdeYearWeek: { lte: hastaYearWeekAcumulado },
        },
        orderBy: [{ claveDeptoReporte: "asc" }, { vigenteDesdeYearWeek: "desc" }],
        select: {
          claveDeptoReporte: true,
          vigenteDesdeYearWeek: true,
          metaDefectoPct: true,
        },
      }),
      prisma.produccionSemanalDepartamento.findMany({
        where: {
          yearWeek: {
            gte: minYearWeekNecesario,
            lte: hastaYearWeekAcumulado,
          },
        },
        select: {
          yearWeek: true,
          claveDeptoReporte: true,
          produccionPares: true,
        },
      }),
      prisma.$queryRaw<DefectoAgregadoSemanaRow[]>`
        SELECT
          id_det.def_depto_id AS def_depto_id,
          YEARWEEK(DATE_SUB(DATE_SUB(ic.fecha_inspeccion, INTERVAL 6 HOUR), INTERVAL 2 DAY), 3) AS year_week,
          COALESCE(SUM(id_det.pares_defectuosos), 0) AS total_pares
        FROM inspecciones_detalle id_det
        INNER JOIN inspecciones_cabecera ic ON ic.id = id_det.inspeccion_id
        WHERE id_det.eliminado_en IS NULL
          AND ic.eliminado_en IS NULL
          AND ic.fecha_inspeccion >= ${inicioConsultaDefectosUtc}
          AND ic.fecha_inspeccion < ${finConsultaDefectosUtc}
        GROUP BY id_det.def_depto_id, year_week
      `,
      prisma.$queryRaw<TopDefectoRawRow[]>`
        SELECT
          id_det.def_depto_id AS def_depto_id,
          id_det.defecto_id AS defecto_id,
          d.clave AS clave,
          d.defecto AS nombre,
          YEARWEEK(DATE_SUB(DATE_SUB(ic.fecha_inspeccion, INTERVAL 6 HOUR), INTERVAL 2 DAY), 3) AS year_week,
          COALESCE(SUM(id_det.pares_defectuosos), 0) AS total_pares,
          COUNT(id_det.id) AS total_incidencias
        FROM inspecciones_detalle id_det
        INNER JOIN inspecciones_cabecera ic ON ic.id = id_det.inspeccion_id
        INNER JOIN defectos d ON d.id = id_det.defecto_id
        WHERE id_det.eliminado_en IS NULL
          AND ic.eliminado_en IS NULL
          AND ic.fecha_inspeccion >= ${semMenos1.inicioUtc}
          AND ic.fecha_inspeccion < ${objetivo.finUtc}
        GROUP BY id_det.def_depto_id, id_det.defecto_id, d.clave, d.defecto, year_week
      `,
    ]);

    // Índices rápidos en memoria
    // Map: `${claveDeptoReporte}|${yearWeek}` -> { produccionPares }
    const prodMap = new Map<string, { produccionPares: number }>();
    for (const p of produccionesDb) {
      prodMap.set(`${p.claveDeptoReporte}|${p.yearWeek}`, {
        produccionPares: p.produccionPares,
      });
    }

    // Map: `${defDeptoId}|${yearWeek}` -> totalPares
    const defectosMap = new Map<string, number>();
    for (const row of defectosPorSemanaRows) {
      const yw = Number(row.year_week);
      const pares = Number(row.total_pares) || 0;
      defectosMap.set(`${row.def_depto_id}|${yw}`, pares);
    }

    // Top defectos agrupados por deptoId -> defectoId -> { actual, anterior, incidenciasActual }
    const topPorDeptoMap = new Map<
      number,
      Map<
        number,
        {
          defectoId: number;
          clave: number;
          nombre: string;
          paresActual: number;
          paresAnterior: number;
          incidenciasActual: number;
        }
      >
    >();

    for (const r of topDefectosRawRows) {
      const deptoId = Number(r.def_depto_id);
      const defId = Number(r.defecto_id);
      const yw = Number(r.year_week);
      const pares = Number(r.total_pares) || 0;
      const inc = Number(r.total_incidencias) || 0;

      if (!topPorDeptoMap.has(deptoId)) {
        topPorDeptoMap.set(deptoId, new Map());
      }
      const defMap = topPorDeptoMap.get(deptoId)!;
      if (!defMap.has(defId)) {
        defMap.set(defId, {
          defectoId: defId,
          clave: Number(r.clave),
          nombre: r.nombre,
          paresActual: 0,
          paresAnterior: 0,
          incidenciasActual: 0,
        });
      }
      const entry = defMap.get(defId)!;
      if (yw === objetivo.yearWeek) {
        entry.paresActual += pares;
        entry.incidenciasActual += inc;
      } else if (yw === semMenos1.yearWeek) {
        entry.paresAnterior += pares;
      }
    }

    const configsIncluidas = configsResueltas.filter(debeParticiparEnReporteHistorico);

    // Vigencias históricas ordenadas por departamento (<= semana objetivo)
    const vigenciasPorClave = new Map<string, VigenciaMetaItem[]>();
    for (const v of vigenciasDb) {
      const lista = vigenciasPorClave.get(v.claveDeptoReporte) || [];
      lista.push({
        vigenteDesdeYearWeek: v.vigenteDesdeYearWeek,
        metaDefectoPct: Number(v.metaDefectoPct),
      });
      vigenciasPorClave.set(v.claveDeptoReporte, lista);
    }

    // Verificar metas obligatorias para todos los departamentos incluidos en semana objetivo
    const departamentosSinMeta = configsIncluidas
      .filter((c) => c.metaDefectoPct === null)
      .map((c) => c.nombre);
    const metasCompletas = configsIncluidas.length > 0 && departamentosSinMeta.length === 0;

    // Ventana de semanas del MISMO AÑO:
    // Si viene `semanasVentana`, usar exactamente esas semanas (+ objetivo);
    // si no, incluir la semana objetivo y hasta las últimas 3 semanas anteriores con registros.
    let ventana4: SemanaOperativaInfo[];
    if (params.semanasVentana && params.semanasVentana.length > 0) {
      const setVentana = new Set(params.semanasVentana);
      setVentana.add(objetivo.semanaIso);
      ventana4 = semanasAnioHastaObjetivo.filter((s) => setVentana.has(s.semanaIso));
      if (ventana4.length === 0) {
        ventana4 = [objetivo];
      }
    } else {
      const anterioresConRegistros: SemanaOperativaInfo[] = [];
      for (let i = semanasAnioHastaObjetivo.length - 2; i >= 0 && anterioresConRegistros.length < 3; i--) {
        const semCand = semanasAnioHastaObjetivo[i]!;
        const tieneRegistros = configsIncluidas.some((cfg) => {
          if (prodMap.has(`${cfg.claveDeptoReporte}|${semCand.yearWeek}`)) return true;
          if (cfg.departamentoId !== null && (defectosMap.get(`${cfg.departamentoId}|${semCand.yearWeek}`) || 0) > 0) {
            return true;
          }
          return false;
        });
        if (tieneRegistros) {
          anterioresConRegistros.unshift(semCand);
        }
      }
      ventana4 = [...anterioresConRegistros, objetivo];
    }

    const semanasEnVentanaSet = new Set(ventana4.map((s) => s.semanaIso));
    const semanasDisponiblesAnteriores = semanasAnioHastaObjetivo
      .filter((s) => !semanasEnVentanaSet.has(s.semanaIso) && s.semanaIso < objetivo.semanaIso)
      .filter((s) =>
        configsIncluidas.some((cfg) => {
          if (prodMap.has(`${cfg.claveDeptoReporte}|${s.yearWeek}`)) return true;
          if (cfg.departamentoId !== null && (defectosMap.get(`${cfg.departamentoId}|${s.yearWeek}`) || 0) > 0) {
            return true;
          }
          return false;
        })
      )
      .map((s) => s.semanaIso);

    // Entradas (producción > 0, meta vigente) de todos los departamentos para el acumulado TOTAL GENERAL
    const acumuladoGlobalEntradas: Array<{
      produccionPares: number;
      metaDefectoPct: number | null;
    }> = [];

    // Construir filas de la tabla principal
    const filasDepartamentos: FilaDepartamentoAcumulado[] = configsIncluidas.map((cfg) => {
      const getDefectos = (yw: number) =>
        cfg.departamentoId !== null ? defectosMap.get(`${cfg.departamentoId}|${yw}`) || 0 : 0;
      const cuatroSemanas = ventana4.map((sem) => {
        const metaSem = resolverMetaVigenteEnSemana(
          vigenciasPorClave,
          cfg.claveDeptoReporte,
          sem.yearWeek
        );
        return evaluarCelda(
          sem,
          prodMap.get(`${cfg.claveDeptoReporte}|${sem.yearWeek}`),
          getDefectos(sem.yearWeek),
          metaSem
        );
      });

      const celdaActual = cuatroSemanas[cuatroSemanas.length - 1]!;
      const celdaAnterior =
        cuatroSemanas.length >= 2 ? cuatroSemanas[cuatroSemanas.length - 2]! : null;

      // Acumulado anual 1..S con rastreo explícito de semanas incompletas o inconsistentes
      // y meta anual ponderada por producción usando la meta vigente de cada semana operativa
      let produccionAcumulada = 0;
      let defectosConProduccionValida = 0;
      let defectosSinProduccion = 0;
      let defectosEnProduccionCero = 0;
      let semanasCapturadasCount = 0;
      const semanasIncompletas: SemanaIncompletaDetalle[] = [];
      const entradasPonderacionDepto: Array<{
        produccionPares: number;
        metaDefectoPct: number | null;
      }> = [];

      for (const semAnio of ventana4) {
        const pRow = prodMap.get(`${cfg.claveDeptoReporte}|${semAnio.yearWeek}`);
        const defSem = getDefectos(semAnio.yearWeek);

        if (!pRow) {
          if (defSem > 0) {
            defectosSinProduccion += defSem;
            semanasIncompletas.push({
              anioIso: semAnio.anioIso,
              semanaIso: semAnio.semanaIso,
              yearWeek: semAnio.yearWeek,
              defectosPares: defSem,
              motivo: "SIN_PRODUCCION",
            });
          }
        } else {
          semanasCapturadasCount += 1;
          produccionAcumulada += pRow.produccionPares;
          if (pRow.produccionPares === 0 && defSem > 0) {
            defectosEnProduccionCero += defSem;
            semanasIncompletas.push({
              anioIso: semAnio.anioIso,
              semanaIso: semAnio.semanaIso,
              yearWeek: semAnio.yearWeek,
              defectosPares: defSem,
              motivo: "PRODUCCION_CERO_CON_DEFECTOS",
            });
          } else {
            defectosConProduccionValida += defSem;
            if (pRow.produccionPares > 0) {
              const metaSemAnio = resolverMetaVigenteEnSemana(
                vigenciasPorClave,
                cfg.claveDeptoReporte,
                semAnio.yearWeek
              );
              const entrada = {
                produccionPares: pRow.produccionPares,
                metaDefectoPct: metaSemAnio,
              };
              entradasPonderacionDepto.push(entrada);
              acumuladoGlobalEntradas.push(entrada);
            }
          }
        }
      }

      const defectosTotalesPeriodo =
        defectosConProduccionValida + defectosSinProduccion + defectosEnProduccionCero;
      const porcentajeAcumulado =
        produccionAcumulada > 0
          ? Number(((defectosConProduccionValida / produccionAcumulada) * 100).toFixed(2))
          : null;
      const acumuladoCompleto = semanasCapturadasCount > 0 && semanasIncompletas.length === 0;
      const metaPonderadaDepto = calcularMetaPonderadaPorProduccion(entradasPonderacionDepto);
      const metaAcumuladaPonderadaPct = metaPonderadaDepto.completa
        ? metaPonderadaDepto.metaPonderadaPct
        : null;

      // Top 3 determinista S vs S-1 (solo defectos con paresActual > 0 en semana S)
      let topDefectos: TopDefectoComparativoItem[] = [];
      if (cfg.departamentoId !== null && celdaActual.paresDefectuosos > 0) {
        const candidatos = Array.from(topPorDeptoMap.get(cfg.departamentoId)?.values() || []).filter(
          (item) => item.paresActual > 0
        );
        candidatos.sort((a, b) => {
          if (b.paresActual !== a.paresActual) return b.paresActual - a.paresActual;
          if (b.incidenciasActual !== a.incidenciasActual) return b.incidenciasActual - a.incidenciasActual;
          if (b.paresAnterior !== a.paresAnterior) return b.paresAnterior - a.paresAnterior;
          return a.clave - b.clave;
        });

        topDefectos = candidatos.slice(0, 3).map((c, idx) => ({
          posicion: (idx + 1) as 1 | 2 | 3,
          defectoId: c.defectoId,
          clave: c.clave,
          nombre: c.nombre,
          paresActual: c.paresActual,
          paresAnterior: c.paresAnterior,
          incidenciasActual: c.incidenciasActual,
          esNuevo: c.paresAnterior === 0,
          comparativoTexto: `${c.paresActual} / ${c.paresAnterior}`,
        }));
      }

      const variacionDefectosPares =
        celdaActual.paresDefectuosos - (celdaAnterior?.paresDefectuosos ?? 0);
      const variacionPorcentajePuntos =
        celdaActual.porcentajeDefecto !== null &&
        celdaAnterior !== null &&
        celdaAnterior.porcentajeDefecto !== null
          ? Number((celdaActual.porcentajeDefecto - celdaAnterior.porcentajeDefecto).toFixed(2))
          : null;

      return {
        claveDeptoReporte: cfg.claveDeptoReporte,
        departamentoId: cfg.departamentoId,
        codigo: cfg.codigo,
        nombre: cfg.nombre,
        esExternoSinCatalogo: cfg.esExternoSinCatalogo,
        ordenReporte: cfg.ordenReporte,
        metaDefectoPct: cfg.metaDefectoPct,
        vigenteDesdeYearWeek: cfg.vigenteDesdeYearWeek,
        estadoProduccionActual: celdaActual.estadoProduccion,
        produccionActual: celdaActual.produccionPares,
        defectosActual: celdaActual.paresDefectuosos,
        porcentajeActual: celdaActual.porcentajeDefecto,
        inconsistenciaActual: celdaActual.inconsistencia,
        cumpleMetaActual: celdaActual.cumpleMeta,
        estadoProduccionAnterior: celdaAnterior?.estadoProduccion ?? "SIN_CAPTURA",
        produccionAnterior: celdaAnterior?.produccionPares ?? null,
        defectosAnterior: celdaAnterior?.paresDefectuosos ?? 0,
        porcentajeAnterior: celdaAnterior?.porcentajeDefecto ?? null,
        variacionDefectosPares,
        variacionPorcentajePuntos,
        cuatroSemanas,
        acumulado: {
          anioIso: objetivo.anioIso,
          desdeSemanaIso: ventana4[0]?.semanaIso ?? objetivo.semanaIso,
          hastaSemanaIso: objetivo.semanaIso,
          produccionAcumulada,
          defectosConProduccionValida,
          defectosSinProduccion,
          defectosEnProduccionCero,
          defectosTotalesPeriodo,
          porcentajeAcumulado,
          metaAcumuladaPonderadaPct,
          metaAcumuladaCompleta: metaPonderadaDepto.completa,
          semanasSinMetaCount: metaPonderadaDepto.entradasSinMeta,
          cumpleMetaAcumulado:
            porcentajeAcumulado !== null && metaAcumuladaPonderadaPct !== null
              ? porcentajeAcumulado <= metaAcumuladaPonderadaPct
              : null,
          acumuladoCompleto,
          semanasCapturadasCount,
          semanasIncompletas,
        },
        topDefectos,
      };
    });

    // Fila TOTAL GENERAL sobre departamentos incluidos (metas ponderadas por producción)
    const cuatroSemanasTotales = ventana4.map((sem, idx) => {
      let sumaProd = 0;
      let conCapturaCount = 0;
      let sumaDefectos = 0;
      const entradasPonderacionSemana: Array<{
        produccionPares: number;
        metaDefectoPct: number | null;
      }> = [];

      for (const fila of filasDepartamentos) {
        const celda = fila.cuatroSemanas[idx]!;
        sumaDefectos += celda.paresDefectuosos;
        if (celda.produccionPares !== null) {
          sumaProd += celda.produccionPares;
          conCapturaCount += 1;
          if (celda.produccionPares > 0) {
            entradasPonderacionSemana.push({
              produccionPares: celda.produccionPares,
              metaDefectoPct: celda.metaDefectoPct,
            });
          }
        }
      }

      const capturaCompleta =
        filasDepartamentos.length > 0 && conCapturaCount === filasDepartamentos.length;
      const produccionTotal = conCapturaCount > 0 ? sumaProd : null;
      const porcentajeDefecto =
        produccionTotal !== null && produccionTotal > 0
          ? Number(((sumaDefectos / produccionTotal) * 100).toFixed(2))
          : produccionTotal === 0 && sumaDefectos === 0
            ? 0
            : null;
      const metaPonderadaSemana = calcularMetaPonderadaPorProduccion(entradasPonderacionSemana);
      const metaDefectoPct = metaPonderadaSemana.completa
        ? metaPonderadaSemana.metaPonderadaPct
        : null;
      const cumpleMeta =
        porcentajeDefecto !== null && metaDefectoPct !== null
          ? porcentajeDefecto <= metaDefectoPct
          : null;

      return {
        anioIso: sem.anioIso,
        semanaIso: sem.semanaIso,
        yearWeek: sem.yearWeek,
        codigo: sem.codigo,
        produccionTotal,
        defectosTotal: sumaDefectos,
        porcentajeDefecto,
        metaDefectoPct,
        cumpleMeta,
        capturaCompleta,
      };
    });

    const totalSemActual = cuatroSemanasTotales[cuatroSemanasTotales.length - 1]!;
    const totalSemAnterior =
      cuatroSemanasTotales.length >= 2
        ? cuatroSemanasTotales[cuatroSemanasTotales.length - 2]!
        : null;
    const metaGeneralPct = totalSemActual.metaDefectoPct;
    const departamentosConCapturaActualCount = filasDepartamentos.filter(
      (f) => f.produccionActual !== null
    ).length;

    const totalProdAcumulada = filasDepartamentos.reduce(
      (acc, f) => acc + f.acumulado.produccionAcumulada,
      0
    );
    const totalDefConProdValida = filasDepartamentos.reduce(
      (acc, f) => acc + f.acumulado.defectosConProduccionValida,
      0
    );
    const totalDefSinProd = filasDepartamentos.reduce(
      (acc, f) => acc + f.acumulado.defectosSinProduccion,
      0
    );
    const totalDefProdCero = filasDepartamentos.reduce(
      (acc, f) => acc + f.acumulado.defectosEnProduccionCero,
      0
    );
    const totalDefPeriodo = totalDefConProdValida + totalDefSinProd + totalDefProdCero;
    const deptosConAcumuladoIncompleto = filasDepartamentos
      .filter((f) => !f.acumulado.acumuladoCompleto)
      .map((f) => f.nombre);
    const porcentajeAcumuladoGlobal =
      totalProdAcumulada > 0
        ? Number(((totalDefConProdValida / totalProdAcumulada) * 100).toFixed(2))
        : null;
    const acumuladoGlobalCompleto =
      filasDepartamentos.length > 0 && deptosConAcumuladoIncompleto.length === 0;
    const metaPonderadaGlobal = calcularMetaPonderadaPorProduccion(acumuladoGlobalEntradas);
    const metaAcumuladaPonderadaGlobalPct = metaPonderadaGlobal.completa
      ? metaPonderadaGlobal.metaPonderadaPct
      : null;

    const pendientesIdentificacion: PendienteIdentificacionItem[] = [];

    // Construir alertas operativas claras para la UI
    const alertas: AlertaOperativaDatosG[] = [];

    if (!metasCompletas) {
      alertas.push({
        tipo: "METAS_INCOMPLETAS",
        severidad: "warning",
        mensaje:
          "Configuración de metas incompleta: la Meta General se oculta hasta asignar meta a todos los departamentos incluidos.",
        detalles: departamentosSinMeta,
      });
    }

    const deptosSinProdActual = filasDepartamentos
      .filter((f) => f.estadoProduccionActual === "SIN_CAPTURA")
      .map((f) => f.nombre);
    if (deptosSinProdActual.length > 0) {
      alertas.push({
        tipo: "PRODUCCION_PENDIENTE_SEMANA_ACTUAL",
        severidad: "info",
        mensaje: `Producción manual pendiente de capturar en ${deptosSinProdActual.length} departamento(s) para la ${objetivo.codigo}.`,
        detalles: deptosSinProdActual,
      });
    }

    const deptosCeroInconsistente = filasDepartamentos
      .filter((f) => f.inconsistenciaActual === "PRODUCCION_CERO_CON_DEFECTOS")
      .map((f) => `${f.nombre} (${f.defectosActual} pares con defecto y producción 0)`);
    if (deptosCeroInconsistente.length > 0) {
      alertas.push({
        tipo: "INCONSISTENCIA_PRODUCCION_CERO",
        severidad: "error",
        mensaje:
          "Inconsistencia detectada: existen departamentos con producción capturada en 0 pero con defectos registrados en la semana.",
        detalles: deptosCeroInconsistente,
      });
    }

    const deptosConDefSinProdAcum = filasDepartamentos.filter(
      (f) => f.acumulado.semanasIncompletas.length > 0
    );
    if (deptosConDefSinProdAcum.length > 0) {
      alertas.push({
        tipo: "ACUMULADO_INCOMPLETO",
        severidad: "warning",
        mensaje:
          "Acumulado parcial: existen semanas con defectos registrados pero sin producción válida capturada.",
        detalles: deptosConDefSinProdAcum.map(
          (f) =>
            `${f.nombre}: ${
              f.acumulado.defectosSinProduccion + f.acumulado.defectosEnProduccionCero
            } pares en semanas [${f.acumulado.semanasIncompletas
              .map((s) => `S${String(s.semanaIso).padStart(2, "0")}`)
              .join(", ")}]`
        ),
      });
    }

    return {
      lineaActiva,
      lineasDisponibles,
      semanaObjetivo: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        codigo: objetivo.codigo,
        fechaInicio: objetivo.fechaInicio,
        fechaFin: objetivo.fechaFin,
        label: objetivo.label,
        maxSemanasAnio: getMaxSemanasIsoEnAnio(objetivo.anioIso),
      },
      semanaAnterior: {
        anioIso: semMenos1.anioIso,
        semanaIso: semMenos1.semanaIso,
        yearWeek: semMenos1.yearWeek,
        codigo: semMenos1.codigo,
        fechaInicio: semMenos1.fechaInicio,
        fechaFin: semMenos1.fechaFin,
        label: semMenos1.label,
      },
      semanaEnCursoPlanta: {
        anioIso: enCursoPlanta.anioIso,
        semanaIso: enCursoPlanta.semanaIso,
        yearWeek: enCursoPlanta.yearWeek,
        codigo: enCursoPlanta.codigo,
        fechaInicio: enCursoPlanta.fechaInicio,
        fechaFin: enCursoPlanta.fechaFin,
        label: enCursoPlanta.label,
      },
      ventanaCuatroSemanas: ventana4.map((s, idx) => ({
        anioIso: s.anioIso,
        semanaIso: s.semanaIso,
        yearWeek: s.yearWeek,
        codigo: s.codigo,
        fechaInicio: s.fechaInicio,
        fechaFin: s.fechaFin,
        esSemanaActual: idx === ventana4.length - 1,
        esSemanaAnterior: ventana4.length >= 2 && idx === ventana4.length - 2,
      })),
      semanasDisponiblesAnteriores,
      capacidades,
      configuracionMetas: {
        completa: metasCompletas,
        departamentosSinMeta,
        metaGeneralPct,
      },
      departamentos: filasDepartamentos,
      totales: {
        departamentosIncluidosCount: filasDepartamentos.length,
        departamentosConCapturaActualCount,
        capturaSemanaActualCompleta:
          filasDepartamentos.length > 0 &&
          departamentosConCapturaActualCount === filasDepartamentos.length,
        produccionActual: totalSemActual.produccionTotal,
        defectosActual: totalSemActual.defectosTotal,
        porcentajeActual: totalSemActual.porcentajeDefecto,
        produccionAnterior: totalSemAnterior?.produccionTotal ?? null,
        defectosAnterior: totalSemAnterior?.defectosTotal ?? 0,
        porcentajeAnterior: totalSemAnterior?.porcentajeDefecto ?? null,
        variacionDefectosPares:
          totalSemActual.defectosTotal - (totalSemAnterior?.defectosTotal ?? 0),
        variacionPorcentajePuntos:
          totalSemActual.porcentajeDefecto !== null &&
          totalSemAnterior !== null &&
          totalSemAnterior.porcentajeDefecto !== null
            ? Number(
                (totalSemActual.porcentajeDefecto - totalSemAnterior.porcentajeDefecto).toFixed(2)
              )
            : null,
        metaGeneralPct,
        cumpleMetaGeneralActual: totalSemActual.cumpleMeta,
        cuatroSemanas: cuatroSemanasTotales,
        acumulado: {
          anioIso: objetivo.anioIso,
          desdeSemanaIso: ventana4[0]?.semanaIso ?? objetivo.semanaIso,
          hastaSemanaIso: objetivo.semanaIso,
          produccionAcumulada: totalProdAcumulada,
          defectosConProduccionValida: totalDefConProdValida,
          defectosSinProduccion: totalDefSinProd,
          defectosEnProduccionCero: totalDefProdCero,
          defectosTotalesPeriodo: totalDefPeriodo,
          porcentajeAcumulado: porcentajeAcumuladoGlobal,
          metaAcumuladaPonderadaPct: metaAcumuladaPonderadaGlobalPct,
          metaAcumuladaCompleta: metaPonderadaGlobal.completa,
          semanasSinMetaCount: metaPonderadaGlobal.entradasSinMeta,
          cumpleMetaGeneralAcumulado:
            porcentajeAcumuladoGlobal !== null && metaAcumuladaPonderadaGlobalPct !== null
              ? porcentajeAcumuladoGlobal <= metaAcumuladaPonderadaGlobalPct
              : null,
          acumuladoCompleto: acumuladoGlobalCompleto,
          departamentosConAcumuladoIncompleto: deptosConAcumuladoIncompleto,
        },
      },
      pendientesIdentificacion,
      alertas,
    };
  }
}

export const acumuladoSemanalService = new AcumuladoSemanalService();
