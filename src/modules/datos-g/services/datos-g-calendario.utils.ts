import { BadRequestError } from "../../../utils/errors";
import {
  getHoyMexicoStr,
  getIsoYearAndWeek,
  getMaxSemanasIsoEnAnio,
  getPartesFechaMexico,
  getRangoSemanaIsoUtc,
} from "../../../utils/timezone";

export interface SemanaOperativaInfo {
  anioIso: number;
  semanaIso: number;
  yearWeek: number;
  codigo: string;
  fechaInicio: string;
  fechaFin: string;
  inicioUtc: Date;
  finUtc: Date;
  label: string;
}

/**
 * Construye `yearWeek = anioIso * 100 + semanaIso` validando contra el calendario único de Calidad MBC (`timezone.ts`).
 */
export function validarYObtenerSemanaOperativa(
  anioIso: number,
  semanaIso: number
): SemanaOperativaInfo {
  const maxSemanas = getMaxSemanasIsoEnAnio(anioIso);
  if (semanaIso < 1 || semanaIso > maxSemanas) {
    throw new BadRequestError(
      `La semana operativa ${semanaIso} no existe en el año ${anioIso} (rango válido: 1..${maxSemanas}).`
    );
  }
  const rango = getRangoSemanaIsoUtc(anioIso, semanaIso);
  return {
    ...rango,
    yearWeek: anioIso * 100 + semanaIso,
  };
}

/**
 * Desplaza `deltaSemanas` (positivo o negativo) sobre el calendario único Miércoles-Martes (`timezone.ts`),
 * cruzando limpiamente fronteras de año (52 o 53 semanas).
 */
export function desplazarSemanaOperativa(
  anioIso: number,
  semanaIso: number,
  deltaSemanas: number
): SemanaOperativaInfo {
  let y = anioIso;
  let w = semanaIso;
  let restante = deltaSemanas;

  while (restante < 0) {
    if (w > 1) {
      w -= 1;
    } else {
      y -= 1;
      w = getMaxSemanasIsoEnAnio(y);
    }
    restante += 1;
  }

  while (restante > 0) {
    const maxW = getMaxSemanasIsoEnAnio(y);
    if (w < maxW) {
      w += 1;
    } else {
      y += 1;
      w = 1;
    }
    restante -= 1;
  }

  return validarYObtenerSemanaOperativa(y, w);
}

/**
 * Resuelve la semana objetivo para juntas:
 * - Si el usuario especifica `(anioIso, semanaIso)`, valida y devuelve esa semana.
 * - Si no especifica ninguno, devuelve por defecto la **última semana operativa concluida** (`semanaEnCurso - 1`),
 *   dado que en Calidad las juntas revisan la semana cerrada inmediata anterior.
 * - Si solo especifica `anioIso`, devuelve la última semana concluida de ese `anioIso` (o su última semana si es año pasado).
 */
export function resolverSemanaObjetivoJunta(
  anioIsoParam?: number,
  semanaIsoParam?: number,
  now: Date = new Date()
): {
  objetivo: SemanaOperativaInfo;
  enCursoPlanta: SemanaOperativaInfo;
} {
  const hoyStr = getHoyMexicoStr(now);
  const actualIso = getIsoYearAndWeek(hoyStr);
  const enCursoPlanta = validarYObtenerSemanaOperativa(actualIso.anioIso, actualIso.semanaIso);
  const ultimaConcluida = desplazarSemanaOperativa(actualIso.anioIso, actualIso.semanaIso, -1);

  if (anioIsoParam !== undefined && semanaIsoParam !== undefined) {
    return {
      objetivo: validarYObtenerSemanaOperativa(anioIsoParam, semanaIsoParam),
      enCursoPlanta,
    };
  }

  if (anioIsoParam !== undefined && semanaIsoParam === undefined) {
    if (anioIsoParam === ultimaConcluida.anioIso) {
      return { objetivo: ultimaConcluida, enCursoPlanta };
    }
    if (anioIsoParam < actualIso.anioIso) {
      const maxSem = getMaxSemanasIsoEnAnio(anioIsoParam);
      return {
        objetivo: validarYObtenerSemanaOperativa(anioIsoParam, maxSem),
        enCursoPlanta,
      };
    }
    return {
      objetivo: validarYObtenerSemanaOperativa(anioIsoParam, 1),
      enCursoPlanta,
    };
  }

  if (anioIsoParam === undefined && semanaIsoParam !== undefined) {
    return {
      objetivo: validarYObtenerSemanaOperativa(ultimaConcluida.anioIso, semanaIsoParam),
      enCursoPlanta,
    };
  }

  return {
    objetivo: ultimaConcluida,
    enCursoPlanta,
  };
}

/**
 * Resuelve la semana operativa por defecto para KPIs y Proyección:
 * - Si el usuario especifica `(anioIso, semanaIso)`, valida y devuelve esa semana.
 * - Si no especifica semana:
 *   - Miércoles (inicio de semana operativa, diaSemanaIso === 3): devuelve la semana operativa ANTERIOR completa.
 *   - Jueves a martes: devuelve la semana operativa ACTUAL en curso.
 */
export function resolverSemanaDefaultKpis(
  anioIsoParam?: number,
  semanaIsoParam?: number,
  now: Date = new Date()
): {
  objetivo: SemanaOperativaInfo;
  enCursoPlanta: SemanaOperativaInfo;
} {
  const { diaSemanaIso } = getPartesFechaMexico(now);
  const res = resolverSemanaObjetivoJunta(anioIsoParam, semanaIsoParam, now);

  if (anioIsoParam !== undefined || semanaIsoParam !== undefined) {
    return res;
  }

  // En miércoles se mantiene la semana anterior (res.objetivo === ultimaConcluida)
  if (diaSemanaIso === 3) {
    return res;
  }

  // Jueves a martes: mostrar la semana operativa actual en curso
  return {
    objetivo: res.enCursoPlanta,
    enCursoPlanta: res.enCursoPlanta,
  };
}
