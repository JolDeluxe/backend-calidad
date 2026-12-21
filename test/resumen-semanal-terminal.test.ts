import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import crypto from "crypto";
import { prisma } from "../src/config/database";
import {
  resolverSemanaOperativaResumen,
  obtenerResumenSemanalTerminal,
} from "../src/modules/inspecciones/services/resumen-semanal-terminal.service";
import { inspeccionesController } from "../src/modules/inspecciones/inspecciones.controller";
import { ForbiddenError } from "../src/utils/errors";
import { getRangoSemanaIsoUtc } from "../src/utils/timezone";

describe("Resumen Semanal de Terminal — Regla de semana operativa (Miércoles–Martes, America/Mexico_City)", () => {
  test("Miércoles devuelve la semana operativa ANTERIOR completa", () => {
    // Miércoles 16 dic 2026 10:00 MX = 16:00 UTC -> debe mostrar Semana 50 (Mié 9 dic – Mar 15 dic 2026)
    const miercoles = new Date("2026-12-16T16:00:00.000Z");
    const res = resolverSemanaOperativaResumen(miercoles);

    expect(res.esSemanaAnteriorPorMiercoles).toBe(true);
    expect(res.anioIso).toBe(2026);
    expect(res.semanaIso).toBe(50);
    expect(res.fechaInicio).toBe("2026-12-09");
    expect(res.fechaFin).toBe("2026-12-15");
    expect(res.semanaEtiqueta).toBe("Semana 50 · 2026");
    expect(res.rangoEtiqueta).toBe("Miércoles 9 dic. – Martes 15 dic.");
  });

  test("Jueves devuelve la semana operativa ACTUAL en curso", () => {
    // Jueves 17 dic 2026 09:00 MX = 15:00 UTC -> Semana 51 (Mié 16 dic – Mar 22 dic 2026)
    const jueves = new Date("2026-12-17T15:00:00.000Z");
    const res = resolverSemanaOperativaResumen(jueves);

    expect(res.esSemanaAnteriorPorMiercoles).toBe(false);
    expect(res.anioIso).toBe(2026);
    expect(res.semanaIso).toBe(51);
    expect(res.fechaInicio).toBe("2026-12-16");
    expect(res.fechaFin).toBe("2026-12-22");
    expect(res.semanaEtiqueta).toBe("Semana 51 · 2026");
  });

  test("Martes (último día de la semana operativa) devuelve la semana operativa ACTUAL", () => {
    // Martes 22 dic 2026 18:00 MX = 2026-12-23T00:00:00.000Z -> sigue siendo Martes en MX -> Semana 51
    const martesTarde = new Date("2026-12-23T00:00:00.000Z");
    const res = resolverSemanaOperativaResumen(martesTarde);

    expect(res.esSemanaAnteriorPorMiercoles).toBe(false);
    expect(res.anioIso).toBe(2026);
    expect(res.semanaIso).toBe(51);
    expect(res.fechaInicio).toBe("2026-12-16");
    expect(res.fechaFin).toBe("2026-12-22");
  });

  test("Frontera de zona horaria America/Mexico_City entre Martes 23:30 y Miércoles 00:15", () => {
    // Martes 15 dic 2026 23:30 MX = Miércoles 16 dic 05:30 UTC -> todavía es Martes en MX -> Semana 50 actual
    const martes2330Mx = new Date("2026-12-16T05:30:00.000Z");
    const resMartes = resolverSemanaOperativaResumen(martes2330Mx);
    expect(resMartes.esSemanaAnteriorPorMiercoles).toBe(false);
    expect(resMartes.semanaIso).toBe(50);

    // Miércoles 16 dic 2026 00:15 MX = Miércoles 16 dic 06:15 UTC -> ya es Miércoles en MX -> Semana 50 (anterior)
    const miercoles0015Mx = new Date("2026-12-16T06:15:00.000Z");
    const resMiercoles = resolverSemanaOperativaResumen(miercoles0015Mx);
    expect(resMiercoles.esSemanaAnteriorPorMiercoles).toBe(true);
    expect(resMiercoles.semanaIso).toBe(50);
    expect(resMiercoles.fechaInicio).toBe("2026-12-09");
    expect(resMiercoles.fechaFin).toBe("2026-12-15");
  });

  test("Cambio de año (diciembre–enero) mantiene consistencia e incluye años en la etiqueta", () => {
    // Jueves 31 dic 2026 12:00 MX = 18:00 UTC -> semana que cruza 2026 -> 2027 (Mié 30 dic 2026 – Mar 5 ene 2027)
    const finAnio = new Date("2026-12-31T18:00:00.000Z");
    const res = resolverSemanaOperativaResumen(finAnio);

    expect(res.esSemanaAnteriorPorMiercoles).toBe(false);
    expect(res.fechaInicio).toBe("2026-12-30");
    expect(res.fechaFin).toBe("2027-01-05");
    expect(res.rangoEtiqueta).toContain("2026");
    expect(res.rangoEtiqueta).toContain("2027");
  });
});

describe("Resumen Semanal de Terminal — Integración BD, aislamiento y seguridad", () => {
  // Usamos una semana operativa futura aislada (2028-W20) para no interferir con registros reales
  const ANIO_TEST = 2028;
  const SEMANA_TEST = 20;
  const rangoTest = getRangoSemanaIsoUtc(ANIO_TEST, SEMANA_TEST);
  // Jueves dentro de esa semana de prueba (12:00 MX = 18:00 UTC)
  const NOW_JUEVES_TEST = new Date(rangoTest.inicioUtc.getTime() + 36 * 60 * 60 * 1000);
  // Miércoles de la semana SIGUIENTE (debe resolver exactamente la misma semana ANIO_TEST/SEMANA_TEST)
  const NOW_MIERCOLES_SIGUIENTE = new Date(rangoTest.finUtc.getTime() + 12 * 60 * 60 * 1000);

  let usuarioId: number;
  let lineaBotaId: number;
  let lineaAccesoriosId: number;

  let deptoCorteId: number;
  let deptoMontadoId: number;
  let deptoPreliminaresId: number;
  let deptoBordadoId: number;
  let deptoCintosId: number;

  let defectoCorteId: number;
  let defectoMontadoId: number;
  let defectoPrelimId: number;
  let defectoBordadoId: number;
  let defectoCintosId: number;

  let terminalCorteId: number;
  let terminalMontadoId: number;
  let terminalSigmaId: number;
  let terminalAccesoriosId: number;

  const cabecerasCreadasIds: number[] = [];
  const terminalesCreadasIds: number[] = [];

  async function crearInspeccionSintetica(opts: {
    terminalId: number;
    departamentoAuditoriaId: number;
    lineaId: number;
    lineaTexto?: string | null;
    fechaInspeccion: Date;
    procedencia?: "WEB" | "LEGACY";
    eliminadaCabecera?: boolean;
    detalles: Array<{
      defectoId: number;
      defDeptoId: number;
      paresDefectuosos: number;
      eliminado?: boolean;
    }>;
  }) {
    const cab = await prisma.inspeccionCabecera.create({
      data: {
        folio: `TST-RSM-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        fechaInspeccion: opts.fechaInspeccion,
        inspectorId: usuarioId,
        departamentoAuditoriaId: opts.departamentoAuditoriaId,
        terminalId: opts.terminalId,
        lineaId: opts.lineaId,
        lineaTexto: opts.lineaTexto ?? null,
        procedencia: opts.procedencia ?? "WEB",
        eliminadoEn: opts.eliminadaCabecera ? new Date() : null,
        detalles: {
          create: opts.detalles.map((d) => ({
            codigoPublico: crypto.randomUUID(),
            defectoId: d.defectoId,
            defDeptoId: d.defDeptoId,
            paresDefectuosos: d.paresDefectuosos,
            eliminadoEn: d.eliminado ? new Date() : null,
          })),
        },
      },
      select: { id: true },
    });
    cabecerasCreadasIds.push(cab.id);
    return cab.id;
  }

  beforeAll(async () => {
    const user = await prisma.usuario.findFirstOrThrow({
      where: { estado: "ACTIVO" },
      select: { id: true },
    });
    usuarioId = user.id;

    const lineas = await prisma.linea.findMany({
      where: { codigo: { in: ["BOTA", "ACCESORIOS"] } },
      select: { id: true, codigo: true },
    });
    lineaBotaId = lineas.find((l) => l.codigo === "BOTA")!.id;
    lineaAccesoriosId = lineas.find((l) => l.codigo === "ACCESORIOS")!.id;

    const deptos = await prisma.departamento.findMany({
      where: {
        codigo: { in: ["CORTE", "MONTADO", "PRELIMINARES", "BORDADO_Y_LASER", "CINTOS"] },
        estado: "ACTIVO",
      },
      select: { id: true, codigo: true },
    });
    deptoCorteId = deptos.find((d) => d.codigo === "CORTE")!.id;
    deptoMontadoId = deptos.find((d) => d.codigo === "MONTADO")!.id;
    deptoPreliminaresId = deptos.find((d) => d.codigo === "PRELIMINARES")!.id;
    deptoBordadoId = deptos.find((d) => d.codigo === "BORDADO_Y_LASER")!.id;
    deptoCintosId = deptos.find((d) => d.codigo === "CINTOS")!.id;

    const [dCorte, dMontado, dPrelim, dBordado, dCintos] = await Promise.all([
      prisma.defecto.findFirstOrThrow({ where: { departamentoId: deptoCorteId, activo: true }, select: { id: true } }),
      prisma.defecto.findFirstOrThrow({ where: { departamentoId: deptoMontadoId, activo: true }, select: { id: true } }),
      prisma.defecto.findFirstOrThrow({ where: { departamentoId: deptoPreliminaresId, activo: true }, select: { id: true } }),
      prisma.defecto.findFirstOrThrow({ where: { departamentoId: deptoBordadoId, activo: true }, select: { id: true } }),
      prisma.defecto.findFirstOrThrow({ where: { departamentoId: deptoCintosId, activo: true }, select: { id: true } }),
    ]);
    defectoCorteId = dCorte.id;
    defectoMontadoId = dMontado.id;
    defectoPrelimId = dPrelim.id;
    defectoBordadoId = dBordado.id;
    defectoCintosId = dCintos.id;

    // Crear terminales de prueba aisladas
    const suffix = String(Date.now()).slice(-6);
    const tCorte = await prisma.terminal.create({
      data: {
        nombre: `TST_CORTE_${suffix}`,
        credencialHash: crypto.randomBytes(32).toString("hex"),
        departamentoId: deptoCorteId,
        estado: "ACTIVO",
        departamentos: { create: [{ departamentoId: deptoCorteId, esPrincipal: true }] },
      },
    });
    const tMontado = await prisma.terminal.create({
      data: {
        nombre: `TST_MONTADO_${suffix}`,
        credencialHash: crypto.randomBytes(32).toString("hex"),
        departamentoId: deptoMontadoId,
        estado: "ACTIVO",
        departamentos: { create: [{ departamentoId: deptoMontadoId, esPrincipal: true }] },
      },
    });
    const tSigma = await prisma.terminal.create({
      data: {
        nombre: `TST_SIGMA_${suffix}`,
        credencialHash: crypto.randomBytes(32).toString("hex"),
        departamentoId: deptoPreliminaresId,
        estado: "ACTIVO",
        departamentos: {
          create: [
            { departamentoId: deptoPreliminaresId, esPrincipal: true },
            { departamentoId: deptoBordadoId, esPrincipal: false },
          ],
        },
      },
    });
    const tAcc = await prisma.terminal.create({
      data: {
        nombre: `TST_CINTOS_${suffix}`,
        credencialHash: crypto.randomBytes(32).toString("hex"),
        departamentoId: deptoCintosId,
        estado: "ACTIVO",
        departamentos: { create: [{ departamentoId: deptoCintosId, esPrincipal: true }] },
      },
    });

    terminalCorteId = tCorte.id;
    terminalMontadoId = tMontado.id;
    terminalSigmaId = tSigma.id;
    terminalAccesoriosId = tAcc.id;
    terminalesCreadasIds.push(tCorte.id, tMontado.id, tSigma.id, tAcc.id);

    const fechaDentro = new Date(rangoTest.inicioUtc.getTime() + 10 * 60 * 60 * 1000);

    // 1) Terminal CORTE (sin líneas L1/L2): captura 2 registros (1 propio CORTE de 3 prs + 1 de otro depto MONTADO de 2 prs)
    //    + 1 detalle eliminado (no debe contar)
    await crearInspeccionSintetica({
      terminalId: terminalCorteId,
      departamentoAuditoriaId: deptoCorteId,
      lineaId: lineaBotaId,
      lineaTexto: null,
      fechaInspeccion: fechaDentro,
      detalles: [
        { defectoId: defectoCorteId, defDeptoId: deptoCorteId, paresDefectuosos: 3 },
        { defectoId: defectoMontadoId, defDeptoId: deptoMontadoId, paresDefectuosos: 2 },
        { defectoId: defectoCorteId, defDeptoId: deptoCorteId, paresDefectuosos: 99, eliminado: true },
      ],
    });

    // 2) Terminal MONTADO (con L1/L2):
    //    - L1: 2 registros (4 prs de MONTADO + 5 prs de CORTE -> defecto de CORTE encontrado en MONTADO!)
    //    - L2: 1 registro (6 prs de PRELIMINARES -> defecto de SIGMA encontrado en MONTADO!)
    //    - Sin línea: 1 registro (1 par de BORDADO_Y_LASER -> defecto de SIGMA encontrado en MONTADO!)
    await crearInspeccionSintetica({
      terminalId: terminalMontadoId,
      departamentoAuditoriaId: deptoMontadoId,
      lineaId: lineaBotaId,
      lineaTexto: "L1",
      fechaInspeccion: fechaDentro,
      detalles: [
        { defectoId: defectoMontadoId, defDeptoId: deptoMontadoId, paresDefectuosos: 4 },
        { defectoId: defectoCorteId, defDeptoId: deptoCorteId, paresDefectuosos: 5 },
      ],
    });
    await crearInspeccionSintetica({
      terminalId: terminalMontadoId,
      departamentoAuditoriaId: deptoMontadoId,
      lineaId: lineaBotaId,
      lineaTexto: "L2",
      fechaInspeccion: fechaDentro,
      detalles: [
        { defectoId: defectoPrelimId, defDeptoId: deptoPreliminaresId, paresDefectuosos: 6 },
      ],
    });
    await crearInspeccionSintetica({
      terminalId: terminalMontadoId,
      departamentoAuditoriaId: deptoMontadoId,
      lineaId: lineaBotaId,
      lineaTexto: null,
      fechaInspeccion: fechaDentro,
      detalles: [
        { defectoId: defectoBordadoId, defDeptoId: deptoBordadoId, paresDefectuosos: 1 },
      ],
    });

    // 3) Terminal SIGMA (compartida PRELIMINARES + BORDADO_Y_LASER):
    //    - Captura 1 defecto de PRELIMINARES (2 prs) y 1 de BORDADO_Y_LASER (3 prs) y 1 de CORTE (4 prs)
    //    - + 1 registro LEGACY con terminal_id = SIGMA (7 prs): NO debe contar en miTerminal (alineado con /inspecciones),
    //      pero SÍ cuenta en totalGeneralPlanta.
    //    Nota: los 2 propios NO deben aparecer como "encontrados en otras áreas" de SIGMA.
    //    El de CORTE (4 prs) SÍ debe aparecer como externo para CORTE (detectado en PRELIMINARES).
    await crearInspeccionSintetica({
      terminalId: terminalSigmaId,
      departamentoAuditoriaId: deptoPreliminaresId,
      lineaId: lineaBotaId,
      lineaTexto: null,
      fechaInspeccion: fechaDentro,
      detalles: [
        { defectoId: defectoPrelimId, defDeptoId: deptoPreliminaresId, paresDefectuosos: 2 },
        { defectoId: defectoBordadoId, defDeptoId: deptoBordadoId, paresDefectuosos: 3 },
        { defectoId: defectoCorteId, defDeptoId: deptoCorteId, paresDefectuosos: 4 },
      ],
    });
    await crearInspeccionSintetica({
      terminalId: terminalSigmaId,
      departamentoAuditoriaId: deptoPreliminaresId,
      lineaId: lineaBotaId,
      lineaTexto: null,
      fechaInspeccion: fechaDentro,
      procedencia: "LEGACY",
      detalles: [
        { defectoId: defectoPrelimId, defDeptoId: deptoPreliminaresId, paresDefectuosos: 7 },
      ],
    });

    // 4) Terminal ACCESORIOS (CINTOS): 2 registros = 7 piezas (NUNCA deben mezclarse con BOTA)
    await crearInspeccionSintetica({
      terminalId: terminalAccesoriosId,
      departamentoAuditoriaId: deptoCintosId,
      lineaId: lineaAccesoriosId,
      lineaTexto: null,
      fechaInspeccion: fechaDentro,
      detalles: [
        { defectoId: defectoCintosId, defDeptoId: deptoCintosId, paresDefectuosos: 3 },
        { defectoId: defectoCintosId, defDeptoId: deptoCintosId, paresDefectuosos: 4 },
      ],
    });
  });

  afterAll(async () => {
    if (cabecerasCreadasIds.length > 0) {
      await prisma.inspeccionDetalle.deleteMany({
        where: { inspeccionId: { in: cabecerasCreadasIds } },
      });
      await prisma.inspeccionCabecera.deleteMany({
        where: { id: { in: cabecerasCreadasIds } },
      });
    }
    if (terminalesCreadasIds.length > 0) {
      await prisma.terminalDepartamento.deleteMany({
        where: { terminalId: { in: terminalesCreadasIds } },
      });
      await prisma.terminal.deleteMany({
        where: { id: { in: terminalesCreadasIds } },
      });
    }
  });

  test("Terminal sin líneas (CORTE): cuenta TODOS los deptos capturados, excluye eliminados y agrupa detecciones externas", async () => {
    const res = await obtenerResumenSemanalTerminal({
      terminal: {
        id: terminalCorteId,
        nombre: "CORTE",
        departamentoId: deptoCorteId,
        departamentosIds: [deptoCorteId],
        lugarDeteccion: "CORTE",
      },
      now: NOW_JUEVES_TEST,
    });

    expect(res.periodo.semanaIso).toBe(SEMANA_TEST);
    expect(res.lineaNegocio.codigo).toBe("BOTA");
    expect(res.lineaNegocio.unidadMedida).toBe("PARES");
    expect(res.terminal.manejaLineas).toBe(false);
    expect(res.miTerminal.desgloseLineas).toEqual([]);
    expect(res.miTerminal.sinLinea).toBeNull();

    // Mi terminal CORTE: 2 registros activos (3 + 2 = 5 pares); el eliminado de 99 prs se excluye
    expect(res.miTerminal.totalRegistros).toBe(2);
    expect(res.miTerminal.totalCantidad).toBe(5);
    expect(res.miTerminal.porDepartamento).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ departamentoId: deptoCorteId, cantidad: 3, registros: 1 }),
        expect.objectContaining({ departamentoId: deptoMontadoId, cantidad: 2, registros: 1 }),
      ])
    );

    // Total general planta BOTA: 2 (CORTE) + 4 (MONTADO) + 3 (SIGMA WEB) + 1 (SIGMA LEGACY) = 10 registros; 5 + 16 + 9 + 7 = 37 pares
    // Los 2 registros / 7 piezas de ACCESORIOS NO se mezclan
    expect(res.totalGeneralPlanta.totalRegistros).toBe(10);
    expect(res.totalGeneralPlanta.totalCantidad).toBe(37);
    expect(res.totalGeneralPlanta.porDepartamento.reduce((a, b) => a + b.cantidad, 0)).toBe(37);

    // Defectos propios de CORTE encontrados en otras áreas:
    // - MONTADO: 1 registro, 5 pares
    // - PRELIMINARES (SIGMA): 1 registro, 4 pares
    expect(res.defectosPropiosEnOtrasAreas.totalRegistros).toBe(2);
    expect(res.defectosPropiosEnOtrasAreas.totalCantidad).toBe(9);
    expect(res.defectosPropiosEnOtrasAreas.porArea.length).toBe(2);
    expect(res.defectosPropiosEnOtrasAreas.porArea[0]).toMatchObject({
      departamentoId: deptoMontadoId,
      registros: 1,
      cantidad: 5,
    });
    expect(res.defectosPropiosEnOtrasAreas.porArea[1]).toMatchObject({
      departamentoId: deptoPreliminaresId,
      registros: 1,
      cantidad: 4,
    });
  });

  test("Terminal con líneas L1/L2 (MONTADO): desglosa L1, L2 y reporta registros sin línea sin inventar datos", async () => {
    const res = await obtenerResumenSemanalTerminal({
      terminal: {
        id: terminalMontadoId,
        nombre: "MONTADO",
        departamentoId: deptoMontadoId,
        departamentosIds: [deptoMontadoId],
        lugarDeteccion: "MONTADO",
      },
      now: NOW_MIERCOLES_SIGUIENTE, // Miércoles siguiente -> debe mostrar exactamente la semana anterior (SEMANA_TEST)
    });

    expect(res.periodo.esSemanaAnteriorPorMiercoles).toBe(true);
    expect(res.periodo.semanaIso).toBe(SEMANA_TEST);
    expect(res.terminal.manejaLineas).toBe(true);
    expect(res.miTerminal.totalRegistros).toBe(4);
    expect(res.miTerminal.totalCantidad).toBe(16);

    const l1 = res.miTerminal.desgloseLineas.find((l) => l.linea === "L1");
    const l2 = res.miTerminal.desgloseLineas.find((l) => l.linea === "L2");
    expect(l1).toEqual({ linea: "L1", registros: 2, cantidad: 9 });
    expect(l2).toEqual({ linea: "L2", registros: 1, cantidad: 6 });
    expect(res.miTerminal.sinLinea).toEqual({ registros: 1, cantidad: 1 });

    // Defectos propios de MONTADO encontrados en otras áreas: 1 registro / 2 pares en CORTE
    expect(res.defectosPropiosEnOtrasAreas.totalRegistros).toBe(1);
    expect(res.defectosPropiosEnOtrasAreas.totalCantidad).toBe(2);
    expect(res.defectosPropiosEnOtrasAreas.porArea[0]?.departamentoId).toBe(deptoCorteId);
  });

  test("Terminal compartida (SIGMA = PRELIMINARES + BORDADO_Y_LASER): consolida ambos deptos sin duplicar ni contarse como externo", async () => {
    const res = await obtenerResumenSemanalTerminal({
      terminal: {
        id: terminalSigmaId,
        nombre: "SIGMA",
        departamentoId: deptoPreliminaresId,
        departamentosIds: [deptoPreliminaresId, deptoBordadoId],
        lugarDeteccion: "SIGMA",
      },
      now: NOW_JUEVES_TEST,
    });

    expect(res.terminal.departamentos.length).toBe(2);
    expect(res.miTerminal.totalRegistros).toBe(3);
    expect(res.miTerminal.totalCantidad).toBe(9);

    // En MONTADO se detectaron 1 registro (6 prs) de PRELIMINARES + 1 registro (1 par) de BORDADO_Y_LASER = 2 registros / 7 pares
    expect(res.defectosPropiosEnOtrasAreas.totalRegistros).toBe(2);
    expect(res.defectosPropiosEnOtrasAreas.totalCantidad).toBe(7);
    expect(res.defectosPropiosEnOtrasAreas.porArea).toHaveLength(1);
    expect(res.defectosPropiosEnOtrasAreas.porArea[0]).toMatchObject({
      departamentoId: deptoMontadoId,
      registros: 2,
      cantidad: 7,
    });
  });

  test("Línea ACCESORIOS (CINTOS): usa PIEZAS y mantiene aislamiento total respecto a BOTA", async () => {
    const res = await obtenerResumenSemanalTerminal({
      terminal: {
        id: terminalAccesoriosId,
        nombre: "CINTOS",
        departamentoId: deptoCintosId,
        departamentosIds: [deptoCintosId],
        lugarDeteccion: "CINTOS",
      },
      now: NOW_JUEVES_TEST,
    });

    expect(res.lineaNegocio.codigo).toBe("ACCESORIOS");
    expect(res.lineaNegocio.unidadMedida).toBe("PIEZAS");
    expect(res.lineaNegocio.unidadPlural).toBe("piezas");
    expect(res.miTerminal.totalRegistros).toBe(2);
    expect(res.miTerminal.totalCantidad).toBe(7);
    expect(res.totalGeneralPlanta.totalRegistros).toBe(2);
    expect(res.totalGeneralPlanta.totalCantidad).toBe(7);
    expect(res.defectosPropiosEnOtrasAreas.totalRegistros).toBe(0);
    expect(res.defectosPropiosEnOtrasAreas.porArea).toEqual([]);
  });

  test("Seguridad: payload no expone datos individuales y controlador exige req.terminal e ignora query.terminalId", async () => {
    const res = await obtenerResumenSemanalTerminal({
      terminal: {
        id: terminalCorteId,
        nombre: "CORTE",
        departamentoId: deptoCorteId,
        departamentosIds: [deptoCorteId],
        lugarDeteccion: "CORTE",
      },
      now: NOW_JUEVES_TEST,
    });

    const json = JSON.stringify(res);
    expect(json).not.toContain("lote");
    expect(json).not.toContain("modelo");
    expect(json).not.toContain("inspector");
    expect(json).not.toContain("folio");
    expect(json).not.toContain("codigoPublico");
    expect(json).not.toContain("consecutivo");

    // Controlador sin req.terminal debe pasar ForbiddenError a next()
    let capturedErr: unknown = null;
    await inspeccionesController.getResumenSemanalTerminal(
      { query: { terminalId: String(terminalMontadoId) } } as any,
      {} as any,
      (err: unknown) => {
        capturedErr = err;
      }
    );
    expect(capturedErr).toBeInstanceOf(ForbiddenError);
  });
});
