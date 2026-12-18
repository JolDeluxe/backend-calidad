import { prisma } from "../config/database";
import { NotFoundError } from "./errors";

export type UnidadMedidaLinea = "PARES" | "PIEZAS";

export interface LineaNegocioInfo {
  id: number;
  codigo: string;
  nombre: string;
  unidadMedida: UnidadMedidaLinea;
}

export function normalizarCodigoLinea(codigo: string): string {
  return codigo.trim().toUpperCase();
}

export function esLineaBota(codigo: string | null | undefined): boolean {
  return normalizarCodigoLinea(codigo || "") === "BOTA";
}

export function esLineaAccesorios(codigo: string | null | undefined): boolean {
  const norm = normalizarCodigoLinea(codigo || "");
  return norm === "ACCESORIOS" || norm === "ACCESORIO";
}

/**
 * Obtiene todas las líneas de operación activas ordenadas por ID.
 */
export async function listarLineasNegocioActivas(): Promise<LineaNegocioInfo[]> {
  const rows = await prisma.linea.findMany({
    where: { estado: "ACTIVO", eliminadoEn: null },
    select: {
      id: true,
      codigo: true,
      nombre: true,
      unidadMedida: true,
    },
    orderBy: { id: "asc" },
  });

  return rows.map((r) => ({
    id: r.id,
    codigo: r.codigo,
    nombre: r.nombre,
    unidadMedida: r.unidadMedida,
  }));
}

/**
 * Resuelve una línea activa por su `codigo` (ej. `"BOTA"` o `"ACCESORIOS"`),
 * sin asumir nunca IDs numéricos fijos entre ambientes.
 */
export async function resolverLineaPorCodigo(codigo: string): Promise<LineaNegocioInfo> {
  const objetivo = normalizarCodigoLinea(codigo);
  const lineas = await listarLineasNegocioActivas();
  const encontrada = lineas.find((l) => normalizarCodigoLinea(l.codigo) === objetivo);
  if (!encontrada) {
    throw new NotFoundError(`No se encontró la línea de negocio activa '${codigo}'.`);
  }
  return encontrada;
}

/**
 * Resuelve una línea activa por `lineaId` opcional; si no se especifica,
 * utiliza la línea `"BOTA"` resuelta dinámicamente por código.
 */
export async function resolverLineaActiva(lineaId?: number | null): Promise<LineaNegocioInfo> {
  const lineas = await listarLineasNegocioActivas();
  if (lineaId !== undefined && lineaId !== null) {
    const encontrada = lineas.find((l) => l.id === lineaId);
    if (!encontrada) {
      throw new NotFoundError(`La línea de negocio con ID ${lineaId} no existe o está inactiva.`);
    }
    return encontrada;
  }

  const bota = lineas.find((l) => esLineaBota(l.codigo));
  if (bota) return bota;
  if (lineas[0]) return lineas[0];
  throw new NotFoundError("No existen líneas de negocio activas configuradas.");
}

/**
 * Obtiene los IDs de departamentos activos asociados a una línea de negocio.
 */
export async function obtenerDepartamentosIdsDeLinea(lineaId: number): Promise<number[]> {
  const rels = await prisma.departamentoLinea.findMany({
    where: {
      lineaId,
      activo: true,
      eliminadoEn: null,
      departamento: {
        estado: "ACTIVO",
        eliminadoEn: null,
      },
    },
    select: { departamentoId: true },
    orderBy: [{ orden: "asc" }, { departamentoId: "asc" }],
  });

  return rels.map((r) => r.departamentoId);
}
