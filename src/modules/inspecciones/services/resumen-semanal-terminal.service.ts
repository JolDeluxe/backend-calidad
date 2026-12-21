import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/database";
import { BadRequestError } from "../../../utils/errors";
import {
  getIsoYearAndWeek,
  getPartesFechaMexico,
  getRangoSemanaIsoUtc,
  NOMBRES_MESES_CORTO_ES,
} from "../../../utils/timezone";
import {
  obtenerDepartamentosIdsDeLinea,
  resolverLineaActiva,
  type LineaNegocioInfo,
} from "../../../utils/lineas.utils";

export interface TerminalAutenticadaResumen {
  id: number;
  nombre: string;
  departamentoId: number;
  departamentosIds: number[];
  lugarDeteccion: string;
}

export interface SemanaOperativaResumen {
  anioIso: number;
  semanaIso: number;
  codigo: string;
  fechaInicio: string; // Miércoles AAAA-MM-DD
  fechaFin: string;    // Martes AAAA-MM-DD
  inicioUtc: Date;
  finUtc: Date;
  esSemanaAnteriorPorMiercoles: boolean;
  semanaEtiqueta: string;
  rangoEtiqueta: string;
}

export interface ResumenLineaOperativaItem {
  linea: string;
  registros: number;
  cantidad: number;
}

export interface ResumenDepartamentoItem {
  departamentoId: number;
  departamentoNombre: string;
  registros: number;
  cantidad: number;
}

export interface ResumenExternoPorAreaItem {
  departamentoId: number;
  departamentoNombre: string;
  registros: number;
  cantidad: number;
}

export interface ResumenSemanalTerminalResponse {
  periodo: {
    anioIso: number;
    semanaIso: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    esSemanaAnteriorPorMiercoles: boolean;
    semanaEtiqueta: string;
    rangoEtiqueta: string;
  };
  terminal: {
    nombre: string;
    lugarDeteccion: string;
    departamentos: Array<{
      id: number;
      codigo: string;
      nombre: string;
    }>;
    manejaLineas: boolean;
  };
  lineaNegocio: {
    id: number;
    codigo: string;
    nombre: string;
    unidadMedida: "PARES" | "PIEZAS";
    unidadSingular: string;
    unidadPlural: string;
    unidadAbreviatura: string;
  };
  miTerminal: {
    totalRegistros: number;
    totalCantidad: number;
    desgloseLineas: ResumenLineaOperativaItem[];
    sinLinea: {
      registros: number;
      cantidad: number;
    } | null;
    porDepartamento: ResumenDepartamentoItem[];
  };
  totalGeneralPlanta: {
    totalRegistros: number;
    totalCantidad: number;
    porDepartamento: ResumenDepartamentoItem[];
  };
  defectosPropiosEnOtrasAreas: {
    totalRegistros: number;
    totalCantidad: number;
    porArea: ResumenExternoPorAreaItem[];
  };
}

interface AggTerminalLineaRow {
  lineaTexto: string;
  registros: bigint | number;
  cantidad: bigint | number;
}

interface AggDepartamentoRow {
  departamentoId: number;
  departamentoNombre: string;
  registros: bigint | number;
  cantidad: bigint | number;
}

interface AggExternoAreaRow {
  departamentoId: number;
  departamentoNombre: string;
  registros: bigint | number;
  cantidad: bigint | number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function formatearRangoEtiquetaResumen(fechaInicio: string, fechaFin: string): string {
  const [y1, m1, d1] = fechaInicio.split("-").map(Number);
  const [y2, m2, d2] = fechaFin.split("-").map(Number);
  const mes1 = (NOMBRES_MESES_CORTO_ES[m1!] || "").toLowerCase();
  const mes2 = (NOMBRES_MESES_CORTO_ES[m2!] || "").toLowerCase();

  if (y1 !== y2) {
    return `Miércoles ${d1} ${mes1} ${y1} – Martes ${d2} ${mes2} ${y2}`;
  }
  return `Miércoles ${d1} ${mes1} – Martes ${d2} ${mes2}`;
}

/**
 * Resuelve la semana operativa (Miércoles–Martes en America/Mexico_City) que debe
 * mostrarse en el Resumen Semanal de terminal:
 * - Si hoy es MIÉRCOLES (diaSemanaIso === 3): retorna la semana operativa ANTERIOR completa.
 * - Si hoy es JUEVES a MARTES: retorna la semana operativa ACTUAL en curso.
 */
export function resolverSemanaOperativaResumen(now: Date = new Date()): SemanaOperativaResumen {
  const partesHoy = getPartesFechaMexico(now);
  const esMiercoles = partesHoy.diaSemanaIso === 3;

  let fechaReferenciaStr = partesHoy.fechaStr;
  if (esMiercoles) {
    const fechaUtc = new Date(Date.UTC(partesHoy.anio, partesHoy.mes - 1, partesHoy.dia));
    const semanaAnterior = new Date(fechaUtc.getTime() - 7 * MS_PER_DAY);
    const y = semanaAnterior.getUTCFullYear();
    const m = semanaAnterior.getUTCMonth() + 1;
    const d = semanaAnterior.getUTCDate();
    fechaReferenciaStr = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  const { anioIso, semanaIso } = getIsoYearAndWeek(fechaReferenciaStr);
  const rango = getRangoSemanaIsoUtc(anioIso, semanaIso);

  return {
    anioIso: rango.anioIso,
    semanaIso: rango.semanaIso,
    codigo: rango.codigo,
    fechaInicio: rango.fechaInicio,
    fechaFin: rango.fechaFin,
    inicioUtc: rango.inicioUtc,
    finUtc: rango.finUtc,
    esSemanaAnteriorPorMiercoles: esMiercoles,
    semanaEtiqueta: `Semana ${rango.semanaIso} · ${rango.anioIso}`,
    rangoEtiqueta: formatearRangoEtiquetaResumen(rango.fechaInicio, rango.fechaFin),
  };
}

export async function obtenerResumenSemanalTerminal(params: {
  terminal: TerminalAutenticadaResumen;
  now?: Date;
}): Promise<ResumenSemanalTerminalResponse> {
  const { terminal, now = new Date() } = params;

  const terminalDeptosIds = Array.from(
    new Set(
      (terminal.departamentosIds && terminal.departamentosIds.length > 0
        ? terminal.departamentosIds
        : [terminal.departamentoId]
      ).filter((id) => Number.isInteger(id) && id > 0)
    )
  );

  if (terminalDeptosIds.length === 0) {
    throw new BadRequestError("La terminal autenticada no cuenta con departamentos activos asignados.");
  }

  const periodo = resolverSemanaOperativaResumen(now);

  // Resolver departamentos activos de la terminal y su línea de negocio desde BD (nunca desde query params)
  const deptosDb = await prisma.departamento.findMany({
    where: {
      id: { in: terminalDeptosIds },
      estado: "ACTIVO",
      eliminadoEn: null,
    },
    select: {
      id: true,
      codigo: true,
      nombre: true,
      numeroLineas: true,
    },
    orderBy: { id: "asc" },
  });

  if (deptosDb.length === 0) {
    throw new BadRequestError("Los departamentos asignados a esta terminal no se encuentran activos.");
  }

  const deptosActivosIds = deptosDb.map((d) => d.id);
  const maxNumeroLineas = deptosDb.reduce((max, d) => Math.max(max, d.numeroLineas ?? 1), 1);
  const manejaLineas = maxNumeroLineas > 1;

  // Determinar la línea de negocio de la terminal a partir de departamentos_lineas
  const relLinea = await prisma.departamentoLinea.findFirst({
    where: {
      departamentoId: { in: deptosActivosIds },
      activo: true,
    },
    select: {
      linea: {
        select: {
          id: true,
          codigo: true,
          nombre: true,
          unidadMedida: true,
        },
      },
    },
    orderBy: { departamentoId: "asc" },
  });

  const lineaNegocio: LineaNegocioInfo = relLinea?.linea
    ? {
        id: relLinea.linea.id,
        codigo: relLinea.linea.codigo,
        nombre: relLinea.linea.nombre,
        unidadMedida: relLinea.linea.unidadMedida === "PIEZAS" ? "PIEZAS" : "PARES",
      }
    : await resolverLineaActiva();

  const deptosLineaIds = await obtenerDepartamentosIdsDeLinea(lineaNegocio.id);
  const deptosPlantaIds = deptosLineaIds.length > 0 ? deptosLineaIds : deptosActivosIds;

  // Ejecutar las consultas agregadas en paralelo usando el intervalo UTC exacto [inicioUtc, finUtc)
  const esAccesorios = lineaNegocio.codigo.toUpperCase().includes("ACCESORIO");
  const [miTerminalRows, miTerminalDeptosRows, plantaDeptosRows, externosRows] = await Promise.all([
    prisma.$queryRaw<AggTerminalLineaRow[]>`
      SELECT
        UPPER(TRIM(COALESCE(c.linea_texto, ''))) AS lineaTexto,
        COUNT(d.id) AS registros,
        COALESCE(SUM(d.pares_defectuosos), 0) AS cantidad
      FROM inspecciones_detalle d
      INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
      WHERE d.eliminado_en IS NULL
        AND c.eliminado_en IS NULL
        AND c.procedencia = 'WEB'
        AND c.terminal_id = ${terminal.id}
        AND c.fecha_inspeccion >= ${periodo.inicioUtc}
        AND c.fecha_inspeccion < ${periodo.finUtc}
      GROUP BY UPPER(TRIM(COALESCE(c.linea_texto, '')))
    `,
    prisma.$queryRaw<AggDepartamentoRow[]>`
      SELECT
        d.def_depto_id AS departamentoId,
        dep.nombre AS departamentoNombre,
        COUNT(d.id) AS registros,
        COALESCE(SUM(d.pares_defectuosos), 0) AS cantidad
      FROM inspecciones_detalle d
      INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
      INNER JOIN departamentos dep ON dep.id = d.def_depto_id
      WHERE d.eliminado_en IS NULL
        AND c.eliminado_en IS NULL
        AND c.procedencia = 'WEB'
        AND c.terminal_id = ${terminal.id}
        AND c.fecha_inspeccion >= ${periodo.inicioUtc}
        AND c.fecha_inspeccion < ${periodo.finUtc}
      GROUP BY d.def_depto_id, dep.nombre
      ORDER BY cantidad DESC, registros DESC, dep.nombre ASC
    `,
    prisma.$queryRaw<AggDepartamentoRow[]>`
      SELECT
        d.def_depto_id AS departamentoId,
        dep.nombre AS departamentoNombre,
        COUNT(d.id) AS registros,
        COALESCE(SUM(d.pares_defectuosos), 0) AS cantidad
      FROM inspecciones_detalle d
      INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
      INNER JOIN departamentos dep ON dep.id = d.def_depto_id
      WHERE d.eliminado_en IS NULL
        AND c.eliminado_en IS NULL
        AND d.def_depto_id IN (${Prisma.join(deptosPlantaIds)})
        AND c.fecha_inspeccion >= ${periodo.inicioUtc}
        AND c.fecha_inspeccion < ${periodo.finUtc}
      GROUP BY d.def_depto_id, dep.nombre
      ORDER BY cantidad DESC, registros DESC, dep.nombre ASC
    `,
    esAccesorios
      ? Promise.resolve<AggExternoAreaRow[]>([])
      : prisma.$queryRaw<AggExternoAreaRow[]>`
          SELECT
            c.departamento_auditoria_id AS departamentoId,
            dep.nombre AS departamentoNombre,
            COUNT(d.id) AS registros,
            COALESCE(SUM(d.pares_defectuosos), 0) AS cantidad
          FROM inspecciones_detalle d
          INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
          INNER JOIN departamentos dep ON dep.id = c.departamento_auditoria_id
          WHERE d.eliminado_en IS NULL
            AND c.eliminado_en IS NULL
            AND d.def_depto_id IN (${Prisma.join(deptosActivosIds)})
            AND c.departamento_auditoria_id NOT IN (${Prisma.join(deptosActivosIds)})
            AND (c.terminal_id IS NULL OR c.terminal_id <> ${terminal.id})
            AND c.fecha_inspeccion >= ${periodo.inicioUtc}
            AND c.fecha_inspeccion < ${periodo.finUtc}
          GROUP BY c.departamento_auditoria_id, dep.nombre
          ORDER BY cantidad DESC, registros DESC, dep.nombre ASC
        `,
  ]);

  // 1. Consolidar totales de mi terminal y desglose por línea (solo si aplica L1/L2)
  let terminalTotalRegistros = 0;
  let terminalTotalCantidad = 0;
  const mapaLineas = new Map<string, { registros: number; cantidad: number }>();
  let sinLineaRegistros = 0;
  let sinLineaCantidad = 0;

  for (const row of miTerminalRows) {
    const reg = Number(row.registros ?? 0);
    const cant = Number(row.cantidad ?? 0);
    terminalTotalRegistros += reg;
    terminalTotalCantidad += cant;

    if (manejaLineas) {
      const clave = (row.lineaTexto || "").trim().toUpperCase();
      if (!clave) {
        sinLineaRegistros += reg;
        sinLineaCantidad += cant;
      } else {
        const prev = mapaLineas.get(clave) ?? { registros: 0, cantidad: 0 };
        mapaLineas.set(clave, {
          registros: prev.registros + reg,
          cantidad: prev.cantidad + cant,
        });
      }
    }
  }

  const sinLinea =
    manejaLineas && sinLineaRegistros > 0
      ? { registros: sinLineaRegistros, cantidad: sinLineaCantidad }
      : null;

  const desgloseLineas: ResumenLineaOperativaItem[] = [];
  if (manejaLineas) {
    const lineasBase: string[] = [];
    for (let i = 1; i <= maxNumeroLineas; i++) {
      lineasBase.push(`L${i}`);
    }
    const visitadas = new Set<string>();
    for (const l of lineasBase) {
      const val = mapaLineas.get(l) ?? { registros: 0, cantidad: 0 };
      desgloseLineas.push({ linea: l, registros: val.registros, cantidad: val.cantidad });
      visitadas.add(l);
    }
    // Incluir cualquier otra línea no estándar presente en BD sin inventar ni descartar datos
    for (const [clave, val] of mapaLineas.entries()) {
      if (!visitadas.has(clave)) {
        desgloseLineas.push({ linea: clave, registros: val.registros, cantidad: val.cantidad });
      }
    }
  }

  // 2. Consolidar desglose por departamento en mi estación
  const miTerminalPorDepto: ResumenDepartamentoItem[] = miTerminalDeptosRows.map((r) => ({
    departamentoId: Number(r.departamentoId),
    departamentoNombre: r.departamentoNombre,
    registros: Number(r.registros ?? 0),
    cantidad: Number(r.cantidad ?? 0),
  }));

  // 3. Consolidar total general de planta (solo de la línea de negocio de esta estación)
  const plantaPorDepto: ResumenDepartamentoItem[] = plantaDeptosRows.map((r) => ({
    departamentoId: Number(r.departamentoId),
    departamentoNombre: r.departamentoNombre,
    registros: Number(r.registros ?? 0),
    cantidad: Number(r.cantidad ?? 0),
  }));
  const plantaTotalRegistros = plantaPorDepto.reduce((acc, item) => acc + item.registros, 0);
  const plantaTotalCantidad = plantaPorDepto.reduce((acc, item) => acc + item.cantidad, 0);

  // 4. Consolidar defectos propios encontrados en otras áreas
  const porArea: ResumenExternoPorAreaItem[] = externosRows.map((r) => ({
    departamentoId: Number(r.departamentoId),
    departamentoNombre: r.departamentoNombre,
    registros: Number(r.registros ?? 0),
    cantidad: Number(r.cantidad ?? 0),
  }));
  const externosTotalRegistros = porArea.reduce((acc, item) => acc + item.registros, 0);
  const externosTotalCantidad = porArea.reduce((acc, item) => acc + item.cantidad, 0);

  const esPiezas = lineaNegocio.unidadMedida === "PIEZAS";

  return {
    periodo: {
      anioIso: periodo.anioIso,
      semanaIso: periodo.semanaIso,
      codigo: periodo.codigo,
      fechaInicio: periodo.fechaInicio,
      fechaFin: periodo.fechaFin,
      esSemanaAnteriorPorMiercoles: periodo.esSemanaAnteriorPorMiercoles,
      semanaEtiqueta: periodo.semanaEtiqueta,
      rangoEtiqueta: periodo.rangoEtiqueta,
    },
    terminal: {
      nombre: terminal.nombre,
      lugarDeteccion: terminal.lugarDeteccion,
      departamentos: deptosDb.map((d) => ({
        id: d.id,
        codigo: d.codigo,
        nombre: d.nombre,
      })),
      manejaLineas,
    },
    lineaNegocio: {
      id: lineaNegocio.id,
      codigo: lineaNegocio.codigo,
      nombre: lineaNegocio.nombre,
      unidadMedida: lineaNegocio.unidadMedida,
      unidadSingular: esPiezas ? "pieza" : "par",
      unidadPlural: esPiezas ? "piezas" : "pares",
      unidadAbreviatura: esPiezas ? "pzs" : "prs",
    },
    miTerminal: {
      totalRegistros: terminalTotalRegistros,
      totalCantidad: terminalTotalCantidad,
      desgloseLineas,
      sinLinea,
      porDepartamento: miTerminalPorDepto,
    },
    totalGeneralPlanta: {
      totalRegistros: plantaTotalRegistros,
      totalCantidad: plantaTotalCantidad,
      porDepartamento: plantaPorDepto,
    },
    defectosPropiosEnOtrasAreas: {
      totalRegistros: externosTotalRegistros,
      totalCantidad: externosTotalCantidad,
      porArea,
    },
  };
}
