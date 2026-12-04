import { describe, expect, test } from "bun:test";
import {
  calcularMetaPonderadaPorProduccion,
  debeParticiparEnReporteHistorico,
  resolverMetaVigenteEnSemana,
  type VigenciaMetaItem,
} from "../src/modules/datos-g/services/datos-g-config.utils";
import { produccionSemanalService } from "../src/modules/datos-g/services/produccion-semanal.service";
import { guardarConfiguracionVigenciaBodySchema } from "../src/modules/datos-g/datos-g.schema";
import { parseSeedArgs } from "../scripts/seed-produccion-2026";
import { resolverSemanaObjetivoJunta } from "../src/modules/datos-g/services/datos-g-calendario.utils";
import { BadRequestError } from "../src/utils/errors";

describe("Datos G — Vigencias de metas y ponderación por producción", () => {
  test("resuelve la meta vigente exacta para cada semana operativa (cambio a mitad de año) sin alterar históricos", () => {
    // Orden DESC por vigenteDesdeYearWeek (como lo entrega Prisma)
    const vigenciasPorClave = new Map<string, VigenciaMetaItem[]>([
      [
        "ID:1",
        [
          { vigenteDesdeYearWeek: 202626, metaDefectoPct: 1.0 },
          { vigenteDesdeYearWeek: 202601, metaDefectoPct: 1.5 },
        ],
      ],
    ]);

    // Semanas anteriores al cambio conservan 1.50%
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202601)).toBe(1.5);
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202612)).toBe(1.5);
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202625)).toBe(1.5);

    // A partir de la semana 26 aplica 1.00%
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202626)).toBe(1.0);
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202648)).toBe(1.0);
  });

  test("nunca usa una vigencia futura como fallback para semanas anteriores", () => {
    const vigenciasPorClave = new Map<string, VigenciaMetaItem[]>([
      ["ID:1", [{ vigenteDesdeYearWeek: 202610, metaDefectoPct: 1.2 }]],
    ]);

    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202601)).toBeNull();
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202609)).toBeNull();
    expect(resolverMetaVigenteEnSemana(vigenciasPorClave, "ID:1", 202610)).toBe(1.2);
  });

  test("calcula meta anual ponderada por producción cuando cambia la meta a mitad de año", () => {
    // S1-S25: 10,000 pares con meta 1.50%
    // S26-S40: 30,000 pares con meta 1.00%
    // Ponderada = (10000*1.5 + 30000*1.0) / 40000 = 45000 / 40000 = 1.125 -> 1.13%
    const resultado = calcularMetaPonderadaPorProduccion([
      { produccionPares: 10000, metaDefectoPct: 1.5 },
      { produccionPares: 30000, metaDefectoPct: 1.0 },
    ]);

    expect(resultado.completa).toBe(true);
    expect(resultado.metaPonderadaPct).toBe(1.13);
    expect(resultado.produccionEvaluada).toBe(40000);
    expect(resultado.entradasSinMeta).toBe(0);
  });

  test("TOTAL GENERAL pondera por producción entre múltiples departamentos (no promedio simple)", () => {
    // Depto A: 900 pares, meta 1.00%
    // Depto B: 100 pares, meta 5.00%
    // Promedio simple sería 3.00%, pero ponderado = (900*1 + 100*5) / 1000 = 1.40%
    const resultado = calcularMetaPonderadaPorProduccion([
      { produccionPares: 900, metaDefectoPct: 1.0 },
      { produccionPares: 100, metaDefectoPct: 5.0 },
    ]);

    expect(resultado.completa).toBe(true);
    expect(resultado.metaPonderadaPct).toBe(1.4);
    expect(resultado.metaPonderadaPct).not.toBe(3.0);
  });

  test("marca evaluación como incompleta y meta null si existe producción válida sin meta histórica", () => {
    const resultado = calcularMetaPonderadaPorProduccion([
      { produccionPares: 5000, metaDefectoPct: 1.5 },
      { produccionPares: 2000, metaDefectoPct: null },
    ]);

    expect(resultado.completa).toBe(false);
    expect(resultado.metaPonderadaPct).toBeNull();
    expect(resultado.entradasSinMeta).toBe(1);
    expect(resultado.produccionEvaluada).toBe(7000);
  });

  test("excluye semanas sin producción (0 o negativa) de la ponderación", () => {
    const resultado = calcularMetaPonderadaPorProduccion([
      { produccionPares: 0, metaDefectoPct: null },
      { produccionPares: 0, metaDefectoPct: 9.99 },
      { produccionPares: 4000, metaDefectoPct: 1.25 },
    ]);

    expect(resultado.completa).toBe(true);
    expect(resultado.metaPonderadaPct).toBe(1.25);
    expect(resultado.produccionEvaluada).toBe(4000);
    expect(resultado.entradasSinMeta).toBe(0);
  });

  test("cuando todas las semanas tienen producción 0, retorna meta null y completa false", () => {
    const resultado = calcularMetaPonderadaPorProduccion([
      { produccionPares: 0, metaDefectoPct: 1.5 },
    ]);

    expect(resultado.completa).toBe(false);
    expect(resultado.metaPonderadaPct).toBeNull();
    expect(resultado.produccionEvaluada).toBe(0);
  });

  test("rechaza corrección histórica sin confirmación explícita", async () => {
    const { enCursoPlanta } = resolverSemanaObjetivoJunta();
    const anioHistorico = enCursoPlanta.anioIso - 1;

    await expect(
      produccionSemanalService.guardarConfiguracionVigencia(
        {
          anioIsoVigencia: anioHistorico,
          semanaIsoVigencia: 1,
          configuraciones: [
            {
              claveDeptoReporte: "ID:1",
              incluirEnReporte: true,
              ordenReporte: 1,
              metaDefectoPct: 1.5,
            },
          ],
        },
        1
      )
    ).rejects.toThrow(BadRequestError);
  });

  test("regla anual: Zod y servicio aceptan semana 1 y rechazan semanas 2 y 52", async () => {
    const baseCfg = [
      {
        claveDeptoReporte: "ID:1",
        incluirEnReporte: true,
        ordenReporte: 10,
        metaDefectoPct: 2.5,
      },
    ];

    expect(
      guardarConfiguracionVigenciaBodySchema.safeParse({
        anioIsoVigencia: 2026,
        semanaIsoVigencia: 1,
        configuraciones: baseCfg,
      }).success
    ).toBe(true);

    expect(
      guardarConfiguracionVigenciaBodySchema.safeParse({
        anioIsoVigencia: 2026,
        semanaIsoVigencia: 2,
        configuraciones: baseCfg,
      }).success
    ).toBe(false);

    expect(
      guardarConfiguracionVigenciaBodySchema.safeParse({
        anioIsoVigencia: 2026,
        semanaIsoVigencia: 52,
        configuraciones: baseCfg,
      }).success
    ).toBe(false);

    await expect(
      produccionSemanalService.guardarConfiguracionVigencia(
        {
          anioIsoVigencia: 2026,
          semanaIsoVigencia: 2 as unknown as 1,
          configuraciones: baseCfg,
        },
        1
      )
    ).rejects.toThrow(BadRequestError);

    await expect(
      produccionSemanalService.guardarConfiguracionVigencia(
        {
          anioIsoVigencia: 2026,
          semanaIsoVigencia: 52 as unknown as 1,
          configuraciones: baseCfg,
        },
        1
      )
    ).rejects.toThrow(BadRequestError);
  });

  test("participación histórica: conserva departamentos desactivados u ocultos si tienen registros reales", () => {
    // 1. Activo e incluido sin registros -> participa para seguimiento
    expect(
      debeParticiparEnReporteHistorico({ estadoCatalogo: "ACTIVO", incluirEnReporte: true }, false)
    ).toBe(true);

    // 2. Desactivado posteriormente CON registros históricos -> debe participar
    expect(
      debeParticiparEnReporteHistorico({ estadoCatalogo: "INACTIVO", incluirEnReporte: true }, true)
    ).toBe(true);

    // 3. Oculto posteriormente (incluirEnReporte = false) CON registros históricos -> debe participar
    expect(
      debeParticiparEnReporteHistorico({ estadoCatalogo: "ACTIVO", incluirEnReporte: false }, true)
    ).toBe(true);

    // 4. Desactivado SIN registros históricos -> no aparece artificialmente
    expect(
      debeParticiparEnReporteHistorico({ estadoCatalogo: "INACTIVO", incluirEnReporte: true }, false)
    ).toBe(false);

    // 5. Oculto SIN registros históricos -> no aparece artificialmente
    expect(
      debeParticiparEnReporteHistorico({ estadoCatalogo: "ACTIVO", incluirEnReporte: false }, false)
    ).toBe(false);
  });

  test("seed-produccion-2026: parseSeedArgs exige --apply, simula por defecto y rechaza flags inválidos", () => {
    expect(parseSeedArgs([])).toEqual({
      apply: false,
      dryRun: true,
      confirmProduction: false,
    });

    expect(parseSeedArgs(["--dry-run"])).toEqual({
      apply: false,
      dryRun: true,
      confirmProduction: false,
    });

    expect(parseSeedArgs(["--apply"])).toEqual({
      apply: true,
      dryRun: false,
      confirmProduction: false,
    });

    expect(parseSeedArgs(["--apply", "--confirm-production"])).toEqual({
      apply: true,
      dryRun: false,
      confirmProduction: true,
    });

    expect(() => parseSeedArgs(["--force"])).toThrow();
    expect(() => parseSeedArgs(["--dry-run", "--apply"])).toThrow();
  });
});
