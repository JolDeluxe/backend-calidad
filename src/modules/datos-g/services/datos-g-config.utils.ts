import { prisma } from "../../../config/database";
import { BadRequestError } from "../../../utils/errors";
import { permissionsService } from "../../auth/services/permissions.service";
import { resolverLineaActiva } from "../../../utils/lineas.utils";

export interface LineaDatosGItem {
  id: number;
  codigo: string;
  nombre: string;
  unidadMedida?: "PARES" | "PIEZAS";
}

export interface CapacidadesDatosG {
  puedeConsultar: boolean;
  puedeCapturarProduccion: boolean;
  puedeConfigurarMetricas: boolean;
}

export const CLAVE_META_GENERAL_REPORTE = "GENERAL";
export const META_GENERAL_DEFAULT_PCT = 4.0;

/**
 * Resuelve la meta general anual vigente en una semana (`targetYearWeek`) para la línea indicada.
 * Si no se especifica `lineaId`, resuelve la línea `"BOTA"` por código.
 * Si no existe configuración explícita, retorna el valor oficial por defecto (4.00%).
 */
export async function resolverMetaGeneralEnSemana(
  targetYearWeek: number,
  lineaId?: number
): Promise<number> {
  const lineaObj = await resolverLineaActiva(lineaId);
  const vig = await prisma.configuracionReporteDeptoVigencia.findFirst({
    where: {
      lineaId: lineaObj.id,
      claveDeptoReporte: CLAVE_META_GENERAL_REPORTE,
      vigenteDesdeYearWeek: { lte: targetYearWeek },
    },
    orderBy: [{ vigenteDesdeYearWeek: "desc" }, { id: "desc" }],
    select: { metaDefectoPct: true },
  });

  if (vig && vig.metaDefectoPct !== null) {
    return Number(vig.metaDefectoPct);
  }
  return META_GENERAL_DEFAULT_PCT;
}

export interface ConfiguracionDeptoResuelta {
  claveDeptoReporte: string;
  departamentoId: number | null;
  codigo: string;
  nombre: string;
  estadoCatalogo?: "ACTIVO" | "INACTIVO";
  esExternoSinCatalogo: boolean;
  esPendienteIdentificacionPorDefecto: boolean;
  incluirEnReporte: boolean;
  ordenReporte: number;
  metaDefectoPct: number | null;
  vigenteDesdeYearWeek: number | null;
  tieneVigenciaExplicita: boolean;
}

/**
 * Regla de participación en reportes históricos de Datos G:
 * Solo departamentos activos y visibles participan en Datos G, incluso si conservan registros históricos.
 */
export function debeParticiparEnReporteHistorico(cfg: {
  estadoCatalogo?: "ACTIVO" | "INACTIVO";
  incluirEnReporte: boolean;
}): boolean {
  return cfg.estadoCatalogo !== "INACTIVO" && cfg.incluirEnReporte;
}

/**
 * Departamentos excluidos por defecto del reporte principal (sin afectar captura ni otros módulos).
 */
export const CODIGOS_EXCLUIDOS_REPORTE_PRINCIPAL = new Set<string>([
  "BETA_7",
  "PREMONTADO",
]);

const ORDEN_PREDETERMINADO_POR_CODIGO: Record<string, number> = {
  CORTE: 10,
  PRELIMINARES: 20,
  KIT_COMPLEMENTOS: 30,
  BORDADO_Y_LASER: 40,
  PESPUNTE: 50,
  AVIOS: 55,
  MONTADO: 60,
  ACABADO: 70,
  ADORNO: 80,
  PREMONTADO: 100,
  BETA_7: 110,
};

export function obtenerOrdenPredeterminado(codigo: string, fallbackId?: number | null): number {
  const norm = codigo.trim().toUpperCase();
  if (ORDEN_PREDETERMINADO_POR_CODIGO[norm] !== undefined) {
    return ORDEN_PREDETERMINADO_POR_CODIGO[norm]!;
  }
  return 500 + (fallbackId || 0);
}

const ROLES_DATOS_G_COMPLETO = new Set(["SUPER_ADMIN", "ADMIN", "COORD", "INSPECTOR_ADMIN"]);

/**
 * Obtiene las capacidades efectivas del usuario desde el backend (rol + excepciones individuales UsuarioPermiso).
 */
export async function obtenerCapacidadesDatosG(usuarioId: number): Promise<CapacidadesDatosG> {
  const { rolCodigo, permisos } = await permissionsService.getPermisosEfectivos(usuarioId);
  const set = new Set(permisos);
  const esRolCompletoActivo =
    permisos.length > 0 && ROLES_DATOS_G_COMPLETO.has(rolCodigo.toUpperCase());

  return {
    puedeConsultar: esRolCompletoActivo || set.has("reportes.consultar"),
    puedeCapturarProduccion:
      esRolCompletoActivo ||
      set.has("produccion_semanal.capturar") ||
      set.has("produccion_semanal.corregir_cerrada"),
    puedeConfigurarMetricas: esRolCompletoActivo || set.has("reportes.configurar_metricas"),
  };
}

/**
 * Obtiene las líneas de producción activas ordenadas para pestañas de Datos G.
 */
export async function obtenerLineasActivasDatosG(): Promise<LineaDatosGItem[]> {
  return prisma.linea.findMany({
    where: {
      estado: "ACTIVO",
      eliminadoEn: null,
    },
    select: {
      id: true,
      codigo: true,
      nombre: true,
    },
    orderBy: { id: "asc" },
  });
}

/**
 * Resuelve la línea activa para Datos G. Si se omite `lineaId`, toma la primera línea activa.
 */
export async function resolverLineaActivaDatosG(lineaId?: number): Promise<{
  lineasDisponibles: LineaDatosGItem[];
  lineaActiva: LineaDatosGItem | null;
}> {
  const lineasDisponibles = await obtenerLineasActivasDatosG();
  if (lineaId !== undefined) {
    const encontrada = lineasDisponibles.find((l) => l.id === lineaId);
    if (!encontrada) {
      throw new BadRequestError("La línea de producción indicada no existe o está inactiva.");
    }
    return { lineasDisponibles, lineaActiva: encontrada };
  }
  return {
    lineasDisponibles,
    lineaActiva: lineasDisponibles[0] ?? null,
  };
}

export interface VigenciaMetaItem {
  vigenteDesdeYearWeek: number;
  metaDefectoPct: number | null;
}

export interface ResultadoMetaPonderada {
  metaPonderadaPct: number | null;
  produccionEvaluada: number;
  completa: boolean;
  entradasSinMeta: number;
}

/**
 * Resuelve la meta vigente para un departamento en una semana específica (`targetYearWeek`).
 * Regla estricta: NUNCA utiliza vigencias futuras (`vigenteDesdeYearWeek > targetYearWeek`).
 */
export function resolverMetaVigenteEnSemana(
  vigenciasPorClave: Map<string, VigenciaMetaItem[]>,
  claveDepto: string,
  targetYearWeek: number
): number | null {
  const lista = vigenciasPorClave.get(claveDepto);
  if (!lista || lista.length === 0) return null;
  for (const v of lista) {
    if (v.vigenteDesdeYearWeek <= targetYearWeek) {
      return v.metaDefectoPct;
    }
  }
  return null;
}

/**
 * Calcula la meta ponderada por producción: Σ(Producción_i * Meta_i) / Σ(Producción_i).
 * - Excluye entradas sin producción (`produccionPares <= 0`).
 * - Si existe producción válida (> 0) pero falta alguna meta (`metaDefectoPct === null`),
 *   devuelve `completa: false` y `metaPonderadaPct: null` (nunca asume cumplimiento).
 */
export function calcularMetaPonderadaPorProduccion(
  entradas: Array<{ produccionPares: number; metaDefectoPct: number | null }>
): ResultadoMetaPonderada {
  const validas = entradas.filter((e) => e.produccionPares > 0);
  if (validas.length === 0) {
    return {
      metaPonderadaPct: null,
      produccionEvaluada: 0,
      completa: false,
      entradasSinMeta: 0,
    };
  }

  let produccionEvaluada = 0;
  let sumaPonderada = 0;
  let entradasSinMeta = 0;

  for (const e of validas) {
    produccionEvaluada += e.produccionPares;
    if (e.metaDefectoPct === null || e.metaDefectoPct === undefined) {
      entradasSinMeta += 1;
    } else {
      sumaPonderada += e.produccionPares * e.metaDefectoPct;
    }
  }

  if (entradasSinMeta > 0 || produccionEvaluada <= 0) {
    return {
      metaPonderadaPct: null,
      produccionEvaluada,
      completa: false,
      entradasSinMeta,
    };
  }

  return {
    metaPonderadaPct: Number((sumaPonderada / produccionEvaluada).toFixed(2)),
    produccionEvaluada,
    completa: true,
    entradasSinMeta: 0,
  };
}

/**
 * Resuelve la configuración efectiva de todos los departamentos activos (filtrados por línea si se indica)
 * para una semana objetivo `targetYearWeek` (`YYYYWW`), respetando vigencias históricas (`<= targetYearWeek`).
 */
export async function resolverConfiguracionDepartamentosEnSemana(
  targetYearWeek: number,
  lineaId?: number,
): Promise<ConfiguracionDeptoResuelta[]> {
  const [departamentosActivos, vigenciasHastaSemana, vigenciasVisibilidad, referenciasExternasProd] =
    await Promise.all([
    prisma.departamento.findMany({
      where: {
        estado: "ACTIVO",
        eliminadoEn: null,
        ...(lineaId !== undefined
          ? {
              lineasAsociadas: {
                some: {
                  lineaId,
                  activo: true,
                  eliminadoEn: null,
                },
              },
            }
          : {}),
      },
      select: {
        id: true,
        codigo: true,
        nombre: true,
        estado: true,
      },
      orderBy: { id: "asc" },
    }),
    prisma.configuracionReporteDeptoVigencia.findMany({
      where: {
        ...(lineaId !== undefined ? { lineaId } : {}),
        claveDeptoReporte: { not: CLAVE_META_GENERAL_REPORTE },
        vigenteDesdeYearWeek: { lte: targetYearWeek },
      },
      orderBy: [
        { claveDeptoReporte: "asc" },
        { vigenteDesdeYearWeek: "desc" },
        { id: "desc" },
      ],
    }),
    prisma.configuracionReporteDeptoVigencia.findMany({
      where: {
        ...(lineaId !== undefined ? { lineaId } : {}),
        claveDeptoReporte: { not: CLAVE_META_GENERAL_REPORTE },
      },
      orderBy: [
        { claveDeptoReporte: "asc" },
        { vigenteDesdeYearWeek: "desc" },
        { id: "desc" },
      ],
      select: {
        claveDeptoReporte: true,
        incluirEnReporte: true,
        ordenReporte: true,
      },
    }),
    lineaId !== undefined
      ? Promise.resolve([])
      : prisma.produccionSemanalDepartamento.findMany({
          where: {
            departamentoId: null,
          },
          select: {
            claveDeptoReporte: true,
            departamentoCodigoExterno: true,
            departamentoNombreExterno: true,
          },
          distinct: ["claveDeptoReporte"],
        }),
  ]);

  // Tomar exclusivamente la vigencia más reciente <= targetYearWeek (nunca vigencias futuras para metas)
  const vigenciaEfectivaMap = new Map<
    string,
    (typeof vigenciasHastaSemana)[number]
  >();
  for (const v of vigenciasHastaSemana) {
    if (!vigenciaEfectivaMap.has(v.claveDeptoReporte)) {
      vigenciaEfectivaMap.set(v.claveDeptoReporte, v);
    }
  }

  // Visibilidad y orden de presentación: si no hay vigencia <= targetYearWeek,
  // respetar la configuración de visibilidad/orden más reciente del departamento
  // (NUNCA aplica para metaDefectoPct).
  const visibilidadActualMap = new Map<
    string,
    { incluirEnReporte: boolean; ordenReporte: number }
  >();
  for (const v of vigenciasVisibilidad) {
    if (!visibilidadActualMap.has(v.claveDeptoReporte)) {
      visibilidadActualMap.set(v.claveDeptoReporte, {
        incluirEnReporte: v.incluirEnReporte,
        ordenReporte: v.ordenReporte,
      });
    }
  }

  const resultado: ConfiguracionDeptoResuelta[] = [];
  const clavesProcesadas = new Set<string>();
  // 1. Departamentos activos del catálogo oficial
  for (const d of departamentosActivos) {
    const clave = `ID:${d.id}`;
    clavesProcesadas.add(clave);
    const vig = vigenciaEfectivaMap.get(clave);
    const vis = visibilidadActualMap.get(clave);
    const codigoUpper = d.codigo.trim().toUpperCase();
    const esExcluidoDefault = CODIGOS_EXCLUIDOS_REPORTE_PRINCIPAL.has(codigoUpper);

    const incluirDefault = !esExcluidoDefault;
    const ordenDefault = obtenerOrdenPredeterminado(codigoUpper, d.id);

    resultado.push({
      claveDeptoReporte: clave,
      departamentoId: d.id,
      codigo: d.codigo,
      nombre: d.nombre,
      estadoCatalogo: d.estado === "INACTIVO" ? "INACTIVO" : "ACTIVO",
      esExternoSinCatalogo: false,
      esPendienteIdentificacionPorDefecto: false,
      incluirEnReporte: vig ? vig.incluirEnReporte : vis ? vis.incluirEnReporte : incluirDefault,
      ordenReporte: vig ? vig.ordenReporte : vis ? vis.ordenReporte : ordenDefault,
      metaDefectoPct: vig && vig.metaDefectoPct !== null ? Number(vig.metaDefectoPct) : null,
      vigenteDesdeYearWeek: vig ? vig.vigenteDesdeYearWeek : null,
      tieneVigenciaExplicita: Boolean(vig),
    });
  }

  // 2. Solo si no se filtra por línea y existiera alguna referencia externa EXT:* ya persistida, conservarla
  if (lineaId === undefined) {
    const externasMap = new Map<string, { codigo: string; nombre: string }>();

  for (const ext of referenciasExternasProd) {
    if (!clavesProcesadas.has(ext.claveDeptoReporte) && !externasMap.has(ext.claveDeptoReporte)) {
      const codigoFallback = ext.claveDeptoReporte.replace(/^EXT:/, "");
      externasMap.set(ext.claveDeptoReporte, {
        codigo: ext.departamentoCodigoExterno || codigoFallback,
        nombre: ext.departamentoNombreExterno || codigoFallback.replace(/_/g, " "),
      });
    }
  }

  for (const [clave, vig] of vigenciaEfectivaMap.entries()) {
    if (!clavesProcesadas.has(clave) && clave.startsWith("EXT:") && !externasMap.has(clave)) {
      const codigoFallback = clave.replace(/^EXT:/, "");
      externasMap.set(clave, {
        codigo: vig.departamentoCodigoExterno || codigoFallback,
        nombre: vig.departamentoNombreExterno || codigoFallback.replace(/_/g, " "),
      });
    }
  }

  for (const [clave, info] of externasMap.entries()) {
    clavesProcesadas.add(clave);
    const vig = vigenciaEfectivaMap.get(clave);
    resultado.push({
      claveDeptoReporte: clave,
      departamentoId: null,
      codigo: info.codigo,
      nombre: info.nombre,
      esExternoSinCatalogo: true,
      esPendienteIdentificacionPorDefecto: true,
      // Una referencia externa sin catálogo nunca entra por defecto a la tabla principal
      incluirEnReporte: vig ? vig.incluirEnReporte : false,
      ordenReporte: vig ? vig.ordenReporte : obtenerOrdenPredeterminado(info.codigo, 900),
      metaDefectoPct: vig && vig.metaDefectoPct !== null ? Number(vig.metaDefectoPct) : null,
      vigenteDesdeYearWeek: vig ? vig.vigenteDesdeYearWeek : null,
      tieneVigenciaExplicita: Boolean(vig),
    });
    }
  }

  resultado.sort((a, b) => {
    if (a.ordenReporte !== b.ordenReporte) return a.ordenReporte - b.ordenReporte;
    return a.nombre.localeCompare(b.nombre, "es");
  });

  return resultado;
}
