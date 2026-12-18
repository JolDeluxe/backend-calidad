import { z } from "zod";

const periodoQueryFields = {
  periodo: z.enum(["semana", "mes", "rango"]).default("semana"),
  anioIso: z.coerce
    .number({ invalid_type_error: "anioIso debe ser numérico" })
    .int()
    .min(2020, "anioIso mínimo permitido: 2020")
    .max(2100, "anioIso máximo permitido: 2100")
    .optional(),
  semanaIso: z.coerce
    .number({ invalid_type_error: "semanaIso debe ser numérico" })
    .int()
    .min(1, "semanaIso debe estar entre 1 y 53")
    .max(53, "semanaIso debe estar entre 1 y 53")
    .optional(),
  anio: z.coerce
    .number({ invalid_type_error: "anio debe ser numérico" })
    .int()
    .min(2020, "anio mínimo permitido: 2020")
    .max(2100, "anio máximo permitido: 2100")
    .optional(),
  mes: z.coerce
    .number({ invalid_type_error: "mes debe ser numérico" })
    .int()
    .min(1, "mes debe estar entre 1 y 12")
    .max(12, "mes debe estar entre 1 y 12")
    .optional(),
  fechaDesde: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "fechaDesde debe tener formato AAAA-MM-DD")
    .optional(),
  fechaHasta: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "fechaHasta debe tener formato AAAA-MM-DD")
    .optional(),
};

export const kpisSemanaQuerySchema = z.object({
  ...periodoQueryFields,
  departamentoId: z.coerce
    .number({ invalid_type_error: "departamentoId debe ser numérico" })
    .int()
    .positive()
    .optional(),
  lineaId: z.coerce
    .number({ invalid_type_error: "lineaId debe ser numérico" })
    .int()
    .positive()
    .optional(),
});

export type KpisSemanaQuery = z.infer<typeof kpisSemanaQuerySchema>;

export const calidadCscQuerySchema = z.object({
  anioIso: z.coerce
    .number({ invalid_type_error: "anioIso debe ser numérico" })
    .int()
    .min(2020, "anioIso mínimo permitido: 2020")
    .max(2100, "anioIso máximo permitido: 2100")
    .optional(),
  semanaIso: z.coerce
    .number({ invalid_type_error: "semanaIso debe ser numérico" })
    .int()
    .min(1, "semanaIso debe estar entre 1 y 53")
    .max(53, "semanaIso debe estar entre 1 y 53")
    .optional(),
});

export const guardarCalidadCscBodySchema = z.object({
  anioIso: z.coerce
    .number({ invalid_type_error: "anioIso debe ser numérico" })
    .int()
    .min(2020, "anioIso mínimo permitido: 2020")
    .max(2100, "anioIso máximo permitido: 2100"),
  semanaIso: z.coerce
    .number({ invalid_type_error: "semanaIso debe ser numérico" })
    .int()
    .min(1, "semanaIso debe estar entre 1 y 53")
    .max(53, "semanaIso debe estar entre 1 y 53"),
  totalRechazos: z.coerce
    .number({ invalid_type_error: "totalRechazos debe ser numérico" })
    .int("totalRechazos debe ser entero")
    .min(0, "totalRechazos debe ser mayor o igual a 0"),
  paresSinIncidencia: z.coerce
    .number({ invalid_type_error: "paresSinIncidencia debe ser numérico" })
    .int("paresSinIncidencia debe ser entero")
    .min(0, "paresSinIncidencia debe ser mayor o igual a 0"),
});

export type GuardarCalidadCscBody = z.infer<typeof guardarCalidadCscBodySchema>;

export const sincronizarArchivosEstadoQuerySchema = z.object({
  desde: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "desde debe ser una fecha ISO válida"),
  ejecucionId: z.string().trim().min(1).max(128).optional(),
});

const ambitoAnalisisSchema = z
  .string()
  .trim()
  .regex(
    /^(GENERAL|DEPTO:\d+(?::(?:GENERAL|L\d+))?|GRP:[A-Z0-9_]+)$/i,
    "Formato inválido para ambito (use GENERAL, DEPTO:<id>, DEPTO:<id>:L<n> o GRP:<clave>)"
  )
  .default("GENERAL");

const booleanQueryOptional = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === "") return defaultValue;
    if (typeof val === "boolean") return val;
    if (typeof val === "string") return val.toLowerCase() === "true";
    return defaultValue;
  }, z.boolean());

const booleanQueryTriState = z.preprocess((val) => {
  if (val === undefined || val === null || val === "") return undefined;
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    if (val.toLowerCase() === "true") return true;
    if (val.toLowerCase() === "false") return false;
  }
  return undefined;
}, z.boolean().optional());

export const analisisModelosQuerySchema = z.object({
  ...periodoQueryFields,
  lineaId: z.coerce
    .number({ invalid_type_error: "lineaId debe ser numérico" })
    .int()
    .positive()
    .optional(),
  ambito: ambitoAnalisisSchema,
  incluirConcentradoSinLote: booleanQueryOptional(true),
  modo: z.enum(["completo", "resumen"]).default("completo"),
});

export type AnalisisModelosQuery = z.infer<typeof analisisModelosQuerySchema>;

export const analisisModelosDetalleQuerySchema = z.object({
  ...periodoQueryFields,
  lineaId: z.coerce
    .number({ invalid_type_error: "lineaId debe ser numérico" })
    .int()
    .positive()
    .optional(),
  ambito: ambitoAnalisisSchema,
  defectoId: z.coerce
    .number({ invalid_type_error: "defectoId debe ser numérico" })
    .int()
    .positive()
    .optional(),
  modelo: z.string().trim().min(1).max(60).optional(),
  soloConcentradoSinLote: booleanQueryTriState,
  incluirConcentradoSinLote: booleanQueryOptional(true),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type AnalisisModelosDetalleQuery = z.infer<typeof analisisModelosDetalleQuerySchema>;
