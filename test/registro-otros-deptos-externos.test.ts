import { describe, expect, test } from "bun:test";
import {
  construirContextoEquivalenciasExternos,
  construirWhereExternosConEquivalencia,
  esDetalleExternoConEquivalencia,
} from "../src/modules/inspecciones/utils/nomenclatura-defectos";
import { getInspeccionesQuerySchema, exportarInspeccionesQuerySchema } from "../src/modules/inspecciones/inspecciones.schema";
import { inspeccionesService } from "../src/modules/inspecciones/services/inspecciones.service";
import {
  leerFiltrosDesdeSearchParams,
  serializarFiltrosASearchParams,
  construirQueryInspecciones,
} from "../../frontend/src/features/registro/utils/filtros-registro";

describe("Filtro «Otros deptos.» (soloExternos) y equivalencias SIGMA", () => {
  const CORTE = 1;
  const PRELIMINARES = 2;
  const BORDADO_Y_LASER = 3;
  const MONTADO = 5;
  const TERMINAL_SIGMA = 53;

  const contexto = construirContextoEquivalenciasExternos({
    departamentosIds: [CORTE, PRELIMINARES, BORDADO_Y_LASER, MONTADO],
    gruposEquivalentes: [[PRELIMINARES, BORDADO_Y_LASER]],
    terminalesCompartidas: [
      {
        id: TERMINAL_SIGMA,
        nombre: "SIGMA",
        departamentosIds: [PRELIMINARES, BORDADO_Y_LASER],
      },
    ],
  });

  test("Escenarios 1-7: matriz de equivalencias SIGMA (interno vs externo)", () => {
    // 1. BORDADO Y LASER encontrado en BORDADO Y LASER -> interno
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: BORDADO_Y_LASER,
        departamentoAuditoriaId: BORDADO_Y_LASER,
        contexto,
      })
    ).toBe(false);

    // 2. BORDADO Y LASER encontrado en SIGMA (terminal 53 / auditoría PRELIMINARES) -> interno
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: BORDADO_Y_LASER,
        departamentoAuditoriaId: PRELIMINARES,
        terminalId: TERMINAL_SIGMA,
        lugarDeteccionTexto: "SIGMA",
        contexto,
      })
    ).toBe(false);

    // 3. PRELIMINARES encontrado en SIGMA (terminal 53 / auditoría BORDADO Y LASER) -> interno
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: PRELIMINARES,
        departamentoAuditoriaId: BORDADO_Y_LASER,
        terminalId: TERMINAL_SIGMA,
        lugarDeteccionTexto: "SIGMA",
        contexto,
      })
    ).toBe(false);

    // 4. CORTE encontrado en SIGMA -> externo
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: CORTE,
        departamentoAuditoriaId: BORDADO_Y_LASER,
        terminalId: TERMINAL_SIGMA,
        lugarDeteccionTexto: "SIGMA",
        contexto,
      })
    ).toBe(true);

    // 5. MONTADO encontrado en SIGMA -> externo
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: MONTADO,
        departamentoAuditoriaId: PRELIMINARES,
        terminalId: TERMINAL_SIGMA,
        lugarDeteccionTexto: "SIGMA",
        contexto,
      })
    ).toBe(true);

    // 6. CORTE encontrado en CORTE -> interno
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: CORTE,
        departamentoAuditoriaId: CORTE,
        contexto,
      })
    ).toBe(false);

    // 7. BORDADO Y LASER encontrado en CORTE -> externo
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: BORDADO_Y_LASER,
        departamentoAuditoriaId: CORTE,
        contexto,
      })
    ).toBe(true);
  });

  test("Escenarios 8-11: manejo explícito de esDeptoExterno true, false y null (WEB y LEGACY)", () => {
    // 8. WEB con esDeptoExterno = true -> externo
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: true,
        defDeptoId: CORTE,
        departamentoAuditoriaId: MONTADO,
        contexto,
      })
    ).toBe(true);

    // 9. LEGACY con esDeptoExterno = null y deptos diferentes sin equivalencia -> externo
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: CORTE,
        departamentoAuditoriaId: MONTADO,
        contexto,
      })
    ).toBe(true);

    // 10. LEGACY con esDeptoExterno = null y deptos equivalentes por SIGMA -> interno
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: null,
        defDeptoId: BORDADO_Y_LASER,
        departamentoAuditoriaId: PRELIMINARES,
        contexto,
      })
    ).toBe(false);

    // 11. Registro con esDeptoExterno = false explícito (ej. SIGMA WEB) -> respeta interno
    expect(
      esDetalleExternoConEquivalencia({
        esDeptoExterno: false,
        defDeptoId: PRELIMINARES,
        departamentoAuditoriaId: BORDADO_Y_LASER,
        terminalId: TERMINAL_SIGMA,
        contexto,
      })
    ).toBe(false);

    // El predicado Prisma generado excluye explícitamente esDeptoExterno: false y agrupa SIGMA
    const whereExternos = construirWhereExternosConEquivalencia(contexto) as {
      OR: Array<Record<string, unknown>>;
    };
    expect(whereExternos.OR[0]).toEqual({ esDeptoExterno: true });
    const ramaPrelim = whereExternos.OR.find((b) => b.defDeptoId === PRELIMINARES) as any;
    expect(ramaPrelim.esDeptoExterno).toBeNull();
    expect(ramaPrelim.inspeccion.departamentoAuditoriaId.notIn).toEqual(
      expect.arrayContaining([PRELIMINARES, BORDADO_Y_LASER])
    );
  });

  test("Schemas backend aceptan soloExternos en consulta y exportación", () => {
    const q1 = getInspeccionesQuerySchema.safeParse({
      periodo: "semana",
      semana: 50,
      anioIso: 2026,
      soloExternos: "true",
    });
    expect(q1.success).toBe(true);
    if (q1.success) expect(q1.data.soloExternos).toBe(true);

    const q2 = exportarInspeccionesQuerySchema.safeParse({
      periodo: "semana",
      semana: 50,
      anioIso: 2026,
      soloExternos: "false",
    });
    expect(q2.success).toBe(true);
    if (q2.success) expect(q2.data.soloExternos).toBe(false);
  });

  test("Escenarios 12-16: consulta real, filtros combinados, eliminados y paridad listado/exportación", async () => {
    const baseConsulta = {
      periodo: "anio" as const,
      anio: 2026,
      soloExternos: true,
      page: 1,
      limit: 30,
    };

    const [listado, listadoCorte, listadoBusqueda, listadoEliminados, exportacion] = await Promise.all([
      inspeccionesService.getFilasInspeccion(baseConsulta),
      inspeccionesService.getFilasInspeccion({ ...baseConsulta, departamentoId: CORTE }),
      inspeccionesService.getFilasInspeccion({ ...baseConsulta, busqueda: "Piel" }),
      inspeccionesService.getFilasInspeccion({
        periodo: "anio",
        anio: 2026,
        soloEliminados: true,
        soloExternos: true,
        page: 1,
        limit: 10,
      }),
      inspeccionesService.exportarFilasInspeccion({
        periodo: "anio",
        anio: 2026,
        departamentoId: CORTE,
        soloExternos: true,
        limit: 100,
      }),
    ]);

    // Todas las filas retornadas deben ser externas y ninguna equivalente por SIGMA
    for (const row of listado.items) {
      expect(row.esDeptoExterno).toBe(true);
      if (row.defDepto === "PRELIMINARES" || row.defDepto === "BORDADO Y LASER") {
        expect(["PRELIMINARES", "BORDADO Y LASER", "SIGMA"]).not.toContain(
          row.lugarDeteccion.trim().toUpperCase()
        );
      }
    }

    // Combinación con CORTE solo retorna defectos cuyo responsable es CORTE y detectados fuera de CORTE
    for (const row of listadoCorte.items) {
      expect(row.defDepto.trim().toUpperCase()).toBe("CORTE");
      expect(row.departamentoAuditoria.trim().toUpperCase()).not.toBe("CORTE");
    }

    // Combinación con búsqueda y eliminados funciona sin error y respeta esDeptoExterno
    for (const row of listadoBusqueda.items) {
      expect(row.esDeptoExterno).toBe(true);
    }
    for (const row of listadoEliminados.items) {
      expect(row.eliminadoEn).not.toBeNull();
      expect(row.esDeptoExterno).toBe(true);
    }

    // Paridad exacta entre conteo del listado y exportación con los mismos filtros
    expect(exportacion.totalDefectos).toBe(listadoCorte.totalDefectos);
  }, 15000);

  test("Escenario 17: persistencia en URL (externos=true) y omisión cuando está desactivado", () => {
    const paramsUrl = new URLSearchParams(
      "periodo=semana&semanaIso=2026-W50&anioIso=2026&semana=50&externos=true"
    );
    const parsed = leerFiltrosDesdeSearchParams(paramsUrl);
    expect(parsed.soloExternos).toBe(true);
    expect(parsed.periodo).toBe("semana");
    expect(parsed.semana).toBe(50);

    const serialized = serializarFiltrosASearchParams(parsed);
    expect(serialized.get("externos")).toBe("true");
    expect(serialized.get("semana")).toBe("50");

    const apiQuery = construirQueryInspecciones(parsed);
    expect(apiQuery.soloExternos).toBe(true);

    // Desactivado no ensucia la URL
    const sinExternos = serializarFiltrosASearchParams({ ...parsed, soloExternos: false });
    expect(sinExternos.has("externos")).toBe(false);
  });
});
