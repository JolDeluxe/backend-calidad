import { z } from "zod";

export const kpisSemanaQuerySchema = z.object({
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
