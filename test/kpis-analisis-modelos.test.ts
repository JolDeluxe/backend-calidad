import { describe, expect, test } from "bun:test";
import {
  ETIQUETA_CONCENTRADO_SIN_LOTE,
  MODELO_CONCENTRADO_ADORNO,
  MODELO_SIN_DATO,
  construirAnalisisDesdeFilasAgregadas,
  construirModeloKey,
  esDescripcionConfiable,
  kpisAnalisisModelosService,
  normalizarLineaAnalisis,
  normalizarModeloAnalisis,
  type FilaAgregadaAnalisisModelos,
} from "../src/modules/kpis/kpis-analisis-modelos.service";
import { kpisService } from "../src/modules/kpis/kpis.service";
import {
  analisisModelosDetalleQuerySchema,
  analisisModelosQuerySchema,
} from "../src/modules/kpis/kpis.schema";

describe("Etapa 1 — Análisis Cruzado de Defectos y Modelos (Unitarias)", () => {
  test("Normalización de modelo: produccion_lotes, respaldo modelo_texto y vacíos/NULL", () => {
    expect(normalizarModeloAnalisis(" 4q22rs ", "otro")).toBe("4Q22RS");
    expect(normalizarModeloAnalisis("", "  1j3mrs  ")).toBe("1J3MRS");
    expect(normalizarModeloAnalisis(null, "3c02ph")).toBe("3C02PH");
    expect(normalizarModeloAnalisis(null, null)).toBe(MODELO_SIN_DATO);
    expect(normalizarModeloAnalisis("   ", "")).toBe(MODELO_SIN_DATO);
  });

  test("Filtrado de descripciones confiables (rechaza NA, SIN DESCRIPCION y vacíos)", () => {
    expect(esDescripcionConfiable("BOTA DE RES CRUST MIEL")).toBe("BOTA DE RES CRUST MIEL");
    expect(esDescripcionConfiable("  NA ")).toBeNull();
    expect(esDescripcionConfiable("N/A")).toBeNull();
    expect(esDescripcionConfiable("SIN DESCRIPCION")).toBeNull();
    expect(esDescripcionConfiable("SIN DESCRIPCIÓN")).toBeNull();
    expect(esDescripcionConfiable("-")).toBeNull();
    expect(esDescripcionConfiable(null)).toBeNull();
  });

  test("Normalización de líneas coincide con KPIs (L1, L2, L3)", () => {
    expect(normalizarLineaAnalisis("1")).toBe("L1");
    expect(normalizarLineaAnalisis("l1")).toBe("L1");
    expect(normalizarLineaAnalisis("2")).toBe("L2");
    expect(normalizarLineaAnalisis("L2")).toBe("L2");
    expect(normalizarLineaAnalisis("N/A")).toBeNull();
  });

  test("Separación 4Q18RS concentrado sin lote vs físico, empates deterministas y distinción pares vs incidencias", () => {
    const filas: FilaAgregadaAnalisisModelos[] = [
      {
        defDeptoId: 1,
        defectoId: 101,
        defectoClave: 1113,
        defectoNombre: "Piel con falla",
        clasificacion: "MAYOR",
        modeloNorm: "4Q22RS",
        lineaTexto: null,
        esConcentradoSinLote: false,
        totalIncidencias: 2,
        totalPares: 10,
        variantesDescripcion: 1,
        descripcionMuestra: "BOTA DE RES CRUST MIEL",
      },
      {
        defDeptoId: 1,
        defectoId: 102,
        defectoClave: 1104,
        defectoNombre: "Diferencia de tono",
        clasificacion: "MENOR",
        modeloNorm: "5E04RS",
        lineaTexto: null,
        esConcentradoSinLote: false,
        totalIncidencias: 5,
        totalPares: 10, // empate en pares con 101, gana 102 por más incidencias (5 > 2)
        variantesDescripcion: 2,
        descripcionMuestra: "BOTA DE RES CASTAÑO",
      },
      {
        defDeptoId: 11,
        defectoId: 101,
        defectoClave: 1113,
        defectoNombre: "Piel con falla",
        clasificacion: "MAYOR",
        modeloNorm: MODELO_CONCENTRADO_ADORNO,
        lineaTexto: null,
        esConcentradoSinLote: true,
        totalIncidencias: 1,
        totalPares: 80,
        variantesDescripcion: 0,
        descripcionMuestra: "NA",
      },
      {
        defDeptoId: 1,
        defectoId: 101,
        defectoClave: 1113,
        defectoNombre: "Piel con falla",
        clasificacion: "MAYOR",
        modeloNorm: MODELO_CONCENTRADO_ADORNO,
        lineaTexto: null,
        esConcentradoSinLote: false, // 4Q18RS físico real con lote
        totalIncidencias: 1,
        totalPares: 4,
        variantesDescripcion: 1,
        descripcionMuestra: "BOTA DE RES CRUST CASTAÑO",
      },
      {
        defDeptoId: 1,
        defectoId: 103,
        defectoClave: 1199,
        defectoNombre: "Defecto sin modelo",
        clasificacion: "MENOR",
        modeloNorm: MODELO_SIN_DATO,
        lineaTexto: null,
        esConcentradoSinLote: false,
        totalIncidencias: 1,
        totalPares: 2,
        variantesDescripcion: 0,
        descripcionMuestra: null,
      },
    ];

    // Caso A: Incluido por defecto (total oficial = 10 + 10 + 80 + 4 + 2 = 106)
    const conConcentrado = construirAnalisisDesdeFilasAgregadas({
      filas,
      incluirConcentradoSinLote: true,
      modo: "completo",
    });

    expect(conConcentrado.resumen.totalParesOficialKpis).toBe(106);
    expect(conConcentrado.resumen.totalParesDefectuosos).toBe(106);
    expect(conConcentrado.resumen.totalIncidencias).toBe(10);
    expect(conConcentrado.resumen.contieneConcentradoSinLote).toBe(true);
    expect(conConcentrado.resumen.paresConcentradoSinLote).toBe(80);

    // El modelo concentrado y el físico coexisten sin mezclarse
    const modConc = conConcentrado.modelos.find(
      (m) => m.modeloKey === construirModeloKey(MODELO_CONCENTRADO_ADORNO, true)
    );
    const modReal = conConcentrado.modelos.find(
      (m) => m.modeloKey === construirModeloKey(MODELO_CONCENTRADO_ADORNO, false)
    );
    expect(modConc?.etiquetaEspecial).toBe(ETIQUETA_CONCENTRADO_SIN_LOTE);
    expect(modConc?.descripcion).toBeNull();
    expect(modConc?.paresDefectuosos).toBe(80);
    expect(modReal?.etiquetaEspecial).toBeNull();
    expect(modReal?.descripcion).toBe("BOTA DE RES CRUST CASTAÑO");
    expect(modReal?.paresDefectuosos).toBe(4);

    // Caso B: Excluyendo concentrado sin lote
    const sinConcentrado = construirAnalisisDesdeFilasAgregadas({
      filas,
      incluirConcentradoSinLote: false,
      modo: "completo",
    });

    // Conserva total oficial KPIs = 106 y expone total filtrado = 26 (10 + 10 + 4 + 2)
    expect(sinConcentrado.resumen.totalParesOficialKpis).toBe(106);
    expect(sinConcentrado.resumen.totalParesDefectuosos).toBe(26);
    expect(sinConcentrado.resumen.paresConcentradoSinLote).toBe(80);
    // 4Q18RS físico permanece; el concentrado desaparece
    expect(sinConcentrado.modelos.some((m) => m.esConcentradoSinLote)).toBe(false);
    expect(sinConcentrado.modelos.find((m) => m.modelo === MODELO_CONCENTRADO_ADORNO)?.paresDefectuosos).toBe(4);
    // Defecto 101 tiene 14 pares (10+4), 102 tiene 10 pares (5 inc), 103 tiene 2 pares
    expect(sinConcentrado.defectos[0]!.defectoId).toBe(101);
    expect(sinConcentrado.defectos[1]!.defectoId).toBe(102);
    // En modelos, 5E04RS (10 prs, 5 inc) gana desempate a 4Q22RS (10 prs, 2 inc)
    expect(sinConcentrado.modelos[0]!.modelo).toBe("5E04RS");
    expect(sinConcentrado.modelos[1]!.modelo).toBe("4Q22RS");
    // Modelo SIN MODELO se contabiliza correctamente
    expect(sinConcentrado.modelos.find((m) => m.modelo === MODELO_SIN_DATO)?.paresDefectuosos).toBe(2);
  });

  test("Departamento sin incidencias retorna ceros limpios sin NaN", () => {
    const vacio = construirAnalisisDesdeFilasAgregadas({
      filas: [],
      incluirConcentradoSinLote: true,
      modo: "completo",
    });
    expect(vacio.resumen.totalParesOficialKpis).toBe(0);
    expect(vacio.resumen.totalParesDefectuosos).toBe(0);
    expect(vacio.resumen.concentracionTop5ModelosPct).toBe(0);
    expect(vacio.resumen.concentracionTop5DefectosPct).toBe(0);
    expect(vacio.defectos).toEqual([]);
    expect(vacio.modelos).toEqual([]);
    expect(vacio.cruces).toEqual([]);
  });

  test("Schemas Zod validan ámbitos, flags booleanos y rechazan entradas inválidas", () => {
    expect(
      analisisModelosQuerySchema.safeParse({
        anioIso: "2026",
        semanaIso: "49",
        ambito: "GRP:SIGMA",
        incluirConcentradoSinLote: "false",
        modo: "resumen",
      }).success
    ).toBe(true);

    expect(
      analisisModelosDetalleQuerySchema.safeParse({
        anioIso: "2026",
        semanaIso: "49",
        ambito: "DEPTO:6:L1",
        defectoId: "12",
        modelo: "4Q22RS",
        soloConcentradoSinLote: "false",
        page: "1",
        limit: "50",
      }).success
    ).toBe(true);

    expect(analisisModelosQuerySchema.safeParse({ ambito: "INVALIDO;DROP" }).success).toBe(false);
  });
});

describe("Etapa 1 — Conciliación 1:1 contra KPIs reales en MySQL (solo lectura)", () => {
  test("GENERAL, departamentos individuales, SIGMA y ACABADO L1/L2 concilian al par exacto con obtenerKpisSemana (Sem 49 · 2026)", async () => {
    const kpis = await kpisService.obtenerKpisSemana({ anioIso: 2026, semanaIso: 49 });

    // 1. GENERAL
    const analisisGeneral = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2026,
      semanaIso: 49,
      ambito: "GENERAL",
    });
    expect(analisisGeneral.resumen.totalParesOficialKpis).toBe(kpis.resumenPlanta.defectosTotales);
    expect(analisisGeneral.resumen.totalParesDefectuosos).toBe(kpis.resumenPlanta.defectosTotales);

    const sumaDefectos = analisisGeneral.defectos.reduce((a, d) => a + d.paresDefectuosos, 0);
    const sumaModelos = analisisGeneral.modelos.reduce((a, m) => a + m.paresDefectuosos, 0);
    const sumaCruces = analisisGeneral.cruces.reduce((a, c) => a + c.paresDefectuosos, 0);
    expect(sumaDefectos).toBe(kpis.resumenPlanta.defectosTotales);
    expect(sumaModelos).toBe(kpis.resumenPlanta.defectosTotales);
    expect(sumaCruces).toBe(kpis.resumenPlanta.defectosTotales);

    // 2. Cada ficha (individuales, ACABADO L1/L2 y SIGMA)
    for (const ficha of kpis.fichas) {
      const analisisFicha = await kpisAnalisisModelosService.obtenerAnalisisModelos({
        anioIso: 2026,
        semanaIso: 49,
        ambito: ficha.fichaId,
      });
      expect(analisisFicha.resumen.totalParesOficialKpis).toBe(ficha.kpis.defectosTotales);
      expect(analisisFicha.resumen.totalParesDefectuosos).toBe(ficha.kpis.defectosTotales);
    }

    // 3. Consistencia HOME (modo=resumen) vs KPIs (modo=completo)
    const resumenHome = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2026,
      semanaIso: 49,
      ambito: "GENERAL",
      modo: "resumen",
    });
    expect(resumenHome.resumen).toEqual(analisisGeneral.resumen);
    expect(resumenHome.defectos).toEqual(analisisGeneral.defectos.slice(0, 5));
    expect(resumenHome.modelos).toEqual(analisisGeneral.modelos.slice(0, 5));
    expect(resumenHome.cruces).toEqual(analisisGeneral.cruces.slice(0, 5));
  }, 20000);

  test("Detalle de incidencias reproduce 1:1 los totales de una celda (Defecto × Modelo) y de la consulta inversa por Modelo", async () => {
    const kpis = await kpisService.obtenerKpisSemana({ anioIso: 2026, semanaIso: 49 });
    const fichaCorte = kpis.fichas.find((f) => f.codigo === "CORTE")!;
    const analisisCorte = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2026,
      semanaIso: 49,
      ambito: fichaCorte.fichaId,
    });

    const topCruce = analisisCorte.cruces[0]!;
    const detalleCruce = await kpisAnalisisModelosService.obtenerDetalleIncidencias({
      anioIso: 2026,
      semanaIso: 49,
      ambito: fichaCorte.fichaId,
      defectoId: topCruce.defectoId,
      modelo: topCruce.modelo,
      soloConcentradoSinLote: topCruce.esConcentradoSinLote,
      page: 1,
      limit: 100,
    });

    expect(detalleCruce.totales.totalParesDefectuosos).toBe(topCruce.paresDefectuosos);
    expect(detalleCruce.totales.totalIncidencias).toBe(topCruce.incidencias);
    expect(detalleCruce.items.reduce((a, i) => a + i.paresDefectuosos, 0)).toBe(
      topCruce.paresDefectuosos
    );

    // Consulta inversa: todos los defectos de un modelo concreto
    const topModelo = analisisCorte.modelos[0]!;
    const detalleModelo = await kpisAnalisisModelosService.obtenerDetalleIncidencias({
      anioIso: 2026,
      semanaIso: 49,
      ambito: fichaCorte.fichaId,
      modelo: topModelo.modelo,
      soloConcentradoSinLote: topModelo.esConcentradoSinLote,
      page: 1,
      limit: 200,
    });

    expect(detalleModelo.totales.totalParesDefectuosos).toBe(topModelo.paresDefectuosos);
    expect(detalleModelo.totales.totalIncidencias).toBe(topModelo.incidencias);
  }, 15000);

  test("Semana 15 · 2026 (coexistencia 4Q18RS concentrado sin lote + 4Q18RS físico): filtro conserva total oficial y concilia detalle", async () => {
    const kpis15 = await kpisService.obtenerKpisSemana({ anioIso: 2026, semanaIso: 15 });
    const conConc = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2026,
      semanaIso: 15,
      ambito: "GENERAL",
      incluirConcentradoSinLote: true,
    });
    const sinConc = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2026,
      semanaIso: 15,
      ambito: "GENERAL",
      incluirConcentradoSinLote: false,
    });

    expect(conConc.resumen.totalParesOficialKpis).toBe(kpis15.resumenPlanta.defectosTotales);
    expect(conConc.resumen.contieneConcentradoSinLote).toBe(true);
    expect(conConc.resumen.paresConcentradoSinLote).toBeGreaterThan(0);

    // Al excluir concentrado sin lote, se conserva la referencia oficial exacta y se resta solo el concentrado
    expect(sinConc.resumen.totalParesOficialKpis).toBe(kpis15.resumenPlanta.defectosTotales);
    expect(sinConc.resumen.totalParesDefectuosos).toBe(
      conConc.resumen.totalParesOficialKpis - conConc.resumen.paresConcentradoSinLote
    );
    expect(sinConc.modelos.some((m) => m.esConcentradoSinLote)).toBe(false);

    // El modelo físico 4Q18RS sigue presente cuando se excluye el concentrado sin lote
    const fisico4Q = sinConc.modelos.find((m) => m.modelo === MODELO_CONCENTRADO_ADORNO);
    expect(fisico4Q).toBeDefined();
    expect(fisico4Q!.paresDefectuosos).toBeGreaterThan(0);

    // Detalle concilia 1:1 para 4Q18RS físico (soloConcentradoSinLote=false)
    const detFisico = await kpisAnalisisModelosService.obtenerDetalleIncidencias({
      anioIso: 2026,
      semanaIso: 15,
      ambito: "GENERAL",
      modelo: MODELO_CONCENTRADO_ADORNO,
      soloConcentradoSinLote: false,
      page: 1,
      limit: 100,
    });
    expect(detFisico.totales.totalParesDefectuosos).toBe(fisico4Q!.paresDefectuosos);
  }, 15000);

  test("Cruce de año / semana sin registros (2024 Sem 1) concilia sin errores", async () => {
    const kpis24 = await kpisService.obtenerKpisSemana({ anioIso: 2024, semanaIso: 1 });
    const analisis24 = await kpisAnalisisModelosService.obtenerAnalisisModelos({
      anioIso: 2024,
      semanaIso: 1,
      ambito: "GENERAL",
    });
    expect(analisis24.resumen.totalParesOficialKpis).toBe(kpis24.resumenPlanta.defectosTotales);
  }, 15000);
});
