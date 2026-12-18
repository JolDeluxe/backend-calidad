import { Prisma } from "@prisma/client";
import { prisma } from "../../config/database";
import { BadRequestError } from "../../utils/errors";
import { resolverSemanaObjetivoJunta } from "../datos-g/services/datos-g-calendario.utils";
import { resolverConfiguracionDepartamentosEnSemana } from "../datos-g/services/datos-g-config.utils";
import { resolverAgrupacionesKpi } from "./kpis-agrupaciones.config";
import { resolverPeriodoKpis, type PeriodoKpis } from "./kpis-periodo.utils";
import { esLineaBota, resolverLineaActiva } from "../../utils/lineas.utils";

export const MODELO_SIN_DATO = "SIN MODELO";
export const ETIQUETA_CONCENTRADO_SIN_LOTE = "Concentrado sin lote";
export const MODELO_CONCENTRADO_ADORNO = "4Q18RS";
export const SUFIJO_CLAVE_CONCENTRADO = "::CONCENTRADO";

const DESCRIPCIONES_INVALIDAS = new Set([
  "",
  "NA",
  "N/A",
  "SIN DESCRIPCION",
  "SIN DESCRIPCIÓN",
  "-",
  "NINGUNA",
]);

export interface FilaAgregadaAnalisisModelos {
  defDeptoId: number;
  defectoId: number;
  defectoClave: number;
  defectoNombre: string;
  clasificacion: "CRITICO" | "MAYOR" | "MENOR";
  modeloNorm: string;
  lineaTexto: string | null;
  esConcentradoSinLote: boolean;
  totalIncidencias: number;
  totalPares: number;
  variantesDescripcion: number;
  descripcionMuestra: string | null;
}

export interface KpiAnalisisDefectoItem {
  defectoId: number;
  clave: number;
  defecto: string;
  clasificacion: "CRITICO" | "MAYOR" | "MENOR";
  paresDefectuosos: number;
  incidencias: number;
  participacionPct: number;
  modelosAfectados: number;
  modeloPrincipal: {
    modeloKey: string;
    modelo: string;
    esConcentradoSinLote: boolean;
    pares: number;
  } | null;
}

export interface KpiAnalisisModeloItem {
  modeloKey: string;
  modelo: string;
  descripcion: string | null;
  variantesDescripcion: number;
  esConcentradoSinLote: boolean;
  etiquetaEspecial: string | null;
  paresDefectuosos: number;
  incidencias: number;
  tiposDefectos: number;
  participacionPct: number;
  defectoPrincipal: {
    defectoId: number;
    clave: number;
    defecto: string;
    pares: number;
  } | null;
}

export interface KpiAnalisisCruceItem {
  defectoId: number;
  defectoClave: number;
  defectoNombre: string;
  modeloKey: string;
  modelo: string;
  esConcentradoSinLote: boolean;
  paresDefectuosos: number;
  incidencias: number;
  participacionPct: number;
}

export interface KpisAnalisisModelosResponse {
  semana: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    codigo: string;
    fechaInicio: string;
    fechaFin: string;
    label: string;
  };
  ambito: {
    clave: string;
    nombre: string;
    tipo: "GENERAL" | "DEPARTAMENTO" | "LINEA" | "AGRUPACION";
    lineaCodigo: string | null;
  };
  resumen: {
    /** Total de pares defectuosos del ámbito conciliado 1:1 con KPIs (siempre incluye concentrado sin lote). */
    totalParesOficialKpis: number;
    totalIncidenciasOficialKpis: number;
    /** Total de pares defectuosos efectivamente analizados según el filtro `incluirConcentradoSinLote`. */
    totalParesDefectuosos: number;
    totalIncidencias: number;
    totalDefectosDistintos: number;
    totalModelosDistintos: number;
    concentracionTop5ModelosPct: number;
    concentracionTop5DefectosPct: number;
    contieneConcentradoSinLote: boolean;
    incluirConcentradoSinLote: boolean;
    paresConcentradoSinLote: number;
    incidenciasConcentradoSinLote: number;
  };
  defectos: KpiAnalisisDefectoItem[];
  modelos: KpiAnalisisModeloItem[];
  cruces: KpiAnalisisCruceItem[];
}

export interface KpiAnalisisDetalleItem {
  detalleId: number;
  inspeccionId: number;
  folio: string;
  fecha: string;
  procedencia: "WEB" | "LEGACY";
  lote: string | null;
  lista: string | null;
  modelo: string;
  descripcion: string | null;
  esConcentradoSinLote: boolean;
  etiquetaEspecial: string | null;
  defectoId: number;
  defectoClave: number;
  defectoNombre: string;
  clasificacion: "CRITICO" | "MAYOR" | "MENOR";
  paresDefectuosos: number;
  departamentoResponsableId: number;
  departamentoResponsable: string;
  departamentoAuditoriaId: number;
  departamentoAuditoria: string;
  lugarDeteccion: string;
  esDeptoExterno: boolean;
  linea: string | null;
  inspector: string;
}

export interface KpisAnalisisDetalleResponse {
  semana: {
    anioIso: number;
    semanaIso: number;
    yearWeek: number;
    fechaInicio: string;
    fechaFin: string;
    label: string;
  };
  ambito: {
    clave: string;
    nombre: string;
    tipo: "GENERAL" | "DEPARTAMENTO" | "LINEA" | "AGRUPACION";
    lineaCodigo: string | null;
  };
  filtrosAplicados: {
    defectoId: number | null;
    modelo: string | null;
    soloConcentradoSinLote: boolean | null;
    incluirConcentradoSinLote: boolean;
  };
  totales: {
    totalIncidencias: number;
    totalParesDefectuosos: number;
  };
  paginacion: {
    page: number;
    limit: number;
    totalPages: number;
  };
  items: KpiAnalisisDetalleItem[];
}

export function normalizarModeloAnalisis(
  modeloLote?: string | null,
  modeloTexto?: string | null
): string {
  const deLote = (modeloLote || "").trim();
  if (deLote) return deLote.toUpperCase();
  const deTexto = (modeloTexto || "").trim();
  if (deTexto) return deTexto.toUpperCase();
  return MODELO_SIN_DATO;
}

export function esDescripcionConfiable(desc?: string | null): string | null {
  const clean = (desc || "").trim();
  if (!clean) return null;
  if (DESCRIPCIONES_INVALIDAS.has(clean.toUpperCase())) return null;
  return clean;
}

export function normalizarLineaAnalisis(txt?: string | null): string | null {
  const clean = (txt || "").trim().toUpperCase();
  if (clean === "L1" || clean === "1") return "L1";
  if (clean === "L2" || clean === "2") return "L2";
  if (/^L\d+$/.test(clean)) return clean;
  return null;
}

export function construirModeloKey(modeloNorm: string, esConcentradoSinLote: boolean): string {
  return esConcentradoSinLote ? `${modeloNorm}${SUFIJO_CLAVE_CONCENTRADO}` : modeloNorm;
}

function redondearPct(numerador: number, denominador: number): number {
  if (denominador <= 0 || numerador <= 0) return 0;
  return Number(((numerador / denominador) * 100).toFixed(2));
}

/**
 * Función pura y determinista que construye las perspectivas A (Defectos),
 * B (Modelos), C (Cruces) y los totales conciliados a partir de filas agregadas.
 */
export function construirAnalisisDesdeFilasAgregadas(params: {
  filas: FilaAgregadaAnalisisModelos[];
  incluirConcentradoSinLote: boolean;
  modo: "completo" | "resumen";
}): Pick<KpisAnalisisModelosResponse, "resumen" | "defectos" | "modelos" | "cruces"> {
  let totalParesOficialKpis = 0;
  let totalIncidenciasOficialKpis = 0;
  let paresConcentradoSinLote = 0;
  let incidenciasConcentradoSinLote = 0;

  for (const r of params.filas) {
    totalParesOficialKpis += r.totalPares;
    totalIncidenciasOficialKpis += r.totalIncidencias;
    if (r.esConcentradoSinLote) {
      paresConcentradoSinLote += r.totalPares;
      incidenciasConcentradoSinLote += r.totalIncidencias;
    }
  }

  const contieneConcentradoSinLote = paresConcentradoSinLote > 0 || incidenciasConcentradoSinLote > 0;

  const filasActivas = params.incluirConcentradoSinLote
    ? params.filas
    : params.filas.filter((r) => !r.esConcentradoSinLote);

  let totalParesDefectuosos = 0;
  let totalIncidencias = 0;

  const defectosMap = new Map<
    number,
    {
      defectoId: number;
      clave: number;
      defecto: string;
      clasificacion: "CRITICO" | "MAYOR" | "MENOR";
      pares: number;
      incidencias: number;
      modelosMap: Map<
        string,
        { modeloKey: string; modelo: string; esConcentradoSinLote: boolean; pares: number; incidencias: number }
      >;
    }
  >();

  const modelosMap = new Map<
    string,
    {
      modeloKey: string;
      modelo: string;
      esConcentradoSinLote: boolean;
      pares: number;
      incidencias: number;
      descripciones: Set<string>;
      descripcionMejor: { texto: string; pares: number } | null;
      defectosMap: Map<
        number,
        { defectoId: number; clave: number; defecto: string; pares: number; incidencias: number }
      >;
    }
  >();

  const crucesMap = new Map<
    string,
    {
      defectoId: number;
      defectoClave: number;
      defectoNombre: string;
      modeloKey: string;
      modelo: string;
      esConcentradoSinLote: boolean;
      paresDefectuosos: number;
      incidencias: number;
    }
  >();

  for (const r of filasActivas) {
    const pares = r.totalPares;
    const inc = r.totalIncidencias;
    if (pares <= 0 && inc <= 0) continue;

    totalParesDefectuosos += pares;
    totalIncidencias += inc;

    const modeloKey = construirModeloKey(r.modeloNorm, r.esConcentradoSinLote);

    // A. Acumulador por defecto
    let defAcc = defectosMap.get(r.defectoId);
    if (!defAcc) {
      defAcc = {
        defectoId: r.defectoId,
        clave: r.defectoClave,
        defecto: r.defectoNombre,
        clasificacion: r.clasificacion,
        pares: 0,
        incidencias: 0,
        modelosMap: new Map(),
      };
      defectosMap.set(r.defectoId, defAcc);
    }
    defAcc.pares += pares;
    defAcc.incidencias += inc;

    let defModAcc = defAcc.modelosMap.get(modeloKey);
    if (!defModAcc) {
      defModAcc = {
        modeloKey,
        modelo: r.modeloNorm,
        esConcentradoSinLote: r.esConcentradoSinLote,
        pares: 0,
        incidencias: 0,
      };
      defAcc.modelosMap.set(modeloKey, defModAcc);
    }
    defModAcc.pares += pares;
    defModAcc.incidencias += inc;

    // B. Acumulador por modelo
    let modAcc = modelosMap.get(modeloKey);
    if (!modAcc) {
      modAcc = {
        modeloKey,
        modelo: r.modeloNorm,
        esConcentradoSinLote: r.esConcentradoSinLote,
        pares: 0,
        incidencias: 0,
        descripciones: new Set<string>(),
        descripcionMejor: null,
        defectosMap: new Map(),
      };
      modelosMap.set(modeloKey, modAcc);
    }
    modAcc.pares += pares;
    modAcc.incidencias += inc;

    const descLimpia = r.esConcentradoSinLote ? null : esDescripcionConfiable(r.descripcionMuestra);
    if (descLimpia) {
      modAcc.descripciones.add(descLimpia);
      if (
        !modAcc.descripcionMejor ||
        pares > modAcc.descripcionMejor.pares ||
        (pares === modAcc.descripcionMejor.pares && descLimpia < modAcc.descripcionMejor.texto)
      ) {
        modAcc.descripcionMejor = { texto: descLimpia, pares };
      }
    }

    let modDefAcc = modAcc.defectosMap.get(r.defectoId);
    if (!modDefAcc) {
      modDefAcc = {
        defectoId: r.defectoId,
        clave: r.defectoClave,
        defecto: r.defectoNombre,
        pares: 0,
        incidencias: 0,
      };
      modAcc.defectosMap.set(r.defectoId, modDefAcc);
    }
    modDefAcc.pares += pares;
    modDefAcc.incidencias += inc;

    // C. Acumulador de cruces (Defecto × Modelo)
    const cruceKey = `${r.defectoId}|${modeloKey}`;
    let cruceAcc = crucesMap.get(cruceKey);
    if (!cruceAcc) {
      cruceAcc = {
        defectoId: r.defectoId,
        defectoClave: r.defectoClave,
        defectoNombre: r.defectoNombre,
        modeloKey,
        modelo: r.modeloNorm,
        esConcentradoSinLote: r.esConcentradoSinLote,
        paresDefectuosos: 0,
        incidencias: 0,
      };
      crucesMap.set(cruceKey, cruceAcc);
    }
    cruceAcc.paresDefectuosos += pares;
    cruceAcc.incidencias += inc;
  }

  const defectosOrdenados: KpiAnalisisDefectoItem[] = Array.from(defectosMap.values())
    .sort((a, b) => {
      if (b.pares !== a.pares) return b.pares - a.pares;
      if (b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
      return a.defecto.localeCompare(b.defecto, "es");
    })
    .map((d) => {
      const topMod = Array.from(d.modelosMap.values()).sort((a, b) => {
        if (b.pares !== a.pares) return b.pares - a.pares;
        if (b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
        return a.modelo.localeCompare(b.modelo, "es");
      })[0];

      return {
        defectoId: d.defectoId,
        clave: d.clave,
        defecto: d.defecto,
        clasificacion: d.clasificacion,
        paresDefectuosos: d.pares,
        incidencias: d.incidencias,
        participacionPct: redondearPct(d.pares, totalParesDefectuosos),
        modelosAfectados: d.modelosMap.size,
        modeloPrincipal: topMod
          ? {
              modeloKey: topMod.modeloKey,
              modelo: topMod.modelo,
              esConcentradoSinLote: topMod.esConcentradoSinLote,
              pares: topMod.pares,
            }
          : null,
      };
    });

  // Contar variantes máximas por modelo a partir de filas agregadas (SQL ya devolvió COUNT(DISTINCT))
  const variantesMaxPorModelo = new Map<string, number>();
  for (const r of filasActivas) {
    if (r.esConcentradoSinLote) continue;
    const mk = construirModeloKey(r.modeloNorm, false);
    const prev = variantesMaxPorModelo.get(mk) || 0;
    if (r.variantesDescripcion > prev) {
      variantesMaxPorModelo.set(mk, r.variantesDescripcion);
    }
  }

  const modelosOrdenados: KpiAnalisisModeloItem[] = Array.from(modelosMap.values())
    .sort((a, b) => {
      if (b.pares !== a.pares) return b.pares - a.pares;
      if (b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
      return a.modelo.localeCompare(b.modelo, "es");
    })
    .map((m) => {
      const topDef = Array.from(m.defectosMap.values()).sort((a, b) => {
        if (b.pares !== a.pares) return b.pares - a.pares;
        if (b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
        return a.defecto.localeCompare(b.defecto, "es");
      })[0];

      const variantesCalc = Math.max(
        m.descripciones.size,
        variantesMaxPorModelo.get(m.modeloKey) || 0
      );

      return {
        modeloKey: m.modeloKey,
        modelo: m.modelo,
        descripcion: m.esConcentradoSinLote ? null : m.descripcionMejor?.texto ?? null,
        variantesDescripcion: m.esConcentradoSinLote ? 0 : variantesCalc,
        esConcentradoSinLote: m.esConcentradoSinLote,
        etiquetaEspecial: m.esConcentradoSinLote ? ETIQUETA_CONCENTRADO_SIN_LOTE : null,
        paresDefectuosos: m.pares,
        incidencias: m.incidencias,
        tiposDefectos: m.defectosMap.size,
        participacionPct: redondearPct(m.pares, totalParesDefectuosos),
        defectoPrincipal: topDef
          ? {
              defectoId: topDef.defectoId,
              clave: topDef.clave,
              defecto: topDef.defecto,
              pares: topDef.pares,
            }
          : null,
      };
    });

  const crucesOrdenados: KpiAnalisisCruceItem[] = Array.from(crucesMap.values())
    .sort((a, b) => {
      if (b.paresDefectuosos !== a.paresDefectuosos) return b.paresDefectuosos - a.paresDefectuosos;
      if (b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
      const cmpDef = a.defectoNombre.localeCompare(b.defectoNombre, "es");
      if (cmpDef !== 0) return cmpDef;
      return a.modelo.localeCompare(b.modelo, "es");
    })
    .map((c) => ({
      ...c,
      participacionPct: redondearPct(c.paresDefectuosos, totalParesDefectuosos),
    }));

  const paresTop5Modelos = modelosOrdenados
    .slice(0, 5)
    .reduce((acc, item) => acc + item.paresDefectuosos, 0);
  const paresTop5Defectos = defectosOrdenados
    .slice(0, 5)
    .reduce((acc, item) => acc + item.paresDefectuosos, 0);

  const esResumen = params.modo === "resumen";

  return {
    resumen: {
      totalParesOficialKpis,
      totalIncidenciasOficialKpis,
      totalParesDefectuosos,
      totalIncidencias,
      totalDefectosDistintos: defectosOrdenados.length,
      totalModelosDistintos: modelosOrdenados.length,
      concentracionTop5ModelosPct: redondearPct(paresTop5Modelos, totalParesDefectuosos),
      concentracionTop5DefectosPct: redondearPct(paresTop5Defectos, totalParesDefectuosos),
      contieneConcentradoSinLote,
      incluirConcentradoSinLote: params.incluirConcentradoSinLote,
      paresConcentradoSinLote,
      incidenciasConcentradoSinLote,
    },
    defectos: esResumen ? defectosOrdenados.slice(0, 5) : defectosOrdenados,
    modelos: esResumen ? modelosOrdenados.slice(0, 5) : modelosOrdenados,
    cruces: esResumen ? crucesOrdenados.slice(0, 5) : crucesOrdenados,
  };
}

interface AmbitoResuelto {
  clave: string;
  nombre: string;
  tipo: "GENERAL" | "DEPARTAMENTO" | "LINEA" | "AGRUPACION";
  deptoIds: number[];
  lineaCodigo: string | null;
  acabadoId: number;
  adornoId: number;
}

interface RawAggRow {
  defDeptoId: number;
  defectoId: number;
  defectoClave: number;
  defectoNombre: string;
  clasificacion: "CRITICO" | "MAYOR" | "MENOR";
  modeloNorm: string;
  lineaTexto: string | null;
  esConcentradoSinLote: bigint | number;
  totalIncidencias: bigint | number;
  totalPares: bigint | number;
  variantesDescripcion: bigint | number;
  descripcionMuestra: string | null;
}

interface RawDetalleRow {
  detalleId: number;
  inspeccionId: number;
  folio: string;
  fechaInspeccion: Date;
  procedencia: "WEB" | "LEGACY";
  lote: string | null;
  lista: string | null;
  modeloNorm: string;
  descripcionLote: string | null;
  esConcentradoSinLote: bigint | number;
  defectoId: number;
  defectoClave: number;
  defectoNombre: string;
  clasificacion: "CRITICO" | "MAYOR" | "MENOR";
  paresDefectuosos: number;
  defDeptoId: number;
  defDeptoNombre: string;
  audDeptoId: number;
  audDeptoNombre: string;
  lugarDeteccionDetalle: string | null;
  lugarDeteccionCabecera: string | null;
  esDeptoExterno: number | boolean | null;
  lineaTexto: string | null;
  inspectorTexto: string | null;
  inspectorNombre: string | null;
  inspectorUsuario: string | null;
}

export class KpisAnalisisModelosService {
  private async resolverAmbito(
    ambitoRaw: string,
    yearWeek: number,
    lineaId?: number
  ): Promise<AmbitoResuelto> {
    const lineaActiva = await resolverLineaActiva(lineaId);
    const esBota = esLineaBota(lineaActiva.codigo);
    const [configs, deptosCatalogoDb] = await Promise.all([
      resolverConfiguracionDepartamentosEnSemana(yearWeek, lineaActiva.id),
      prisma.departamento.findMany({
        where: { estado: "ACTIVO", eliminadoEn: null },
        select: { id: true, codigo: true, nombre: true },
        orderBy: { id: "asc" },
      }),
    ]);

    const deptoAcabado = esBota
      ? deptosCatalogoDb.find((d) => d.codigo.toUpperCase().includes("ACABADO"))
      : undefined;
    const acabadoId = deptoAcabado?.id ?? -1;
    const deptoAdorno = esBota
      ? deptosCatalogoDb.find((d) => d.codigo.toUpperCase().includes("ADORNO"))
      : undefined;
    const adornoId = deptoAdorno?.id ?? -1;

    const deptosReporte = configs.filter(
      (c) => c.incluirEnReporte && c.departamentoId !== null
    );
    const ambitoNorm = (ambitoRaw || "GENERAL").trim().toUpperCase();

    if (ambitoNorm === "GENERAL") {
      return {
        clave: "GENERAL",
        nombre: "GENERAL (PLANTA)",
        tipo: "GENERAL",
        deptoIds: deptosReporte.map((d) => d.departamentoId!),
        lineaCodigo: null,
        acabadoId,
        adornoId,
      };
    }

    if (ambitoNorm.startsWith("GRP:")) {
      const agrupaciones = esBota
        ? resolverAgrupacionesKpi(
            deptosReporte.map((c) => ({
              id: c.departamentoId!,
              codigo: c.codigo,
              nombre: c.nombre,
            }))
          )
        : [];
      const agr = agrupaciones.find((a) => a.claveDeptoReporte === ambitoNorm);
      if (!agr) {
        throw new BadRequestError(`Agrupación KPI no encontrada o inactiva: ${ambitoRaw}`);
      }
      return {
        clave: agr.claveDeptoReporte,
        nombre: agr.nombre,
        tipo: "AGRUPACION",
        deptoIds: agr.integrantesIds,
        lineaCodigo: null,
        acabadoId,
        adornoId,
      };
    }

    const matchDepto = ambitoNorm.match(/^DEPTO:(\d+)(?::(GENERAL|L\d+))?$/);
    if (matchDepto) {
      const deptoId = Number(matchDepto[1]);
      const sufijo = matchDepto[2] || "GENERAL";
      const deptoDb = deptosCatalogoDb.find((d) => d.id === deptoId);
      if (!deptoDb) {
        throw new BadRequestError(`Departamento no encontrado o inactivo: ${deptoId}`);
      }

      if (sufijo !== "GENERAL") {
        const lineaNorm = normalizarLineaAnalisis(sufijo);
        if (!lineaNorm) {
          throw new BadRequestError(`Código de línea inválido: ${sufijo}`);
        }
        return {
          clave: `DEPTO:${deptoId}:${lineaNorm}`,
          nombre: `${deptoDb.nombre} — Línea ${lineaNorm.slice(1)}`,
          tipo: "LINEA",
          deptoIds: [deptoId],
          lineaCodigo: lineaNorm,
          acabadoId,
          adornoId,
        };
      }

      return {
        clave: `DEPTO:${deptoId}`,
        nombre: deptoDb.nombre,
        tipo: "DEPARTAMENTO",
        deptoIds: [deptoId],
        lineaCodigo: null,
        acabadoId,
        adornoId,
      };
    }

    throw new BadRequestError(`Ámbito de análisis inválido: ${ambitoRaw}`);
  }

  async obtenerAnalisisModelos(params: {
    periodo?: PeriodoKpis;
    anioIso?: number;
    semanaIso?: number;
    anio?: number;
    mes?: number;
    fechaDesde?: string;
    fechaHasta?: string;
    lineaId?: number;
    ambito?: string;
    incluirConcentradoSinLote?: boolean;
    modo?: "completo" | "resumen";
  }): Promise<KpisAnalisisModelosResponse> {
    const periodoResuelto = resolverPeriodoKpis(params);
    const objetivo = periodoResuelto.semanaReferencia;
    const ambito = await this.resolverAmbito(
      params.ambito || "GENERAL",
      objetivo.yearWeek,
      params.lineaId
    );
    const incluirConcentradoSinLote = params.incluirConcentradoSinLote !== false;
    const modo = params.modo || "completo";

    let filasAgregadas: FilaAgregadaAnalisisModelos[] = [];

    if (ambito.deptoIds.length > 0) {
      const rawRows = await prisma.$queryRaw<RawAggRow[]>`
        SELECT
          t.defDeptoId,
          t.defectoId,
          t.defectoClave,
          t.defectoNombre,
          t.clasificacion,
          t.modeloNorm,
          t.lineaTexto,
          t.esConcentradoSinLote,
          COUNT(*) AS totalIncidencias,
          CAST(SUM(t.paresDefectuosos) AS UNSIGNED) AS totalPares,
          COUNT(DISTINCT t.descripcionValida) AS variantesDescripcion,
          MAX(t.descripcionValida) AS descripcionMuestra
        FROM (
          SELECT
            d.def_depto_id AS defDeptoId,
            d.defecto_id AS defectoId,
            def.clave AS defectoClave,
            def.defecto AS defectoNombre,
            def.clasificacion AS clasificacion,
            COALESCE(
              UPPER(TRIM(COALESCE(NULLIF(TRIM(l.modelo), ''), NULLIF(TRIM(c.modelo_texto), '')))),
              ${MODELO_SIN_DATO}
            ) AS modeloNorm,
            CASE
              WHEN c.procedencia = 'LEGACY'
                AND c.departamento_auditoria_id = ${ambito.adornoId}
                AND d.def_depto_id = ${ambito.acabadoId}
                AND oho.archivo_origen = 'Df_Ado.txt'
                THEN d.linea_responsable_texto
              ELSE c.linea_texto
            END AS lineaTexto,
            CASE
              WHEN c.lote_id IS NULL
                AND oho.archivo_origen = 'Df_Ado.txt'
                AND UPPER(TRIM(COALESCE(c.modelo_texto, ''))) = ${MODELO_CONCENTRADO_ADORNO}
                THEN 1
              ELSE 0
            END AS esConcentradoSinLote,
            CASE
              WHEN l.descripcion IS NOT NULL
                AND UPPER(TRIM(l.descripcion)) NOT IN ('', 'NA', 'N/A', 'SIN DESCRIPCION', 'SIN DESCRIPCIÓN', '-', 'NINGUNA')
                THEN TRIM(l.descripcion)
              ELSE NULL
            END AS descripcionValida,
            d.pares_defectuosos AS paresDefectuosos
          FROM inspecciones_detalle d
          INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
          INNER JOIN defectos def ON def.id = d.defecto_id
          LEFT JOIN produccion_lotes l ON l.id = c.lote_id
          LEFT JOIN inspecciones_historicas_origen oho ON oho.id = d.historico_origen_id
          WHERE d.eliminado_en IS NULL
            AND c.eliminado_en IS NULL
            AND c.fecha_inspeccion >= ${periodoResuelto.inicioUtc}
            AND c.fecha_inspeccion < ${periodoResuelto.finUtc}
            AND d.def_depto_id IN (${Prisma.join(ambito.deptoIds)})
        ) t
        GROUP BY
          t.defDeptoId,
          t.defectoId,
          t.defectoClave,
          t.defectoNombre,
          t.clasificacion,
          t.modeloNorm,
          t.lineaTexto,
          t.esConcentradoSinLote
      `;

      filasAgregadas = rawRows
        .filter((r) => {
          if (ambito.lineaCodigo !== null) {
            return normalizarLineaAnalisis(r.lineaTexto) === ambito.lineaCodigo;
          }
          return true;
        })
        .map((r) => ({
          defDeptoId: Number(r.defDeptoId),
          defectoId: Number(r.defectoId),
          defectoClave: Number(r.defectoClave),
          defectoNombre: r.defectoNombre,
          clasificacion: r.clasificacion,
          modeloNorm: r.modeloNorm || MODELO_SIN_DATO,
          lineaTexto: r.lineaTexto,
          esConcentradoSinLote: Number(r.esConcentradoSinLote) === 1,
          totalIncidencias: Number(r.totalIncidencias) || 0,
          totalPares: Number(r.totalPares) || 0,
          variantesDescripcion: Number(r.variantesDescripcion) || 0,
          descripcionMuestra: r.descripcionMuestra ?? null,
        }));
    }

    const construido = construirAnalisisDesdeFilasAgregadas({
      filas: filasAgregadas,
      incluirConcentradoSinLote,
      modo,
    });

    return {
      semana: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        codigo: objetivo.codigo,
        fechaInicio: periodoResuelto.fechaInicio,
        fechaFin: periodoResuelto.fechaFin,
        label: periodoResuelto.label,
      },
      ambito: {
        clave: ambito.clave,
        nombre: ambito.nombre,
        tipo: ambito.tipo,
        lineaCodigo: ambito.lineaCodigo,
      },
      ...construido,
    };
  }

  async obtenerDetalleIncidencias(params: {
    periodo?: PeriodoKpis;
    anioIso?: number;
    semanaIso?: number;
    anio?: number;
    mes?: number;
    fechaDesde?: string;
    fechaHasta?: string;
    lineaId?: number;
    ambito?: string;
    defectoId?: number;
    modelo?: string;
    soloConcentradoSinLote?: boolean;
    incluirConcentradoSinLote?: boolean;
    page?: number;
    limit?: number;
  }): Promise<KpisAnalisisDetalleResponse> {
    const periodoResuelto = resolverPeriodoKpis(params);
    const objetivo = periodoResuelto.semanaReferencia;
    const ambito = await this.resolverAmbito(
      params.ambito || "GENERAL",
      objetivo.yearWeek,
      params.lineaId
    );

    const incluirConcentradoSinLote = params.incluirConcentradoSinLote !== false;
    const soloConcentradoSinLote =
      typeof params.soloConcentradoSinLote === "boolean"
        ? params.soloConcentradoSinLote
        : null;
    const modeloFiltro = params.modelo ? params.modelo.trim().toUpperCase() : null;
    const defectoIdFiltro = params.defectoId ?? null;
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(200, Math.max(1, params.limit ?? 50));
    const offset = (page - 1) * limit;

    if (ambito.deptoIds.length === 0) {
      return {
        semana: {
          anioIso: objetivo.anioIso,
          semanaIso: objetivo.semanaIso,
          yearWeek: objetivo.yearWeek,
          fechaInicio: periodoResuelto.fechaInicio,
          fechaFin: periodoResuelto.fechaFin,
          label: periodoResuelto.label,
        },
        ambito: {
          clave: ambito.clave,
          nombre: ambito.nombre,
          tipo: ambito.tipo,
          lineaCodigo: ambito.lineaCodigo,
        },
        filtrosAplicados: {
          defectoId: defectoIdFiltro,
          modelo: modeloFiltro,
          soloConcentradoSinLote,
          incluirConcentradoSinLote,
        },
        totales: { totalIncidencias: 0, totalParesDefectuosos: 0 },
        paginacion: { page, limit, totalPages: 1 },
        items: [],
      };
    }

    const filtrosExternos: Prisma.Sql[] = [Prisma.sql`1 = 1`];

    if (defectoIdFiltro !== null) {
      filtrosExternos.push(Prisma.sql`t.defectoId = ${defectoIdFiltro}`);
    }
    if (modeloFiltro !== null) {
      filtrosExternos.push(Prisma.sql`t.modeloNorm = ${modeloFiltro}`);
    }
    if (soloConcentradoSinLote === true) {
      filtrosExternos.push(Prisma.sql`t.esConcentradoSinLote = 1`);
    } else if (soloConcentradoSinLote === false || !incluirConcentradoSinLote) {
      filtrosExternos.push(Prisma.sql`t.esConcentradoSinLote = 0`);
    }
    if (ambito.lineaCodigo !== null) {
      const lineaNum = ambito.lineaCodigo.startsWith("L")
        ? ambito.lineaCodigo.slice(1)
        : ambito.lineaCodigo;
      filtrosExternos.push(
        Prisma.sql`UPPER(TRIM(COALESCE(t.lineaTexto, ''))) IN (${ambito.lineaCodigo}, ${lineaNum})`
      );
    }

    const whereExterno = Prisma.join(filtrosExternos, " AND ");

    const baseSubquery = Prisma.sql`
      SELECT
        d.id AS detalleId,
        c.id AS inspeccionId,
        c.folio AS folio,
        c.fecha_inspeccion AS fechaInspeccion,
        c.procedencia AS procedencia,
        l.lote AS lote,
        l.lista AS lista,
        COALESCE(
          UPPER(TRIM(COALESCE(NULLIF(TRIM(l.modelo), ''), NULLIF(TRIM(c.modelo_texto), '')))),
          ${MODELO_SIN_DATO}
        ) AS modeloNorm,
        l.descripcion AS descripcionLote,
        CASE
          WHEN c.lote_id IS NULL
            AND oho.archivo_origen = 'Df_Ado.txt'
            AND UPPER(TRIM(COALESCE(c.modelo_texto, ''))) = ${MODELO_CONCENTRADO_ADORNO}
            THEN 1
          ELSE 0
        END AS esConcentradoSinLote,
        d.defecto_id AS defectoId,
        def.clave AS defectoClave,
        def.defecto AS defectoNombre,
        def.clasificacion AS clasificacion,
        d.pares_defectuosos AS paresDefectuosos,
        d.def_depto_id AS defDeptoId,
        depResp.nombre AS defDeptoNombre,
        c.departamento_auditoria_id AS audDeptoId,
        depAud.nombre AS audDeptoNombre,
        d.lugar_deteccion_texto AS lugarDeteccionDetalle,
        c.lugar_deteccion_texto AS lugarDeteccionCabecera,
        d.es_depto_externo AS esDeptoExterno,
        CASE
          WHEN c.procedencia = 'LEGACY'
            AND c.departamento_auditoria_id = ${ambito.adornoId}
            AND d.def_depto_id = ${ambito.acabadoId}
            AND oho.archivo_origen = 'Df_Ado.txt'
            THEN d.linea_responsable_texto
          ELSE c.linea_texto
        END AS lineaTexto,
        c.inspector_texto AS inspectorTexto,
        u.nombre AS inspectorNombre,
        u.usuario AS inspectorUsuario
      FROM inspecciones_detalle d
      INNER JOIN inspecciones_cabecera c ON c.id = d.inspeccion_id
      INNER JOIN defectos def ON def.id = d.defecto_id
      INNER JOIN departamentos depResp ON depResp.id = d.def_depto_id
      INNER JOIN departamentos depAud ON depAud.id = c.departamento_auditoria_id
      INNER JOIN usuarios u ON u.id = c.inspector_id
      LEFT JOIN produccion_lotes l ON l.id = c.lote_id
      LEFT JOIN inspecciones_historicas_origen oho ON oho.id = d.historico_origen_id
      WHERE d.eliminado_en IS NULL
        AND c.eliminado_en IS NULL
        AND c.fecha_inspeccion >= ${periodoResuelto.inicioUtc}
        AND c.fecha_inspeccion < ${periodoResuelto.finUtc}
        AND d.def_depto_id IN (${Prisma.join(ambito.deptoIds)})
    `;

    const [totalesRows, detalleRows] = await Promise.all([
      prisma.$queryRaw<Array<{ totalIncidencias: bigint | number; totalPares: bigint | number }>>`
        SELECT
          COUNT(*) AS totalIncidencias,
          COALESCE(CAST(SUM(t.paresDefectuosos) AS UNSIGNED), 0) AS totalPares
        FROM (${baseSubquery}) t
        WHERE ${whereExterno}
      `,
      prisma.$queryRaw<RawDetalleRow[]>`
        SELECT t.*
        FROM (${baseSubquery}) t
        WHERE ${whereExterno}
        ORDER BY t.fechaInspeccion DESC, t.detalleId DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
    ]);

    const totalIncidencias = Number(totalesRows[0]?.totalIncidencias ?? 0);
    const totalParesDefectuosos = Number(totalesRows[0]?.totalPares ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalIncidencias / limit));

    const items: KpiAnalisisDetalleItem[] = detalleRows.map((r) => {
      const esConcentrado = Number(r.esConcentradoSinLote) === 1;
      const esExterno =
        r.esDeptoExterno !== null && r.esDeptoExterno !== undefined
          ? Boolean(Number(r.esDeptoExterno))
          : Number(r.defDeptoId) !== Number(r.audDeptoId);

      const lugarDeteccion =
        (r.lugarDeteccionDetalle || "").trim() ||
        (r.lugarDeteccionCabecera || "").trim() ||
        r.audDeptoNombre;

      const inspector =
        (r.inspectorTexto || "").trim() ||
        (r.inspectorNombre || "").trim() ||
        (r.inspectorUsuario || "").trim() ||
        "SIN INSPECTOR";

      return {
        detalleId: Number(r.detalleId),
        inspeccionId: Number(r.inspeccionId),
        folio: r.folio,
        fecha: r.fechaInspeccion instanceof Date
          ? r.fechaInspeccion.toISOString()
          : new Date(r.fechaInspeccion).toISOString(),
        procedencia: r.procedencia,
        lote: r.lote ?? null,
        lista: r.lista ?? null,
        modelo: r.modeloNorm || MODELO_SIN_DATO,
        descripcion: esConcentrado ? null : esDescripcionConfiable(r.descripcionLote),
        esConcentradoSinLote: esConcentrado,
        etiquetaEspecial: esConcentrado ? ETIQUETA_CONCENTRADO_SIN_LOTE : null,
        defectoId: Number(r.defectoId),
        defectoClave: Number(r.defectoClave),
        defectoNombre: r.defectoNombre,
        clasificacion: r.clasificacion,
        paresDefectuosos: Number(r.paresDefectuosos) || 0,
        departamentoResponsableId: Number(r.defDeptoId),
        departamentoResponsable: r.defDeptoNombre,
        departamentoAuditoriaId: Number(r.audDeptoId),
        departamentoAuditoria: r.audDeptoNombre,
        lugarDeteccion,
        esDeptoExterno: esExterno,
        linea: normalizarLineaAnalisis(r.lineaTexto),
        inspector,
      };
    });

    return {
      semana: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        fechaInicio: objetivo.fechaInicio,
        fechaFin: objetivo.fechaFin,
        label: objetivo.label,
      },
      ambito: {
        clave: ambito.clave,
        nombre: ambito.nombre,
        tipo: ambito.tipo,
        lineaCodigo: ambito.lineaCodigo,
      },
      filtrosAplicados: {
        defectoId: defectoIdFiltro,
        modelo: modeloFiltro,
        soloConcentradoSinLote,
        incluirConcentradoSinLote,
      },
      totales: {
        totalIncidencias,
        totalParesDefectuosos,
      },
      paginacion: {
        page,
        limit,
        totalPages,
      },
      items,
    };
  }
}

export const kpisAnalisisModelosService = new KpisAnalisisModelosService();
