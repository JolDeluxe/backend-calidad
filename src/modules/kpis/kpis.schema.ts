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
