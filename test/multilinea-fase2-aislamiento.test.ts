import { describe, expect, it } from "bun:test";
import {
  listarLineasNegocioActivas,
  resolverLineaPorCodigo,
} from "../src/utils/lineas.utils";
import { kpisService } from "../src/modules/kpis/kpis.service";
import { kpisAnalisisModelosService } from "../src/modules/kpis/kpis-analisis-modelos.service";
import { createInspeccionSchema } from "../src/modules/inspecciones/inspecciones.schema";

describe("Fase 2 — Aislamiento backend BOTA vs ACCESORIOS", () => {
  it("1. Resuelve líneas de negocio dinámicamente por código con unidad de medida correcta", async () => {
    const lineas = await listarLineasNegocioActivas();
    expect(lineas.length).toBeGreaterThanOrEqual(2);

    const bota = await resolverLineaPorCodigo("BOTA");
    const acc = await resolverLineaPorCodigo("ACCESORIOS");

    expect(bota.unidadMedida).toBe("PARES");
    expect(acc.unidadMedida).toBe("PIEZAS");
    expect(bota.id).not.toBe(acc.id);
  });

  it("2. KPIs por defecto (sin lineaId) y KPIs con lineaId=BOTA devuelven exactamente los mismos totales", async () => {
    const bota = await resolverLineaPorCodigo("BOTA");
    const def = await kpisService.obtenerKpisSemana({ anioIso: 2026, semanaIso: 49 });
    const exp = await kpisService.obtenerKpisSemana({
      anioIso: 2026,
      semanaIso: 49,
      lineaId: bota.id,
    });

    expect(def.linea?.codigo).toBe("BOTA");
    expect(def.linea?.unidadMedida).toBe("PARES");
    expect(exp.resumenPlanta.defectosTotales).toBe(def.resumenPlanta.defectosTotales);
    expect(exp.resumenPlanta.produccionTotal).toBe(def.resumenPlanta.produccionTotal);
    expect(exp.fichas.length).toBe(def.fichas.length);
  });

  it("3. KPIs y Análisis Modelos de ACCESORIOS están completamente aislados de BOTA (sin CSC ni SIGMA)", async () => {
    const acc = await resolverLineaPorCodigo("ACCESORIOS");
    const kpisAcc = await kpisService.obtenerKpisSemana({
      anioIso: 2026,
      semanaIso: 49,
      lineaId: acc.id,
    });

    expect(kpisAcc.linea?.codigo).toBe("ACCESORIOS");
    expect(kpisAcc.linea?.unidadMedida).toBe("PIEZAS");
    expect(kpisAcc.tendenciaCsc).toHaveLength(0);
    expect(kpisAcc.fichas.some((f) => f.fichaId === "GRP:SIGMA")).toBe(false);
    expect(kpisAcc.fichas.some((f) => f.esAcabadoPorLinea)).toBe(false);

    const bota = await resolverLineaPorCodigo("BOTA");
    const kpisBota = await kpisService.obtenerKpisSemana({
      anioIso: 2026,
      semanaIso: 49,
      lineaId: bota.id,
    });
    const botaDeptoIds = new Set(
      kpisBota.fichas.map((f) => f.departamentoId).filter((id): id is number => id !== null)
    );
    for (const fAcc of kpisAcc.fichas) {
      if (fAcc.departamentoId !== null) {
        expect(botaDeptoIds.has(fAcc.departamentoId)).toBe(false);
      }
    }

    const analisisAcc = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2026,
      semanaIso: 49,
      lineaId: acc.id,
      ambito: "GENERAL",
    });
    expect(analisisAcc.resumen.totalParesDefectuosos).toBe(kpisAcc.resumenPlanta.defectosTotales);
  });

  it("4. createInspeccionSchema acepta captura general sin lote con departamentoAuditoriaId y modeloTexto", () => {
    const parsed = createInspeccionSchema.parse({
      lote: null,
      modeloTexto: "CINTO-01",
      departamentoAuditoriaId: 99,
      detalles: [{ defectoId: 1, paresDefectuosos: 3 }],
    });
    expect(parsed.lote).toBeNull();
    expect(parsed.modeloTexto).toBe("CINTO-01");
    expect(parsed.departamentoAuditoriaId).toBe(99);
  });
});
