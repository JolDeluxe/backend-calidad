import { BadRequestError } from "../../utils/errors";
import {
  esFechaIsoValida,
  getIsoYearAndWeek,
  getPartesFechaMexico,
  getRangoMesUtc,
  getRangoPersonalizadoUtc,
  NOMBRES_MESES_ES,
} from "../../utils/timezone";
import {
  desplazarSemanaOperativa,
  resolverSemanaDefaultKpis,
  resolverSemanaObjetivoJunta,
  type SemanaOperativaInfo,
  validarYObtenerSemanaOperativa,
} from "../datos-g/services/datos-g-calendario.utils";

export type PeriodoKpis = "semana" | "mes" | "rango";

export interface SemanaSolapadaKpis {
  anioIso: number;
  semanaIso: number;
  yearWeek: number;
  diasSolapados: number;
  factor: number;
  info: SemanaOperativaInfo;
}

export interface PeriodoKpisResuelto {
  periodo: PeriodoKpis;
  inicioUtc: Date;
  finUtc: Date;
  fechaInicio: string;
  fechaFin: string;
  anioReferencia: number;
  semanaReferencia: SemanaOperativaInfo;
  enCursoPlanta: SemanaOperativaInfo;
  label: string;
  labelCorto: string;
  anio?: number;
  mes?: number;
  semanasSolapadas: SemanaSolapadaKpis[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function formatearDdMmYyyy(fechaIso: string): string {
  const [y, m, d] = fechaIso.split("-");
  if (!y || !m || !d) return fechaIso;
  return `${d}/${m}/${y}`;
}

function sumarDiasIso(fechaIso: string, deltaDias: number): string {
  const [y, m, d] = fechaIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDias));
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Calcula las semanas operativas (Miércoles a Martes) que se solapan con `[inicioUtc, finUtc)`
 * y la proporción exacta de días (`diasSolapados / 7`) de cada semana dentro del rango.
 */
export function calcularSemanasSolapadas(
  inicioUtc: Date,
  finUtc: Date
): SemanaSolapadaKpis[] {
  if (finUtc.getTime() <= inicioUtc.getTime()) {
    return [];
  }

  const semInicio = getIsoYearAndWeek(inicioUtc);
  let actual = validarYObtenerSemanaOperativa(semInicio.anioIso, semInicio.semanaIso);
  const resultado: SemanaSolapadaKpis[] = [];

  while (actual.inicioUtc.getTime() < finUtc.getTime()) {
    const overlapStart = Math.max(actual.inicioUtc.getTime(), inicioUtc.getTime());
    const overlapEnd = Math.min(actual.finUtc.getTime(), finUtc.getTime());
    const diasSolapados = Math.round((overlapEnd - overlapStart) / MS_PER_DAY);

    if (diasSolapados > 0) {
      resultado.push({
        anioIso: actual.anioIso,
        semanaIso: actual.semanaIso,
        yearWeek: actual.yearWeek,
        diasSolapados,
        factor: diasSolapados / 7,
        info: actual,
      });
    }

    actual = desplazarSemanaOperativa(actual.anioIso, actual.semanaIso, 1);
  }

  return resultado;
}

/**
 * Resuelve el periodo de consulta para KPIs y Análisis Defectos × Modelos
 * soportando `semana` (por defecto), `mes` (año + mes calendario) y `rango` (`fechaDesde`..`fechaHasta`).
 */
export function resolverPeriodoKpis(
  params: {
    periodo?: PeriodoKpis;
    anioIso?: number;
    semanaIso?: number;
    anio?: number;
    mes?: number;
    fechaDesde?: string;
    fechaHasta?: string;
  },
  now: Date = new Date()
): PeriodoKpisResuelto {
  const periodo: PeriodoKpis = params.periodo ?? "semana";

  if (periodo === "semana") {
    const { objetivo, enCursoPlanta } = resolverSemanaDefaultKpis(
      params.anioIso,
      params.semanaIso,
      now
    );

    return {
      periodo: "semana",
      inicioUtc: objetivo.inicioUtc,
      finUtc: objetivo.finUtc,
      fechaInicio: objetivo.fechaInicio,
      fechaFin: objetivo.fechaFin,
      anioReferencia: objetivo.anioIso,
      semanaReferencia: objetivo,
      enCursoPlanta,
      label: objetivo.label,
      labelCorto: `Semana ${objetivo.semanaIso} · ${objetivo.anioIso}`,
      semanasSolapadas: [
        {
          anioIso: objetivo.anioIso,
          semanaIso: objetivo.semanaIso,
          yearWeek: objetivo.yearWeek,
          diasSolapados: 7,
          factor: 1,
          info: objetivo,
        },
      ],
    };
  }

  if (periodo === "mes") {
    const partesHoy = getPartesFechaMexico(now);
    const anio = params.anio ?? partesHoy.anio;
    const mes = params.mes ?? partesHoy.mes;

    if (anio < 2020 || anio > 2100) {
      throw new BadRequestError("El año debe estar entre 2020 y 2100.");
    }
    if (mes < 1 || mes > 12) {
      throw new BadRequestError("El mes debe estar entre 1 y 12.");
    }

    const { inicioUtc, finUtc } = getRangoMesUtc(anio, mes);
    const fechaInicio = `${String(anio).padStart(4, "0")}-${String(mes).padStart(2, "0")}-01`;
    const ultimoDiaMesUtc = new Date(Date.UTC(anio, mes, 0));
    const fechaFin = `${String(anio).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(ultimoDiaMesUtc.getUTCDate()).padStart(2, "0")}`;

    const semanasSolapadas = calcularSemanasSolapadas(inicioUtc, finUtc);
    const ultimaSolapada = semanasSolapadas[semanasSolapadas.length - 1]?.info;
    const { objetivo: ultimaConcluida, enCursoPlanta } = resolverSemanaObjetivoJunta(
      undefined,
      undefined,
      now
    );
    const semanaReferencia = ultimaSolapada ?? ultimaConcluida;
    const nombreMes = NOMBRES_MESES_ES[mes] ?? String(mes);

    return {
      periodo: "mes",
      inicioUtc,
      finUtc,
      fechaInicio,
      fechaFin,
      anioReferencia: anio,
      semanaReferencia,
      enCursoPlanta,
      label: `${nombreMes} ${anio}`,
      labelCorto: `${nombreMes} · ${anio}`,
      anio,
      mes,
      semanasSolapadas,
    };
  }

  // periodo === "rango"
  const { objetivo: ultimaConcluida, enCursoPlanta } = resolverSemanaObjetivoJunta(
    undefined,
    undefined,
    now
  );
  const fechaDesde = params.fechaDesde ?? ultimaConcluida.fechaInicio;
  const fechaHasta = params.fechaHasta ?? ultimaConcluida.fechaFin;

  if (!esFechaIsoValida(fechaDesde) || !esFechaIsoValida(fechaHasta)) {
    throw new BadRequestError("Las fechas del rango deben tener formato válido AAAA-MM-DD.");
  }
  if (fechaDesde > fechaHasta) {
    throw new BadRequestError("La fecha inicial no puede ser mayor que la fecha final.");
  }

  const { inicioUtc, finUtc } = getRangoPersonalizadoUtc(fechaDesde, fechaHasta);
  if (!inicioUtc || !finUtc) {
    throw new BadRequestError("No fue posible resolver el rango de fechas solicitado.");
  }

  const semanasSolapadas = calcularSemanasSolapadas(inicioUtc, finUtc);
  const ultimaSolapada = semanasSolapadas[semanasSolapadas.length - 1]?.info;
  const semanaReferencia = ultimaSolapada ?? ultimaConcluida;
  const anioDesde = Number(fechaDesde.slice(0, 4));

  return {
    periodo: "rango",
    inicioUtc,
    finUtc,
    fechaInicio: fechaDesde,
    fechaFin: fechaHasta,
    anioReferencia: Number.isFinite(anioDesde) ? anioDesde : semanaReferencia.anioIso,
    semanaReferencia,
    enCursoPlanta,
    label: `Del ${formatearDdMmYyyy(fechaDesde)} al ${formatearDdMmYyyy(fechaHasta)}`,
    labelCorto: `${formatearDdMmYyyy(fechaDesde)} – ${formatearDdMmYyyy(fechaHasta)}`,
    semanasSolapadas,
  };
}

/**
 * Normaliza la fecha de fin inclusive si se necesita a partir de `finUtc`.
 */
export function obtenerFechaFinInclusive(finUtc: Date): string {
  const { fechaStr } = getPartesFechaMexico(finUtc);
  return sumarDiasIso(fechaStr, -1);
}
