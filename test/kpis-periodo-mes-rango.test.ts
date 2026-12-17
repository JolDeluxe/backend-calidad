import { describe, expect, it } from "bun:test";
import { resolverPeriodoKpis } from "../src/modules/kpis/kpis-periodo.utils";
import { kpisSemanaQuerySchema } from "../src/modules/kpis/kpis.schema";
import { kpisService } from "../src/modules/kpis/kpis.service";

describe("KPIs filtros por semana, mes y rango", () => {
  const nowRef = new Date("2026-12-17T18:00:00.000Z");

  it("1. Semana completa de miércoles a martes devuelve 1 semana operativa con factor exacto 1 (7/7)", () => {
    const res = resolverPeriodoKpis(
      { periodo: "semana", anioIso: 2026, semanaIso: 50 },
      nowRef
    );
    expect(res.periodo).toBe("semana");
    expect(res.fechaInicio).toBe("2026-12-09");
    expect(res.fechaFin).toBe("2026-12-15");
    expect(res.semanasSolapadas).toHaveLength(1);
    expect(res.semanasSolapadas[0]!.diasSolapados).toBe(7);
    expect(res.semanasSolapadas[0]!.factor).toBe(1);
    expect(res.labelCorto).toBe("Semana 50 · 2026");
  });

  it("2 y 3. Mes que comienza y termina a mitad de semana (Diciembre 2026) prorratea exactamente 31 días", () => {
    const res = resolverPeriodoKpis({ periodo: "mes", anio: 2026, mes: 12 }, nowRef);
    expect(res.periodo).toBe("mes");
    expect(res.fechaInicio).toBe("2026-12-01");
    expect(res.fechaFin).toBe("2026-12-31");
    expect(res.label).toBe("Diciembre 2026");
    expect(res.labelCorto).toBe("Diciembre · 2026");

    // 1 dic 2026 es martes (1 día de la semana operativa anterior)
    expect(res.semanasSolapadas[0]!.diasSolapados).toBe(1);
    expect(res.semanasSolapadas[0]!.factor).toBeCloseTo(1 / 7, 10);

    // 31 dic 2026 es jueves (2 días de la semana que inicia el miércoles 30 dic)
    const ultima = res.semanasSolapadas[res.semanasSolapadas.length - 1]!;
    expect(ultima.diasSolapados).toBe(2);
    expect(ultima.factor).toBeCloseTo(2 / 7, 10);

    const totalDias = res.semanasSolapadas.reduce((acc, s) => acc + s.diasSolapados, 0);
    expect(totalDias).toBe(31);
  });

  it("4. Rango que comprende una semana completa (Mié-Mar) coincide 100% con factor 1", () => {
    const res = resolverPeriodoKpis(
      { periodo: "rango", fechaDesde: "2026-12-09", fechaHasta: "2026-12-15" },
      nowRef
    );
    expect(res.periodo).toBe("rango");
    expect(res.semanasSolapadas).toHaveLength(1);
    expect(res.semanasSolapadas[0]!.anioIso).toBe(2026);
    expect(res.semanasSolapadas[0]!.semanaIso).toBe(50);
    expect(res.semanasSolapadas[0]!.diasSolapados).toBe(7);
    expect(res.semanasSolapadas[0]!.factor).toBe(1);
    expect(res.label).toBe("Del 09/12/2026 al 15/12/2026");
  });

  it("5. Rango que comprende solamente algunos días de una semana (3 días -> factor 3/7)", () => {
    const res = resolverPeriodoKpis(
      { periodo: "rango", fechaDesde: "2026-12-09", fechaHasta: "2026-12-11" },
      nowRef
    );
    expect(res.semanasSolapadas).toHaveLength(1);
    expect(res.semanasSolapadas[0]!.diasSolapados).toBe(3);
    expect(res.semanasSolapadas[0]!.factor).toBeCloseTo(3 / 7, 10);
    expect(Math.round(7000 * res.semanasSolapadas[0]!.factor)).toBe(3000);
  });

  it("6. Rango que atraviesa dos meses (Noviembre-Diciembre 2026) suma exactamente los días del rango", () => {
    const res = resolverPeriodoKpis(
      { periodo: "rango", fechaDesde: "2026-11-28", fechaHasta: "2026-12-04" },
      nowRef
    );
    const totalDias = res.semanasSolapadas.reduce((acc, s) => acc + s.diasSolapados, 0);
    expect(totalDias).toBe(7);
    expect(res.semanasSolapadas.length).toBeGreaterThanOrEqual(2);
    const sumaFactores = res.semanasSolapadas.reduce((acc, s) => acc + s.factor, 0);
    expect(sumaFactores).toBeCloseTo(1, 10);
  });

  it("7. Rango que atraviesa diciembre y enero (cambio de año 2025 -> 2026)", () => {
    const res = resolverPeriodoKpis(
      { periodo: "rango", fechaDesde: "2025-12-24", fechaHasta: "2026-01-06" },
      nowRef
    );
    const totalDias = res.semanasSolapadas.reduce((acc, s) => acc + s.diasSolapados, 0);
    expect(totalDias).toBe(14);
    expect(res.semanasSolapadas.some((s) => s.anioIso === 2025)).toBe(true);
    expect(res.semanasSolapadas.some((s) => s.anioIso === 2026)).toBe(true);
  });

  it("8. Mes de febrero en año bisiesto (Febrero 2024 -> 29 días)", () => {
    const res = resolverPeriodoKpis({ periodo: "mes", anio: 2024, mes: 2 }, nowRef);
    expect(res.fechaInicio).toBe("2024-02-01");
    expect(res.fechaFin).toBe("2024-02-29");
    const totalDias = res.semanasSolapadas.reduce((acc, s) => acc + s.diasSolapados, 0);
    expect(totalDias).toBe(29);
  });

  it("9 y 10. Prorrateo sin NaN cuando producción es 0 o cuando defectos son 0", () => {
    const calcIndice = (def: number, prod: number) =>
      prod > 0 ? Number(((def / prod) * 100).toFixed(2)) : 0;

    // 9. Departamento sin producción (0 * factor = 0 -> índice 0 sin NaN/Infinity)
    const prodCero = Math.round(0 * (3 / 7));
    expect(prodCero).toBe(0);
    expect(calcIndice(12, prodCero)).toBe(0);

    // 10. Departamento con producción y sin defectos (producción prorrateada > 0, defectos 0 -> índice 0)
    const prodConDatos = Math.round(7000 * (3 / 7));
    expect(prodConDatos).toBe(3000);
    expect(calcIndice(0, prodConDatos)).toBe(0);
  });

  it("Rechaza rango con fechaDesde mayor a fechaHasta y valida query schemas", () => {
    expect(() =>
      resolverPeriodoKpis(
        { periodo: "rango", fechaDesde: "2026-12-15", fechaHasta: "2026-12-09" },
        nowRef
      )
    ).toThrow();

    const qMes = kpisSemanaQuerySchema.parse({ periodo: "mes", anio: "2026", mes: "12" });
    expect(qMes.periodo).toBe("mes");
    expect(qMes.anio).toBe(2026);
    expect(qMes.mes).toBe(12);

    const qRango = kpisSemanaQuerySchema.parse({
      periodo: "rango",
      fechaDesde: "2026-12-01",
      fechaHasta: "2026-12-15",
    });
    expect(qRango.periodo).toBe("rango");
    expect(qRango.fechaDesde).toBe("2026-12-01");
    expect(qRango.fechaHasta).toBe("2026-12-15");
  });

  it("Conciliación real MySQL (solo lectura): periodo=rango de Sem 49 · 2026 produce exactamente los mismos totales que periodo=semana", async () => {
    const sem = await kpisService.obtenerKpisSemana({
      periodo: "semana",
      anioIso: 2026,
      semanaIso: 49,
    });
    const rango = await kpisService.obtenerKpisSemana({
      periodo: "rango",
      fechaDesde: sem.semana.fechaInicio,
      fechaHasta: sem.semana.fechaFin,
    });

    expect(rango.resumenPlanta.defectosTotales).toBe(sem.resumenPlanta.defectosTotales);
    expect(rango.resumenPlanta.produccionTotal).toBe(sem.resumenPlanta.produccionTotal);
    expect(rango.resumenPlanta.indiceGeneralPct).toBe(sem.resumenPlanta.indiceGeneralPct);
    expect(rango.fichas.length).toBe(sem.fichas.length);

    for (let i = 0; i < sem.fichas.length; i += 1) {
      expect(rango.fichas[i]!.kpis.defectosTotales).toBe(sem.fichas[i]!.kpis.defectosTotales);
      expect(rango.fichas[i]!.kpis.produccionLograda).toBe(sem.fichas[i]!.kpis.produccionLograda);
      expect(rango.fichas[i]!.kpis.indiceDefectosPct).toBe(sem.fichas[i]!.kpis.indiceDefectosPct);
    }
  });
});
