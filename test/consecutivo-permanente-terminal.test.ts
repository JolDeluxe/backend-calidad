import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { prisma } from "../src/config/database";
import { inspeccionesService } from "../src/modules/inspecciones/services/inspecciones.service";
import { consecutivosSeriesService } from "../src/modules/inspecciones/services/consecutivos-series.service";
import { terminalsService } from "../src/modules/auth/services/terminals.service";

const SUFFIX = String(Date.now());
const SERIE_A = `TST_SERIE_A_${SUFFIX.slice(-6)}`;
const SERIE_B = `TST_SERIE_B_${SUFFIX.slice(-6)}`;

describe("Fases 7–9 — Consecutivo permanente por serie lógica, UUID ref y permisos", () => {
  let usuarioId: number;
  let deptoCorteId: number;
  let deptoCorteCodigo: string;
  let deptoCorteNombre: string;
  let defectoCorteIds: number[] = [];
  let loteBotaCodigo: string;
  let loteBotaLista: string;

  let terminalSinSerieId: number;
  let terminalA1Id: number;
  let terminalA2Id: number;
  let terminalB1Id: number;

  const inspeccionesCreadasIds: number[] = [];

  beforeAll(async () => {
    const user = await prisma.usuario.findFirstOrThrow({
      where: { estado: "ACTIVO" },
      select: { id: true },
    });
    usuarioId = user.id;

    const depto = await prisma.departamento.findFirstOrThrow({
      where: { codigo: "CORTE", estado: "ACTIVO" },
      select: { id: true, codigo: true, nombre: true },
    });
    deptoCorteId = depto.id;
    deptoCorteCodigo = depto.codigo;
    deptoCorteNombre = depto.nombre;

    const defectos = await prisma.defecto.findMany({
      where: { departamentoId: deptoCorteId, activo: true, eliminadoEn: null },
      select: { id: true },
      take: 3,
      orderBy: { id: "asc" },
    });
    if (defectos.length < 3) {
      throw new Error("Se requieren al menos 3 defectos activos en CORTE para la prueba multi-defecto");
    }
    defectoCorteIds = defectos.map((d) => d.id);

    const lote = await prisma.produccionLote.findFirstOrThrow({
      where: {
        estado: "ACTIVO",
        eliminadoEn: null,
        cantidad: { gte: 2 },
        linea: { codigo: "BOTA" },
      },
      select: { lote: true, lista: true },
    });
    loteBotaCodigo = lote.lote;
    loteBotaLista = lote.lista;

    // Crear 2 series independientes de prueba
    await consecutivosSeriesService.crearOActualizarSerie({
      codigo: SERIE_A,
      nombre: "Serie Test A",
    });
    await consecutivosSeriesService.crearOActualizarSerie({
      codigo: SERIE_B,
      nombre: "Serie Test B",
    });

    // Crear terminales de prueba: 1 sin serie, 2 en SERIE_A (simula reemplazo de PC), 1 en SERIE_B
    const tSinSerie = await terminalsService.createTerminal({
      nombre: `TST-SIN-SERIE-${SUFFIX.slice(-5)}`,
      departamentoId: deptoCorteId,
      departamentosIds: [deptoCorteId],
      usuarioAuditId: usuarioId,
    });
    terminalSinSerieId = tSinSerie.terminal.id;

    const tA1 = await terminalsService.createTerminal({
      nombre: `TST-A1-${SUFFIX.slice(-5)}`,
      departamentoId: deptoCorteId,
      departamentosIds: [deptoCorteId],
      serieConsecutivo: SERIE_A,
      usuarioAuditId: usuarioId,
    });
    terminalA1Id = tA1.terminal.id;

    const tA2 = await terminalsService.createTerminal({
      nombre: `TST-A2-${SUFFIX.slice(-5)}`,
      departamentoId: deptoCorteId,
      departamentosIds: [deptoCorteId],
      usuarioAuditId: usuarioId,
    });
    terminalA2Id = tA2.terminal.id;

    const tB1 = await terminalsService.createTerminal({
      nombre: `TST-B1-${SUFFIX.slice(-5)}`,
      departamentoId: deptoCorteId,
      departamentosIds: [deptoCorteId],
      serieConsecutivo: SERIE_B,
      usuarioAuditId: usuarioId,
    });
    terminalB1Id = tB1.terminal.id;
  });

  afterAll(async () => {
    const termIds = [terminalSinSerieId, terminalA1Id, terminalA2Id, terminalB1Id].filter(Boolean);
    const cabsDePrueba = await prisma.inspeccionCabecera.findMany({
      where: {
        OR: [
          ...(inspeccionesCreadasIds.length > 0 ? [{ id: { in: inspeccionesCreadasIds } }] : []),
          ...(termIds.length > 0 ? [{ terminalId: { in: termIds } }] : []),
        ],
      },
      select: { id: true },
    });
    const allCabIds = cabsDePrueba.map((c) => c.id);
    if (allCabIds.length > 0) {
      await prisma.inspeccionDetalle.deleteMany({
        where: { inspeccionId: { in: allCabIds } },
      });
      await prisma.inspeccionCabecera.deleteMany({
        where: { id: { in: allCabIds } },
      });
    }
    if (termIds.length > 0) {
      await prisma.registroAuditoria.deleteMany({ where: { terminalId: { in: termIds } } });
      await prisma.terminalDepartamento.deleteMany({ where: { terminalId: { in: termIds } } });
      await prisma.terminal.deleteMany({ where: { id: { in: termIds } } });
    }
    await prisma.consecutivoSerie.deleteMany({
      where: { codigo: { in: [SERIE_A, SERIE_B] } },
    });
  });

  const buildTerminalCtx = (id: number, nombre: string) => ({
    id,
    nombre,
    departamentoId: deptoCorteId,
    departamentosIds: [deptoCorteId],
    departamentosActivos: [
      {
        departamentoId: deptoCorteId,
        codigo: deptoCorteCodigo,
        nombre: deptoCorteNombre,
        numeroLineas: 1,
        esPrincipal: true,
      },
    ],
  });

  test("1. Rechaza captura si la terminal no tiene serie_consecutivo explícita (cero inferencia)", async () => {
    let errorMsg = "";
    try {
      await inspeccionesService.registrarInspeccion({
        lote: loteBotaCodigo,
        lista: loteBotaLista,
        usuarioId,
        terminal: buildTerminalCtx(terminalSinSerieId, "TST-SIN-SERIE"),
        detalles: [{ defectoId: defectoCorteIds[0], paresDefectuosos: 1 }],
      });
    } catch (err: any) {
      errorMsg = String(err?.message || "");
    }
    expect(errorMsg).toContain("no tiene configurada una serie de consecutivo válida");
  });

  test("2. Captura multi-defecto reserva bloque atómico consecutivo y asigna UUID único por detalle", async () => {
    const res = await inspeccionesService.registrarInspeccion({
      lote: loteBotaCodigo,
      lista: loteBotaLista,
      usuarioId,
      claveIdempotencia: `tst-multi-${SUFFIX}`,
      terminal: buildTerminalCtx(terminalA1Id, "TST-A1"),
      detalles: [
        { defectoId: defectoCorteIds[0], paresDefectuosos: 1 },
        { defectoId: defectoCorteIds[1], paresDefectuosos: 2 },
        { defectoId: defectoCorteIds[2], paresDefectuosos: 1 },
      ],
    });
    inspeccionesCreadasIds.push(res.inspeccion.id);

    const nums = res.inspeccion.detalles
      .map((d: any) => d.consecutivoTerminal)
      .sort((a: number, b: number) => a - b);
    expect(nums).toEqual([1, 2, 3]);
    expect(res.inspeccion.detalles.every((d: any) => d.serieConsecutivo === SERIE_A)).toBe(true);
    const uuids = new Set(res.inspeccion.detalles.map((d: any) => d.codigoPublico));
    expect(uuids.size).toBe(3);

    // Reintento idempotente con la misma clave NO avanza el contador
    const replay = await inspeccionesService.registrarInspeccion({
      lote: loteBotaCodigo,
      lista: loteBotaLista,
      usuarioId,
      claveIdempotencia: `tst-multi-${SUFFIX}`,
      terminal: buildTerminalCtx(terminalA1Id, "TST-A1"),
      detalles: [
        { defectoId: defectoCorteIds[0], paresDefectuosos: 1 },
        { defectoId: defectoCorteIds[1], paresDefectuosos: 2 },
        { defectoId: defectoCorteIds[2], paresDefectuosos: 1 },
      ],
    });
    expect(replay.repetida).toBe(true);
    const serieEstado = await prisma.consecutivoSerie.findUniqueOrThrow({ where: { codigo: SERIE_A } });
    expect(serieEstado.ultimoConsecutivo).toBe(3);
  });

  test("3. Concurrencia: 10 capturas simultáneas en SERIE_A (2 detalles c/u) generan 4..23 exactos sin duplicados", async () => {
    const resultados = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        inspeccionesService.registrarInspeccion({
          lote: loteBotaCodigo,
          lista: loteBotaLista,
          usuarioId,
          claveIdempotencia: `tst-conc-${SUFFIX}-${idx}`,
          terminal: buildTerminalCtx(terminalA1Id, "TST-A1"),
          detalles: [
            { defectoId: defectoCorteIds[0], paresDefectuosos: 1 },
            { defectoId: defectoCorteIds[1], paresDefectuosos: 1 },
          ],
        })
      )
    );

    const todos: number[] = [];
    for (const r of resultados) {
      inspeccionesCreadasIds.push(r.inspeccion.id);
      for (const d of r.inspeccion.detalles) {
        todos.push(d.consecutivoTerminal);
      }
    }
    todos.sort((a, b) => a - b);
    expect(todos.length).toBe(20);
    expect(new Set(todos).size).toBe(20);
    expect(todos[0]).toBe(4);
    expect(todos[19]).toBe(23);
  });

  test("4. Sustitución de PC (terminalA2 asignada a SERIE_A) continúa exactamente en #24; SERIE_B es independiente (#1)", async () => {
    await terminalsService.updateTerminalSerie({
      terminalId: terminalA2Id,
      serieConsecutivo: SERIE_A,
      motivo: "Sustitución de hardware en prueba",
      usuarioAuditId: usuarioId,
    });

    const resA2 = await inspeccionesService.registrarInspeccion({
      lote: loteBotaCodigo,
      lista: loteBotaLista,
      usuarioId,
      terminal: buildTerminalCtx(terminalA2Id, "TST-A2"),
      detalles: [{ defectoId: defectoCorteIds[0], paresDefectuosos: 1 }],
    });
    inspeccionesCreadasIds.push(resA2.inspeccion.id);
    expect(resA2.inspeccion.detalles[0].consecutivoTerminal).toBe(24);
    expect(resA2.inspeccion.detalles[0].serieConsecutivo).toBe(SERIE_A);

    const resB1 = await inspeccionesService.registrarInspeccion({
      lote: loteBotaCodigo,
      lista: loteBotaLista,
      usuarioId,
      terminal: buildTerminalCtx(terminalB1Id, "TST-B1"),
      detalles: [{ defectoId: defectoCorteIds[0], paresDefectuosos: 1 }],
    });
    inspeccionesCreadasIds.push(resB1.inspeccion.id);
    expect(resB1.inspeccion.detalles[0].consecutivoTerminal).toBe(1);
    expect(resB1.inspeccion.detalles[0].serieConsecutivo).toBe(SERIE_B);
  });

  test("5. Eliminación lógica por UUID ref no reutiliza el consecutivo, oculta IDs a no-SUPER_ADMIN y bloquea búsqueda id:N", async () => {
    const resListInsp = await inspeccionesService.getFilasInspeccion({
      periodo: "todos",
      page: 1,
      limit: 10,
      terminalId: terminalA2Id,
      busqueda: "#24",
      esSuperAdmin: false,
    });
    expect(resListInsp.items.length).toBe(1);
    const fila = resListInsp.items[0] as any;
    expect(fila.consecutivoTerminal).toBe(24);
    expect(fila.serieConsecutivo).toBe(SERIE_A);
    expect(typeof fila.ref).toBe("string");
    expect("id" in fila).toBe(false);
    expect("inspeccionId" in fila).toBe(false);

    // SUPER_ADMIN sí ve id e inspeccionId y puede buscar por id:N
    const resListAdmin = await inspeccionesService.getFilasInspeccion({
      periodo: "todos",
      page: 1,
      limit: 10,
      terminalId: terminalA2Id,
      busqueda: "#24",
      esSuperAdmin: true,
    });
    const filaAdmin = resListAdmin.items[0] as any;
    expect(typeof filaAdmin.id).toBe("number");
    expect(typeof filaAdmin.inspeccionId).toBe("number");

    const busqIdNoAdmin = await inspeccionesService.getFilasInspeccion({
      periodo: "todos",
      page: 1,
      limit: 5,
      busqueda: `id:${filaAdmin.id}`,
      esSuperAdmin: false,
    });
    expect(busqIdNoAdmin.items.length).toBe(0);

    const busqIdAdmin = await inspeccionesService.getFilasInspeccion({
      periodo: "todos",
      page: 1,
      limit: 5,
      busqueda: `id:${filaAdmin.id}`,
      esSuperAdmin: true,
    });
    expect(busqIdAdmin.items.length).toBe(1);

    // Cancelar por ID numérico rechazado para no-SUPER_ADMIN
    let rechazoNumerico = false;
    try {
      await inspeccionesService.cancelarDetalleInspeccion(String(filaAdmin.id), {
        usuarioId,
        motivo: "Intento con ID numérico",
        terminalPermitidaId: terminalA2Id,
        esSuperAdmin: false,
      });
    } catch (e: any) {
      rechazoNumerico = e?.statusCode === 403;
    }
    expect(rechazoNumerico).toBe(true);

    // Cancelar por UUID ref permitido para inspector de esa terminal y sin exponer id
    const cancelRes: any = await inspeccionesService.cancelarDetalleInspeccion(fila.ref, {
      usuarioId,
      motivo: "Prueba cancelación por UUID",
      terminalPermitidaId: terminalA2Id,
      esSuperAdmin: false,
    });
    expect(cancelRes.ref).toBe(fila.ref);
    expect("id" in cancelRes).toBe(false);

    // Nueva captura en SERIE_A recibe #25 (nunca reutiliza #24)
    const res25 = await inspeccionesService.registrarInspeccion({
      lote: loteBotaCodigo,
      lista: loteBotaLista,
      usuarioId,
      terminal: buildTerminalCtx(terminalA2Id, "TST-A2"),
      detalles: [{ defectoId: defectoCorteIds[0], paresDefectuosos: 1 }],
    });
    inspeccionesCreadasIds.push(res25.inspeccion.id);
    expect(res25.inspeccion.detalles[0].consecutivoTerminal).toBe(25);
  });
});
