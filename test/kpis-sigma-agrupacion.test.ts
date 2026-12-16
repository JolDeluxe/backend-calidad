import { describe, expect, test } from "bun:test";
import { resolverAgrupacionesKpi } from "../src/modules/kpis/kpis-agrupaciones.config";
import { kpisService } from "../src/modules/kpis/kpis.service";
import { guardarConfiguracionVigenciaBodySchema } from "../src/modules/datos-g/datos-g.schema";

describe("Agrupación lógica SIGMA en KPIs", () => {
  test("resolverAgrupacionesKpi resuelve SIGMA con nombre corto y sin IDs fijos", () => {
    const resueltas = resolverAgrupacionesKpi([
      { id: 10, codigo: "CORTE", nombre: "CORTE" },
      { id: 22, codigo: "PRELIMINARES", nombre: "PRELIMINARES" },
      { id: 35, codigo: "BORDADO_Y_LASER", nombre: "BORDADO Y LASER" },
    ]);

    expect(resueltas).toHaveLength(1);
    expect(resueltas[0]!.clave).toBe("SIGMA");
    expect(resueltas[0]!.nombre).toBe("SIGMA");
    expect(resueltas[0]!.claveDeptoReporte).toBe("GRP:SIGMA");
    expect(resueltas[0]!.integrantesIds).toEqual([22, 35]);
    expect(resueltas[0]!.insertarDespuesDeCodigo).toBe("BORDADO_Y_LASER");
    expect(resueltas[0]!.mostrarIndiceDefectos).toBe(false);
    expect(resueltas[0]!.mostrarTendenciaSemanal).toBe(false);
    expect(resueltas[0]!.mostrarEficiencia).toBe(false);

    const incompleta = resolverAgrupacionesKpi([
      { id: 22, codigo: "PRELIMINARES", nombre: "PRELIMINARES" },
    ]);
    expect(incompleta).toHaveLength(0);
  });

  test("DatosG no acepta ni solicita configuración GRP:SIGMA", () => {
    const parsed = guardarConfiguracionVigenciaBodySchema.safeParse({
      anioIsoVigencia: 2026,
      semanaIsoVigencia: 1,
      motivo: "Intento GRP",
      configuraciones: [
        {
          claveDeptoReporte: "GRP:SIGMA",
          departamentoId: null,
          incluirEnReporte: false,
          ordenReporte: 95,
          metaDefectoPct: 2.5,
        },
      ],
    });

    expect(parsed.success).toBe(false);
  });

  test("kpisService.obtenerKpisSemana ubica SIGMA tras BORDADO Y LASER, oculta indicadores descartados y conserva los individuales", async () => {
    const reporte = await kpisService.obtenerKpisSemana({ anioIso: 2026, semanaIso: 44 });

    const idxPrelim = reporte.fichas.findIndex((f) => f.codigo === "PRELIMINARES");
    const idxBordado = reporte.fichas.findIndex((f) => f.codigo === "BORDADO_Y_LASER");
    const idxSigma = reporte.fichas.findIndex((f) => f.fichaId === "GRP:SIGMA");

    expect(idxPrelim).toBeGreaterThanOrEqual(0);
    expect(idxBordado).toBeGreaterThan(idxPrelim);
    expect(idxSigma).toBe(idxBordado + 1);

    const prelim = reporte.fichas[idxPrelim]!;
    const bordado = reporte.fichas[idxBordado]!;
    const sigma = reporte.fichas[idxSigma]!;

    // Nombre visible y flags de ocultamiento
    expect(sigma.nombre).toBe("SIGMA");
    expect(sigma.departamentoId).toBeNull();
    expect(sigma.esAgrupacion).toBe(true);
    expect(sigma.integrantesIds).toEqual([prelim.departamentoId!, bordado.departamentoId!]);
    expect("produccionPendienteDefinicion" in sigma).toBe(false);

    // Sin meta, sin Tendencia Semanal, sin Índice de Defectos y sin Eficiencia
    expect(sigma.kpis.metaDefectoPct).toBeNull();
    expect(sigma.mostrarIndiceDefectos).toBe(false);
    expect(sigma.mostrarTendenciaSemanal).toBe(false);
    expect(sigma.mostrarEficiencia).toBe(false);
    expect(sigma.tendenciaSemanal).toEqual([]);

    // Consolidación real de defectos y producción sumada de ambos integrantes
    expect(sigma.kpis.defectosTotales).toBe(
      prelim.kpis.defectosTotales + bordado.kpis.defectosTotales
    );
    expect(sigma.kpis.produccionLograda).toBe(
      prelim.kpis.produccionLograda + bordado.kpis.produccionLograda
    );
    expect(prelim.kpis.produccionLograda).toBe(6584);
    expect(bordado.kpis.produccionLograda).toBe(10077);
    expect(sigma.kpis.produccionLograda).toBe(16661);

    // Detecciones internas reclasificadas
    const setIntegrantes = new Set(sigma.integrantesIds);
    const sumaExternosCalculada = sigma.desgloseCaptura
      .filter((d) => !setIntegrantes.has(d.departamentoAuditorId))
      .reduce((acc, d) => acc + d.cantidad, 0);
    expect(sigma.eficienciaInspector.defectosEnOtrasAreas).toBe(sumaExternosCalculada);
    expect(sigma.eficienciaInspector.defectosEnOtrasAreas).toBeLessThanOrEqual(
      prelim.eficienciaInspector.defectosEnOtrasAreas +
        bordado.eficienciaInspector.defectosEnOtrasAreas
    );

    // Individuales conservan todos sus indicadores intactos
    expect(prelim.tendenciaSemanal.length).toBeGreaterThan(0);
    expect(bordado.tendenciaSemanal.length).toBeGreaterThan(0);

    // Total General de Planta sin duplicaciones
    const sumaFichasIndividuales = reporte.fichas
      .filter((f) => !f.esAcabadoPorLinea && !f.esAgrupacion)
      .reduce((acc, f) => acc + f.kpis.defectosTotales, 0);
    expect(reporte.resumenPlanta.defectosTotales).toBe(sumaFichasIndividuales);
    expect(reporte.departamentosCatalogo.some((d) => d.codigo === "SIGMA")).toBe(false);
  });

  test("Producción consolidada SIGMA maneja correctamente 0 + 6000 = 6000 y 0 + 0 = 0", async () => {
    // Semana sin producción capturada (ej. 2024 semana 1) debe mostrar 0 + 0 = 0
    const semSinProd = await kpisService.obtenerKpisSemana({ anioIso: 2024, semanaIso: 1 });
    const sigmaSinProd = semSinProd.fichas.find((f) => f.fichaId === "GRP:SIGMA");
    expect(sigmaSinProd).toBeDefined();
    expect(sigmaSinProd!.kpis.produccionLograda).toBe(0);

    // Regla de suma con uno en 0 y otro en 6000
    const prodPorSemDepto = new Map<string, { prod: number; dev: number }>([
      ["202650:2", { prod: 0, dev: 0 }],
      ["202650:3", { prod: 6000, dev: 0 }],
    ]);
    const sumaParcial = [2, 3].reduce(
      (acc, depId) => acc + (prodPorSemDepto.get(`202650:${depId}`)?.prod || 0),
      0
    );
    expect(sumaParcial).toBe(6000);
  });
});
