/**
 * Definición centralizada de agrupaciones lógicas de departamentos para KPIs de Calidad.
 *
 * No crea registros ficticios en la tabla `departamentos` ni duplica incidencias en
 * los totales generales de planta; funciona exclusivamente como vista analítica consolidada.
 */

export interface KpiAgrupacionConfig {
  clave: string;
  claveDeptoReporte: string;
  codigo: string;
  /** Nombre visible en UI, presentaciones y exportaciones. */
  nombre: string;
  /** Descripción técnica interna (no se muestra en la interfaz). */
  descripcionTecnica: string;
  codigosIntegrantes: string[];
  insertarDespuesDeCodigo: string;
  mostrarIndiceDefectos: boolean;
  mostrarTendenciaSemanal: boolean;
  mostrarEficiencia: boolean;
}

export interface KpiAgrupacionResuelta extends KpiAgrupacionConfig {
  integrantesIds: number[];
}

export const KPI_AGRUPACIONES_CONFIG: readonly KpiAgrupacionConfig[] = [
  {
    clave: "SIGMA",
    claveDeptoReporte: "GRP:SIGMA",
    codigo: "SIGMA",
    nombre: "SIGMA",
    descripcionTecnica: "SIGMA (BORDADO Y LÁSER | PRELIMINARES)",
    codigosIntegrantes: ["PRELIMINARES", "BORDADO_Y_LASER"],
    insertarDespuesDeCodigo: "BORDADO_Y_LASER",
    mostrarIndiceDefectos: false,
    mostrarTendenciaSemanal: false,
    mostrarEficiencia: false,
  },
];

function normalizarCodigoDepto(codigo: string): string {
  return codigo.trim().toUpperCase().replace(/\s+/g, "_");
}

/**
 * Resuelve los IDs reales de los departamentos integrantes a partir del catálogo activo.
 * Nunca asume IDs fijos; solo retorna agrupaciones cuyos integrantes existen en el catálogo.
 */
export function resolverAgrupacionesKpi(
  departamentos: Array<{ id: number; codigo: string; nombre: string }>
): KpiAgrupacionResuelta[] {
  const mapaPorCodigo = new Map<string, number>();
  for (const d of departamentos) {
    mapaPorCodigo.set(normalizarCodigoDepto(d.codigo), d.id);
  }

  const resueltas: KpiAgrupacionResuelta[] = [];
  for (const cfg of KPI_AGRUPACIONES_CONFIG) {
    const integrantesIds = cfg.codigosIntegrantes
      .map((cod) => mapaPorCodigo.get(normalizarCodigoDepto(cod)))
      .filter((id): id is number => typeof id === "number");

    if (integrantesIds.length === cfg.codigosIntegrantes.length) {
      resueltas.push({
        ...cfg,
        integrantesIds,
      });
    }
  }

  return resueltas;
}
