export interface TerminalDepartamentoSnapshotItem {
  departamentoId: number;
  codigo: string;
  nombre: string;
  esPrincipal: boolean;
}

export interface CalcularLugarDeteccionParams {
  terminalNombre: string;
  departamentoPrincipalNombre?: string;
  departamentosActivos: Array<{
    departamentoId: number;
    codigo?: string;
    nombre: string;
    esPrincipal?: boolean;
  }>;
}

export interface ClasificarDefectoTerminalParams extends CalcularLugarDeteccionParams {
  defectoDepartamentoId: number;
  defectoDepartamentoNombre: string;
}

export interface ClasificacionDefectoTerminalResult {
  departamentoPropietarioId: number;
  departamentoPropietarioNombre: string;
  lugarDeteccionTexto: string;
  esDeptoExterno: boolean;
  nomenclaturaTexto: string;
}

/**
 * Determina el nombre del lugar de detección general de la terminal
 * (usado a nivel de cabecera de inspección):
 * - Si la terminal tiene exactamente 1 departamento activo asociado: nombre de ese departamento.
 * - Si la terminal tiene 2 o más departamentos activos asociados: nombre visible de la terminal (ej. SIGMA).
 */
export function resolverLugarDeteccionTerminal(params: CalcularLugarDeteccionParams): string {
  const activos = (params.departamentosActivos || []).filter(
    (d) => d && typeof d.nombre === "string" && d.nombre.trim().length > 0
  );

  if (activos.length === 1) {
    return activos[0].nombre.trim();
  }

  if (activos.length >= 2) {
    return params.terminalNombre.trim();
  }

  // Fallback para registros donde solo se conoce el departamento principal o nombre de terminal
  return (params.departamentoPrincipalNombre || params.terminalNombre || "").trim();
}

/**
 * Determina el lugar de detección específico para un defecto capturado en la terminal:
 * 1. Si el defecto pertenece a uno de los departamentos activos de la terminal (defecto propio):
 *    -> El lugar de detección es exactamente ese departamento (ej. PRELIMINARES o BORDADO Y LÁSER).
 *    -> esDeptoExterno = false.
 * 2. Si el defecto NO pertenece a los departamentos de la terminal (defecto externo):
 *    -> Si la terminal tiene exactamente 1 departamento activo: nombre de ese departamento.
 *    -> Si la terminal tiene 2 o más departamentos activos (estación compartida): nombre personalizado
 *       de la terminal (ej. SIGMA) para no adivinar cuál de los departamentos lo detectó.
 *    -> esDeptoExterno = true.
 */
export function resolverLugarDeteccionDefecto(
  params: ClasificarDefectoTerminalParams
): { lugarDeteccionTexto: string; esDeptoExterno: boolean } {
  const activos = (params.departamentosActivos || []).filter(
    (d) => d && typeof d.nombre === "string" && d.nombre.trim().length > 0
  );
  const activosIds = new Set(activos.map((d) => Number(d.departamentoId)));
  const defDeptoId = Number(params.defectoDepartamentoId);

  // ¿El defecto pertenece a uno de los departamentos activos de la terminal?
  const esPropio = activosIds.has(defDeptoId);

  let lugarTexto: string;
  if (activos.length >= 2) {
    // En estaciones multidepartamento (ej. SIGMA), el lugar de detección siempre es la terminal
    lugarTexto = params.terminalNombre.trim();
  } else if (activos.length === 1) {
    lugarTexto = activos[0].nombre.trim();
  } else if (esPropio) {
    lugarTexto = params.defectoDepartamentoNombre.trim();
  } else {
    lugarTexto = (params.departamentoPrincipalNombre || params.terminalNombre || "").trim();
  }

  return {
    lugarDeteccionTexto: lugarTexto,
    esDeptoExterno: !esPropio,
  };
}

/**
 * Construye la descripción reglamentaria:
 * `DEFECTO DE {DEPARTAMENTO_PROPIETARIO} ENCONTRADO EN {LUGAR_DE_DETECCION}`
 */
export function construirNomenclaturaDefecto(
  departamentoPropietarioNombre: string,
  lugarDeteccionTexto: string
): string {
  const propietario = departamentoPropietarioNombre.trim().toUpperCase();
  const lugar = lugarDeteccionTexto.trim().toUpperCase();
  return `DEFECTO DE ${propietario} ENCONTRADO EN ${lugar}`;
}

/**
 * Evalúa integralmente un defecto capturado en una terminal (individual o compartida):
 * 1. Conserva `Defecto.departamentoId` como departamento propietario inmutable.
 * 2. Calcula `lugarDeteccionTexto` y `esDeptoExterno` según pertenencia a la terminal.
 * 3. Construye `nomenclaturaTexto`.
 */
export function clasificarDefectoEnTerminal(
  params: ClasificarDefectoTerminalParams
): ClasificacionDefectoTerminalResult {
  const { lugarDeteccionTexto, esDeptoExterno } = resolverLugarDeteccionDefecto(params);
  const deptoPropietarioNombre = params.defectoDepartamentoNombre.trim();

  const nomenclaturaTexto = construirNomenclaturaDefecto(
    deptoPropietarioNombre,
    lugarDeteccionTexto
  );

  return {
    departamentoPropietarioId: Number(params.defectoDepartamentoId),
    departamentoPropietarioNombre: deptoPropietarioNombre,
    lugarDeteccionTexto,
    esDeptoExterno,
    nomenclaturaTexto,
  };
}

export interface EquivalenciasExternosContext {
  departamentosIds: number[];
  /** Para cada departamentoId, conjunto de IDs de departamentos equivalentes (incluyéndose a sí mismo). */
  deptosEquivalentesPorDepto: Map<number, Set<number>>;
  /** Para cada departamentoId, IDs de terminales compartidas (ej. SIGMA) donde participa. */
  terminalesEquivalentesPorDepto: Map<number, Set<number>>;
  /** Para cada departamentoId, nombres de terminales compartidas (ej. "SIGMA") donde participa. */
  nombresTerminalesEquivalentesPorDepto: Map<number, Set<string>>;
}

/**
 * Construye los mapas de equivalencia departamental (ej. SIGMA = PRELIMINARES + BORDADO Y LÁSER)
 * a partir de agrupaciones lógicas y terminales multidepartamento reales.
 */
export function construirContextoEquivalenciasExternos(params: {
  departamentosIds: number[];
  gruposEquivalentes: ReadonlyArray<ReadonlyArray<number>>;
  terminalesCompartidas: ReadonlyArray<{
    id: number;
    nombre: string;
    departamentosIds: ReadonlyArray<number>;
  }>;
}): EquivalenciasExternosContext {
  const deptosEquivalentesPorDepto = new Map<number, Set<number>>();
  const terminalesEquivalentesPorDepto = new Map<number, Set<number>>();
  const nombresTerminalesEquivalentesPorDepto = new Map<number, Set<string>>();

  const ensureDepto = (id: number) => {
    if (!deptosEquivalentesPorDepto.has(id)) {
      deptosEquivalentesPorDepto.set(id, new Set<number>([id]));
    }
    if (!terminalesEquivalentesPorDepto.has(id)) {
      terminalesEquivalentesPorDepto.set(id, new Set<number>());
    }
    if (!nombresTerminalesEquivalentesPorDepto.has(id)) {
      nombresTerminalesEquivalentesPorDepto.set(id, new Set<string>());
    }
  };

  for (const id of params.departamentosIds) {
    ensureDepto(id);
  }

  for (const grupo of params.gruposEquivalentes) {
    for (const idA of grupo) {
      ensureDepto(idA);
      for (const idB of grupo) {
        deptosEquivalentesPorDepto.get(idA)!.add(idB);
      }
    }
  }

  for (const term of params.terminalesCompartidas) {
    if (term.departamentosIds.length < 2) continue;
    const nombreNorm = term.nombre.trim();
    for (const idA of term.departamentosIds) {
      ensureDepto(idA);
      terminalesEquivalentesPorDepto.get(idA)!.add(term.id);
      if (nombreNorm) {
        nombresTerminalesEquivalentesPorDepto.get(idA)!.add(nombreNorm);
      }
      for (const idB of term.departamentosIds) {
        deptosEquivalentesPorDepto.get(idA)!.add(idB);
      }
    }
  }

  return {
    departamentosIds: Array.from(deptosEquivalentesPorDepto.keys()),
    deptosEquivalentesPorDepto,
    terminalesEquivalentesPorDepto,
    nombresTerminalesEquivalentesPorDepto,
  };
}

/**
 * Regla pura de clasificación externo/interno considerando:
 * - `esDeptoExterno = true` -> siempre externo.
 * - `esDeptoExterno = false` -> siempre interno (clasificación explícita de captura).
 * - `esDeptoExterno = null` -> compara departamento responsable vs detección aplicando equivalencias SIGMA.
 */
export function esDetalleExternoConEquivalencia(params: {
  esDeptoExterno: boolean | null | undefined;
  defDeptoId: number;
  departamentoAuditoriaId: number;
  terminalId?: number | null;
  lugarDeteccionTexto?: string | null;
  contexto: EquivalenciasExternosContext;
}): boolean {
  if (typeof params.esDeptoExterno === "boolean") {
    return params.esDeptoExterno;
  }

  if (params.defDeptoId === params.departamentoAuditoriaId) {
    return false;
  }

  const eqDeptos = params.contexto.deptosEquivalentesPorDepto.get(params.defDeptoId);
  if (eqDeptos?.has(params.departamentoAuditoriaId)) {
    return false;
  }

  if (params.terminalId !== null && params.terminalId !== undefined) {
    const eqTerms = params.contexto.terminalesEquivalentesPorDepto.get(params.defDeptoId);
    if (eqTerms?.has(params.terminalId)) {
      return false;
    }
  }

  const lugarUpper = (params.lugarDeteccionTexto || "").trim().toUpperCase();
  if (lugarUpper) {
    const eqNombres = params.contexto.nombresTerminalesEquivalentesPorDepto.get(params.defDeptoId);
    if (eqNombres) {
      for (const n of eqNombres) {
        if (n.toUpperCase() === lugarUpper) {
          return false;
        }
      }
    }
  }

  return true;
}

/**
 * Construye el predicado Prisma `OR` para filtrar exclusivamente defectos externos
 * antes de paginar, respetando `esDeptoExterno` explícito y registros `null` con equivalencias SIGMA.
 */
export function construirWhereExternosConEquivalencia(
  contexto: EquivalenciasExternosContext
): Record<string, unknown> {
  const branches: Array<Record<string, unknown>> = [{ esDeptoExterno: true }];

  for (const deptoId of contexto.departamentosIds) {
    const eqDeptos = Array.from(
      contexto.deptosEquivalentesPorDepto.get(deptoId) ?? new Set([deptoId])
    );
    const eqTerms = Array.from(
      contexto.terminalesEquivalentesPorDepto.get(deptoId) ?? new Set<number>()
    );
    const eqNombres = Array.from(
      contexto.nombresTerminalesEquivalentesPorDepto.get(deptoId) ?? new Set<string>()
    );

    const inspeccionNotEq: Record<string, unknown> = {
      departamentoAuditoriaId: { notIn: eqDeptos },
    };

    const andInspeccion: Array<Record<string, unknown>> = [];
    if (eqTerms.length > 0) {
      andInspeccion.push({
        OR: [{ terminalId: null }, { terminalId: { notIn: eqTerms } }],
      });
    }
    if (eqNombres.length > 0) {
      andInspeccion.push({
        OR: [
          { lugarDeteccionTexto: null },
          { lugarDeteccionTexto: { notIn: eqNombres } },
        ],
      });
    }
    if (andInspeccion.length > 0) {
      inspeccionNotEq.AND = andInspeccion;
    }

    branches.push({
      esDeptoExterno: null,
      defDeptoId: deptoId,
      inspeccion: inspeccionNotEq,
    });
  }

  return { OR: branches };
}
