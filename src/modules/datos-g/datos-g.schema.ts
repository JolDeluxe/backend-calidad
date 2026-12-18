import { z } from "zod";

export const semanaQuerySchema = z.object({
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
  lineaId: z.coerce
    .number({ invalid_type_error: "lineaId debe ser numérico" })
    .int()
    .positive("lineaId debe ser un entero positivo")
    .optional(),
  semanasVentana: z
    .string()
    .trim()
    .regex(/^\d+(,\d+)*$/, "Formato inválido para semanasVentana")
    .optional(),
});

export const itemProduccionSemanalSchema = z
  .object({
    claveDeptoReporte: z
      .string()
      .trim()
      .min(1, "claveDeptoReporte es obligatoria")
      .max(80)
      .regex(/^(ID:\d+|EXT:[A-Z0-9_]+)$/, "Formato inválido para claveDeptoReporte"),
    departamentoId: z.number().int().positive().nullable().optional(),
    departamentoCodigoExterno: z.string().trim().max(60).nullable().optional(),
    departamentoNombreExterno: z.string().trim().max(100).nullable().optional(),
    // null = eliminar captura (volver a SIN_CAPTURA); >= 0 = CAPTURADA_CERO o CAPTURADA_POSITIVA
    produccionPares: z
      .number({ invalid_type_error: "produccionPares debe ser un número entero >= 0 o null" })
      .int("produccionPares debe ser un número entero")
      .min(0, "La producción no puede ser negativa")
      .max(10_000_000, "Valor de producción fuera de rango razonable")
      .nullable(),
    devolucionesPares: z
      .number({ invalid_type_error: "devolucionesPares debe ser un número entero >= 0 o null" })
      .int("devolucionesPares debe ser un número entero")
      .min(0, "Las devoluciones no pueden ser negativas")
      .max(10_000_000, "Valor de devoluciones fuera de rango razonable")
      .nullable()
      .optional(),
    notas: z.string().trim().max(255).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.claveDeptoReporte.startsWith("ID:")) {
      const idFromKey = Number(val.claveDeptoReporte.slice(3));
      if (val.departamentoId !== undefined && val.departamentoId !== null && val.departamentoId !== idFromKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["departamentoId"],
          message: "departamentoId no coincide con claveDeptoReporte",
        });
      }
    } else if (val.claveDeptoReporte.startsWith("EXT:")) {
      if (val.departamentoId !== undefined && val.departamentoId !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["departamentoId"],
          message: "Una clave externa EXT:* debe tener departamentoId nulo",
        });
      }
    }
    if (
      val.produccionPares === null &&
      val.devolucionesPares !== undefined &&
      val.devolucionesPares !== null
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["devolucionesPares"],
        message: "No puede capturar devoluciones sin capturar primero la producción del departamento",
      });
    }
  });

export const guardarProduccionSemanalBodySchema = z.object({
  anioIso: z.number().int().min(2020).max(2100),
  semanaIso: z.number().int().min(1).max(53),
  registros: z
    .array(itemProduccionSemanalSchema)
    .min(1, "Debe enviar al menos un registro de producción")
    .max(50, "Máximo 50 departamentos por solicitud"),
});

export const itemConfiguracionDeptoVigenciaSchema = z
  .object({
    claveDeptoReporte: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^(ID:\d+|EXT:[A-Z0-9_]+)$/, "Formato inválido para claveDeptoReporte"),
    departamentoId: z.number().int().positive().nullable().optional(),
    departamentoCodigoExterno: z.string().trim().max(60).nullable().optional(),
    departamentoNombreExterno: z.string().trim().max(100).nullable().optional(),
    incluirEnReporte: z.boolean(),
    ordenReporte: z.number().int().min(0).max(9999),
    metaDefectoPct: z
      .number({ invalid_type_error: "La meta debe ser numérica" })
      .min(0, "La meta no puede ser negativa")
      .max(100, "La meta no puede exceder 100%")
      .nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.incluirEnReporte && (val.metaDefectoPct === null || val.metaDefectoPct === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["metaDefectoPct"],
        message: "La meta porcentual es obligatoria para todo departamento incluido en el reporte",
      });
    }
  });

export const guardarConfiguracionVigenciaBodySchema = z.object({
  lineaId: z.coerce.number().int().positive().optional(),
  anioIsoVigencia: z.number().int().min(2020).max(2100),
  semanaIsoVigencia: z.literal(1, {
    errorMap: () => ({
      message: "Las metas de Datos G son obligatoriamente anuales y deben iniciar en la semana ISO 1.",
    }),
  }),
  permitirCorreccionHistorica: z.boolean().optional(),
  motivoCorreccionHistorica: z.string().trim().max(255).optional(),
  metaGeneralPct: z
    .number({ invalid_type_error: "La meta general debe ser numérica" })
    .min(0, "La meta general no puede ser negativa")
    .max(100, "La meta general no puede exceder 100%")
    .nullable()
    .optional(),
  configuraciones: z
    .array(itemConfiguracionDeptoVigenciaSchema)
    .min(1, "Debe enviar al menos una configuración de departamento")
    .max(50),
});

export type SemanaQueryInput = z.infer<typeof semanaQuerySchema>;
export type GuardarProduccionSemanalBody = z.infer<typeof guardarProduccionSemanalBodySchema>;
export type GuardarConfiguracionVigenciaBody = z.infer<typeof guardarConfiguracionVigenciaBodySchema>;
