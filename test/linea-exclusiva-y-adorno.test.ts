import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "http";
import { createApp } from "../src/app";
import { prisma } from "../src/config/database";
import { securityService } from "../src/modules/auth/services/security.service";
import { defectosService } from "../src/modules/defectos/services/defectos.service";
import {
  adornoSyncService,
  decodificarContenidoAdorno,
  parsearTsvAdorno,
  normalizarTextoAdorno,
  normalizarUsuarioAdorno,
  normalizarDeptoCodigoAdorno,
  parseLineaAdorno,
  construirIndiceDefectosAdorno,
  resolverDefectoAdorno,
  type CatalogoDefectoAdorno,
} from "../src/modules/inspecciones/services/adorno-sync.service";
import {
  buscarEquivalenciaExplicitaAdorno,
  construirIndiceEquivalenciasAdorno,
} from "../src/modules/inspecciones/services/adorno-equivalencias";
import {
  AdornoSyncSchedulerService,
  DEFAULT_ADORNO_CRON_EXPRESSION,
  GLOBAL_ADORNO_LOCK_KEY,
} from "../src/modules/inspecciones/services/adorno-sync-scheduler.service";
import { legacySyncLockService } from "../src/modules/inspecciones/services/legacy-sync-lock.service";
import { GLOBAL_WORKER_LOCK_KEY } from "../src/modules/inspecciones/services/legacy-sync-scheduler.service";
import { ARCHIVO_ADORNO_TXT } from "../src/modules/inspecciones/services/adorno-sync.service";
import { kpisService } from "../src/modules/kpis/kpis.service";
import { inspeccionesService } from "../src/modules/inspecciones/services/inspecciones.service";
import { acumuladoSemanalService } from "../src/modules/datos-g/services/acumulado-semanal.service";
import { validarYObtenerSemanaOperativa } from "../src/modules/datos-g/services/datos-g-calendario.utils";
import {
  esDefectoCompatibleConLinea,
  mensajeIncompatibilidadLinea,
  normalizarLineaExclusiva,
} from "../../frontend/src/features/defectos/utils/linea-exclusiva.utils";

describe("Exclusividad de línea L1/L2, Captura Online/Offline, Sincronizador ADORNO e Indicadores", () => {
  let appServer: Server;
  let baseUrl = "";
  let superAdminToken = "";
  let inspectorToken = "";
  let inspectorOfflineToken = "";
  let terminalCredencial = "";
  let tempTerminalId = 0;
  let tempLoteId = 0;
  let deptoAcabadoId = 0;
  let deptoCorteId = 0;
  let deptoAdornoId = 0;
  let createdTempAdorno = false;
  let acabadoOriginalNumLineas = 1;
  let tempAdminId = 0;
  let tempInspectorId = 0;

  const tempUsersIds: number[] = [];
  const tempPermisosIds: number[] = [];
  const tempDefectosIds: number[] = [];
  const tempInspeccionesIds: number[] = [];
  const tempSyncIds: number[] = [];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "adorno-sync-test-"));

  const TEST_ANIO = 2097;
  const TEST_SEMANA = 12;

  let defCompartido!: { id: number; clave: number };
  let defExclL1!: { id: number; clave: number };
  let defExclL2!: { id: number; clave: number };

  async function apiJson(
    method: string,
    endpoint: string,
    token: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(extraHeaders ?? {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  beforeAll(async () => {
    const dbUrl = (process.env.DATABASE_URL || "").trim();
    if (!dbUrl) throw new Error("Seguridad: DATABASE_URL no está definida.");
    const parsedUrl = new URL(dbUrl);
    const dbName = parsedUrl.pathname.replace(/^\/+/, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(parsedUrl.hostname.toLowerCase())) {
      throw new Error(`Seguridad: host no local (${parsedUrl.hostname}).`);
    }
    if (!dbName.toLowerCase().endsWith("_test") && dbName.toLowerCase() !== "calidad_mbc_test") {
      throw new Error(`Seguridad: se requiere BD de pruebas *_test. Detectada: ${dbName}`);
    }
    const dbCheck = await prisma.$queryRaw<Array<{ dbActual: string | null }>>`
      SELECT DATABASE() AS dbActual
    `;
    if (dbCheck[0]?.dbActual !== dbName) {
      throw new Error(`Seguridad: DATABASE()=${dbCheck[0]?.dbActual} != ${dbName}`);
    }

    const app = createApp();
    appServer = app.listen(0);
    const port = (appServer.address() as { port: number }).port;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;

    // Usuarios temporales (SUPER_ADMIN e INSPECTOR) y permisos requeridos en BD aislada
    const [rolAdmin, rolInsp] = await Promise.all([
      prisma.rol.findUniqueOrThrow({ where: { codigo: "SUPER_ADMIN" } }),
      prisma.rol.findUniqueOrThrow({ where: { codigo: "INSPECTOR" } }),
    ]);

    const ensurePermiso = async (codigo: string, nombre: string, modulo: string) => {
      const existing = await prisma.permiso.findUnique({ where: { codigo } });
      if (existing) return existing;
      const created = await prisma.permiso.create({
        data: { codigo, nombre, modulo, estado: "ACTIVO" },
      });
      tempPermisosIds.push(created.id);
      return created;
    };

    const [permTerm, permCapturar, allPermisos] = await Promise.all([
      ensurePermiso("terminales.gestionar", "Gestionar Terminales", "terminales"),
      ensurePermiso("defectos.capturar", "Capturar Defectos", "defectos"),
      prisma.permiso.findMany({ select: { id: true } }),
    ]);

    const sufix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const uAdmin = await prisma.usuario.create({
      data: {
        usuario: `test_adm_l12_${sufix}`,
        nombre: "Test Admin L12",
        passwordHash: "hash_dummy",
        rolId: rolAdmin.id,
      },
    });
    tempAdminId = uAdmin.id;
    tempUsersIds.push(uAdmin.id);
    const adminPermIds = Array.from(new Set([...allPermisos.map((p) => p.id), permTerm.id, permCapturar.id]));
    await prisma.usuarioPermiso.createMany({
      data: adminPermIds.map((permisoId) => ({
        usuarioId: uAdmin.id,
        permisoId,
        accion: "CONCEDER",
      })),
    });
    const sAdmin = await prisma.sesion.create({
      data: {
        usuarioId: uAdmin.id,
        refreshTokenHash: `rt_adm_${sufix}`,
        fechaExpiracion: new Date(Date.now() + 3600_000),
      },
    });
    superAdminToken = securityService.generateAccessToken({
      usuarioId: uAdmin.id,
      usuario: uAdmin.usuario,
      nombre: uAdmin.nombre,
      rolId: rolAdmin.id,
      rolCodigo: rolAdmin.codigo,
      sesionId: sAdmin.id,
    });

    const uInsp = await prisma.usuario.create({
      data: {
        usuario: `test_insp_l12_${sufix}`,
        nombre: "Test Inspector L12",
        passwordHash: "hash_dummy",
        rolId: rolInsp.id,
      },
    });
    tempInspectorId = uInsp.id;
    tempUsersIds.push(uInsp.id);
    if (permCapturar) {
      await prisma.usuarioPermiso.create({
        data: { usuarioId: uInsp.id, permisoId: permCapturar.id, accion: "CONCEDER" },
      });
    }
    const sInsp = await prisma.sesion.create({
      data: {
        usuarioId: uInsp.id,
        refreshTokenHash: `rt_insp_${sufix}`,
        fechaExpiracion: new Date(Date.now() + 3600_000),
      },
    });
    inspectorToken = securityService.generateAccessToken({
      usuarioId: uInsp.id,
      usuario: uInsp.usuario,
      nombre: uInsp.nombre,
      rolId: rolInsp.id,
      rolCodigo: rolInsp.codigo,
      sesionId: sInsp.id,
    });

    // Localizar departamentos reales ACABADO, CORTE y ADORNO
    const deptos = await prisma.departamento.findMany({
      where: { eliminadoEn: null },
      select: { id: true, codigo: true, nombre: true, numeroLineas: true },
    });
    const dAcabado = deptos.find((d) => d.codigo.toUpperCase() === "ACABADO");
    const dCorte = deptos.find((d) => d.codigo.toUpperCase() === "CORTE");
    let dAdorno = deptos.find((d) => d.codigo.toUpperCase() === "ADORNO");
    if (!dAcabado || !dCorte) {
      throw new Error("Faltan departamentos base ACABADO/CORTE en BD de pruebas.");
    }
    if (!dAdorno) {
      dAdorno = await prisma.departamento.create({
        data: {
          codigo: "ADORNO",
          nombre: "ADORNO",
          numeroLineas: 1,
          estado: "ACTIVO",
          creadoPor: uAdmin.id,
        },
        select: { id: true, codigo: true, nombre: true, numeroLineas: true },
      });
      createdTempAdorno = true;
    }
    deptoAcabadoId = dAcabado.id;
    deptoCorteId = dCorte.id;
    deptoAdornoId = dAdorno.id;
    acabadoOriginalNumLineas = dAcabado.numeroLineas;
    if (dAcabado.numeroLineas < 2) {
      await prisma.departamento.update({
        where: { id: deptoAcabadoId },
        data: { numeroLineas: 2 },
      });
    }

    // Crear terminal temporal vinculada a ACABADO vía API real
    const termRes = await apiJson("POST", "/terminales", superAdminToken, {
      nombre: `TERM-TEST-L12-${sufix}`,
      departamentoId: deptoAcabadoId,
    });
    expect(termRes.status).toBe(201);
    terminalCredencial = termRes.json.data.credencial;
    tempTerminalId = termRes.json.data.terminal.id;

    // Obtener token offline real para el inspector en esa terminal
    const offTokenRes = await apiJson("POST", "/auth/offline-token", inspectorToken, {}, {
      "x-terminal-credential": terminalCredencial,
    });
    expect(offTokenRes.status).toBe(200);
    inspectorOfflineToken = offTokenRes.json?.data?.offlineToken;
    expect(typeof inspectorOfflineToken).toBe("string");

    // Crear lote sintético de pruebas
    const lote = await prisma.produccionLote.create({
      data: {
        listaLote: `[L]97${sufix.slice(-5)}`,
        lote: `L97${sufix.slice(-5)}`,
        lista: "97",
        idProducto: "PROD-97",
        modelo: "TST97MOD",
        descripcion: "Bota Prueba L1/L2",
        cantidad: 50,
        horma: "H97",
        cliente: "CLI-TEST",
        estado: "ACTIVO",
      },
    });
    tempLoteId = lote.id;
  });

  afterAll(async () => {
    try {
      if (tempSyncIds.length > 0) {
        await prisma.historicoModificacionLegacy.deleteMany({
          where: { sincronizacionId: { in: tempSyncIds } },
        });
      }

      // Limpiar inspecciones sintéticas creadas por AdornoSyncService o por captura
      const histAdornoTest = await prisma.inspeccionHistoricaOrigen.findMany({
        where: {
          archivoOrigen: "Df_Ado.txt",
          anioOrigen: { in: [2002, 2096, TEST_ANIO, TEST_ANIO + 1] },
        },
        select: { id: true },
      });
      const histIds = histAdornoTest.map((h) => h.id);

      const detsHist = histIds.length
        ? await prisma.inspeccionDetalle.findMany({
            where: { historicoOrigenId: { in: histIds } },
            select: { inspeccionId: true },
          })
        : [];

      const allInspIds = Array.from(
        new Set([...tempInspeccionesIds, ...detsHist.map((d) => d.inspeccionId)]),
      );

      if (allInspIds.length > 0) {
        await prisma.inspeccionDetalle.deleteMany({
          where: { inspeccionId: { in: allInspIds } },
        });
        await prisma.inspeccionCabecera.deleteMany({
          where: { id: { in: allInspIds } },
        });
      }

      if (histIds.length > 0) {
        await prisma.inspeccionHistoricaOrigen.deleteMany({
          where: { id: { in: histIds } },
        });
      }

      if (tempSyncIds.length > 0) {
        await prisma.controlSincronizacionLegacy.deleteMany({
          where: { id: { in: tempSyncIds } },
        });
      }

      // Lotes sintéticos creados por sincronizador Adorno o beforeAll
      await prisma.produccionLote.deleteMany({
        where: {
          OR: [
            { id: tempLoteId || -1 },
            { lote: { startsWith: "LOTE-TST9" } },
            { modelo: { startsWith: "TST9" }, cliente: { in: ["LEGACY_ADORNO", "CUADRA PRODUCCIÓN"] } },
          ],
        },
      });

      if (tempDefectosIds.length > 0) {
        await prisma.defectoEtapa.deleteMany({
          where: { defectoId: { in: tempDefectosIds } },
        });
        await prisma.defectoDepartamento.deleteMany({
          where: { defectoId: { in: tempDefectosIds } },
        });
        await prisma.defecto.deleteMany({
          where: { id: { in: tempDefectosIds } },
        });
      }

      if (tempTerminalId) {
        await prisma.terminalDepartamento.deleteMany({
          where: { terminalId: tempTerminalId },
        });
        await prisma.terminal.deleteMany({ where: { id: tempTerminalId } });
      }

      if (createdTempAdorno && deptoAdornoId) {
        await prisma.departamento.deleteMany({ where: { id: deptoAdornoId } });
      }
      if (acabadoOriginalNumLineas !== 2 && deptoAcabadoId) {
        await prisma.departamento.update({
          where: { id: deptoAcabadoId },
          data: { numeroLineas: acabadoOriginalNumLineas },
        });
      }

      await prisma.produccionSemanalDepartamento.deleteMany({
        where: { anioIso: TEST_ANIO },
      });

      if (tempUsersIds.length > 0) {
        await prisma.usuarioPermiso.deleteMany({
          where: { usuarioId: { in: tempUsersIds } },
        });
        await prisma.sesion.deleteMany({
          where: { usuarioId: { in: tempUsersIds } },
        });
        await prisma.usuario.deleteMany({
          where: { id: { in: tempUsersIds } },
        });
      }
      if (tempPermisosIds.length > 0) {
        await prisma.permiso.deleteMany({
          where: { id: { in: tempPermisosIds } },
        });
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
      appServer?.close();
    }
  });

  // =========================================================================
  // 1. CATÁLOGO DE DEFECTOS (lineaExclusiva)
  // =========================================================================
  test("Catálogo: crea defecto compartido, exclusivo L1, exclusivo L2, edita exclusividad y conserva compatibilidad", async () => {
    const baseClave = 980000 + Math.floor(Math.random() * 9000);

    // 1) Defecto compartido (null / omitido)
    const resComp = await apiJson("POST", "/defectos", superAdminToken, {
      clave: baseClave + 1,
      defecto: `Defecto Compartido Test ${baseClave}`,
      clasificacion: "MENOR",
      departamentoId: deptoAcabadoId,
      departamentosIds: [deptoAcabadoId, deptoAdornoId],
    });
    expect(resComp.status).toBe(201);
    expect(resComp.json.data.lineaExclusiva).toBeNull();
    tempDefectosIds.push(resComp.json.data.id);
    defCompartido = { id: resComp.json.data.id, clave: resComp.json.data.clave };

    // 2) Defecto exclusivo L1
    const resL1 = await apiJson("POST", "/defectos", superAdminToken, {
      clave: baseClave + 2,
      defecto: `Defecto Exclusivo L1 Test ${baseClave}`,
      clasificacion: "MAYOR",
      departamentoId: deptoAcabadoId,
      lineaExclusiva: "L1",
      departamentosIds: [deptoAcabadoId, deptoAdornoId],
    });
    expect(resL1.status).toBe(201);
    expect(resL1.json.data.lineaExclusiva).toBe("L1");
    tempDefectosIds.push(resL1.json.data.id);
    defExclL1 = { id: resL1.json.data.id, clave: resL1.json.data.clave };

    // 3) Defecto exclusivo L2
    const resL2 = await apiJson("POST", "/defectos", superAdminToken, {
      clave: baseClave + 3,
      defecto: `Defecto Exclusivo L2 Test ${baseClave}`,
      clasificacion: "CRITICO",
      departamentoId: deptoAcabadoId,
      lineaExclusiva: "L2",
      departamentosIds: [deptoAcabadoId, deptoAdornoId],
    });
    expect(resL2.status).toBe(201);
    expect(resL2.json.data.lineaExclusiva).toBe("L2");
    tempDefectosIds.push(resL2.json.data.id);
    defExclL2 = { id: resL2.json.data.id, clave: resL2.json.data.clave };

    // Habilitar etapa de ACABADO explícitamente para los 3 defectos vía endpoint real
    for (const id of [defCompartido.id, defExclL1.id, defExclL2.id]) {
      const stageRes = await apiJson("PUT", `/defectos/${id}/etapas`, superAdminToken, {
        etapas: [{ departamentoId: deptoAcabadoId, permitido: true }],
      });
      expect(stageRes.status).toBe(200);
    }

    // 4) Editar exclusividad (L1 -> L2 -> null -> L1)
    const editToL2 = await apiJson("PATCH", `/defectos/${defExclL1.id}`, superAdminToken, {
      lineaExclusiva: "L2",
    });
    expect(editToL2.status).toBe(200);
    expect(editToL2.json.data.lineaExclusiva).toBe("L2");

    const editToShared = await apiJson("PATCH", `/defectos/${defExclL1.id}`, superAdminToken, {
      lineaExclusiva: null,
    });
    expect(editToShared.status).toBe(200);
    expect(editToShared.json.data.lineaExclusiva).toBeNull();

    const restoreL1 = await apiJson("PATCH", `/defectos/${defExclL1.id}`, superAdminToken, {
      lineaExclusiva: "L1",
    });
    expect(restoreL1.status).toBe(200);
    expect(restoreL1.json.data.lineaExclusiva).toBe("L1");

    // 5) Filtros GET /defectos?lineaExclusiva=...
    const getL1 = await apiJson(
      "GET",
      `/defectos?lineaExclusiva=L1&busqueda=${baseClave}&limit=50`,
      superAdminToken,
    );
    expect(getL1.status).toBe(200);
    expect(getL1.json.data.items.some((x: any) => x.id === defExclL1.id)).toBe(true);
    expect(getL1.json.data.items.some((x: any) => x.id === defExclL2.id)).toBe(false);

    const getComp = await apiJson(
      "GET",
      `/defectos?lineaExclusiva=COMPARTIDO&busqueda=${baseClave}&limit=50`,
      superAdminToken,
    );
    expect(getComp.status).toBe(200);
    expect(getComp.json.data.items.some((x: any) => x.id === defCompartido.id)).toBe(true);
    expect(getComp.json.data.items.some((x: any) => x.id === defExclL1.id)).toBe(false);

    // 6) Compatibilidad con defectos preexistentes (null)
    const existente = await prisma.defecto.findFirst({
      where: { activo: true, eliminadoEn: null, id: { notIn: tempDefectosIds } },
    });
    expect(existente).toBeTruthy();
    expect(existente!.lineaExclusiva ?? null).toBeNull();
  });

  // =========================================================================
  // 2. VALIDACIÓN DE CAPTURA (FRONTEND UTILS, BACKEND ONLINE Y OFFLINE SYNC)
  // =========================================================================
  test("Captura: L1 acepta compartidos y L1 / rechaza L2; L2 acepta compartidos y L2 / rechaza L1; offline y sync rechazan inválidos", async () => {
    // 1) Helpers compartidos frontend
    expect(normalizarLineaExclusiva("L1")).toBe("L1");
    expect(normalizarLineaExclusiva("Línea 2")).toBe("L2");
    expect(normalizarLineaExclusiva("")).toBeNull();
    expect(esDefectoCompatibleConLinea(null, "L1")).toBe(true);
    expect(esDefectoCompatibleConLinea("L1", "L1")).toBe(true);
    expect(esDefectoCompatibleConLinea("L1", "L2")).toBe(false);
    expect(esDefectoCompatibleConLinea("L2", null)).toBe(true);
    expect(mensajeIncompatibilidadLinea("L1", "L2")).toContain("exclusivo de L1");

    // 2) Validación servicio/endpoint validar-captura
    const vL1Ok = await defectosService.validarDefectoParaCaptura(
      defExclL1.clave,
      deptoAcabadoId,
      "L1",
    );
    expect(vL1Ok.estado).toBe("VALIDO");

    const vL1RechazaL2 = await defectosService.validarDefectoParaCaptura(
      defExclL2.clave,
      deptoAcabadoId,
      "L1",
    );
    expect(vL1RechazaL2.estado).toBe("NO_PERMITIDO_LINEA");

    const vL2Ok = await defectosService.validarDefectoParaCaptura(
      defExclL2.clave,
      deptoAcabadoId,
      "L2",
    );
    expect(vL2Ok.estado).toBe("VALIDO");

    const vL2RechazaL1 = await defectosService.validarDefectoParaCaptura(
      defExclL1.clave,
      deptoAcabadoId,
      "L2",
    );
    expect(vL2RechazaL1.estado).toBe("NO_PERMITIDO_LINEA");

    const vCompOk = await defectosService.validarDefectoParaCaptura(
      defCompartido.clave,
      deptoAcabadoId,
      "L2",
    );
    expect(vCompOk.estado).toBe("VALIDO");

    // 3) Captura online POST /inspecciones
    const loteRow = await prisma.produccionLote.findUniqueOrThrow({ where: { id: tempLoteId } });

    const capL1Ok = await apiJson(
      "POST",
      "/inspecciones",
      inspectorToken,
      {
        lote: loteRow.lote,
        lista: loteRow.lista,
        loteId: loteRow.id,
        lineaTexto: "L1",
        detalles: [
          { defectoId: defCompartido.id, defDeptoId: deptoAcabadoId, paresDefectuosos: 2 },
          { defectoId: defExclL1.id, defDeptoId: deptoAcabadoId, paresDefectuosos: 1 },
        ],
      },
      { "x-terminal-credential": terminalCredencial },
    );
    expect(capL1Ok.status).toBe(201);
    tempInspeccionesIds.push(capL1Ok.json.data.id);

    const capL1RechazaL2 = await apiJson(
      "POST",
      "/inspecciones",
      inspectorToken,
      {
        lote: loteRow.lote,
        lista: loteRow.lista,
        loteId: loteRow.id,
        lineaTexto: "L1",
        detalles: [
          { defectoId: defExclL2.id, defDeptoId: deptoAcabadoId, paresDefectuosos: 1 },
        ],
      },
      { "x-terminal-credential": terminalCredencial },
    );
    expect(capL1RechazaL2.status).toBe(400);

    const capL2Ok = await apiJson(
      "POST",
      "/inspecciones",
      inspectorToken,
      {
        lote: loteRow.lote,
        lista: loteRow.lista,
        loteId: loteRow.id,
        lineaTexto: "L2",
        detalles: [
          { defectoId: defCompartido.id, defDeptoId: deptoAcabadoId, paresDefectuosos: 1 },
          { defectoId: defExclL2.id, defDeptoId: deptoAcabadoId, paresDefectuosos: 2 },
        ],
      },
      { "x-terminal-credential": terminalCredencial },
    );
    expect(capL2Ok.status).toBe(201);
    tempInspeccionesIds.push(capL2Ok.json.data.id);

    const capL2RechazaL1 = await apiJson(
      "POST",
      "/inspecciones",
      inspectorToken,
      {
        lote: loteRow.lote,
        lista: loteRow.lista,
        loteId: loteRow.id,
        lineaTexto: "L2",
        detalles: [
          { defectoId: defExclL1.id, defDeptoId: deptoAcabadoId, paresDefectuosos: 1 },
        ],
      },
      { "x-terminal-credential": terminalCredencial },
    );
    expect(capL2RechazaL1.status).toBe(400);

    // 4) Sincronización en servidor POST /inspecciones/sync rechaza registro offline inválido
    const idLocalInvalid = `off-inv-${Date.now()}`;
    const syncRes = await apiJson(
      "POST",
      "/inspecciones/sync",
      "",
      {
        items: [
          {
            idLocalCliente: idLocalInvalid,
            inspectorId: tempInspectorId,
            offlineToken: inspectorOfflineToken,
            fechaCapturaDispositivo: new Date().toISOString(),
            payload: {
              lote: loteRow.lote,
              lineaTexto: "L1",
              detalles: [
                {
                  defectoId: defExclL2.id,
                  defDeptoId: deptoAcabadoId,
                  paresDefectuosos: 1,
                },
              ],
            },
          },
        ],
      },
      { "x-terminal-credential": terminalCredencial },
    );
    expect(syncRes.status).toBe(200);
    expect(syncRes.json.data.resumen.rechazadas).toBe(1);
    expect(syncRes.json.data.resultados[0].estado).toBe("RECHAZADA");
    expect(syncRes.json.data.resultados[0].codigoHttp).toBe(400);
  });

  // =========================================================================
  // 3. SINCRONIZADOR INDEPENDIENTE ADORNO (Df_Ado.txt)
  // =========================================================================
  test("ADORNO: normalización, coincidencias exactas, ambiguas, no identificadas, idempotencia y dry-run", async () => {
    // 1) Normalización unitaria
    expect(normalizarTextoAdorno("Piel daada")).toBe("PIEL DANADA");
    expect(normalizarTextoAdorno("Tacon diferente tamao")).toBe("TACON DIFERENTE TAMANO");
    expect(normalizarDeptoCodigoAdorno("BORDADO Y LSER")).toBe("BORDADO_Y_LASER");
    expect(parseLineaAdorno("L1")).toBe("L1");
    expect(parseLineaAdorno("L2")).toBe("L2");
    expect(parseLineaAdorno("")).toBeNull();

    // 2) Ambigüedad unitaria (no adivina entre duplicados en el mismo depto)
    const fakeCatalog: CatalogoDefectoAdorno[] = [
      { id: 1, clave: 1701, defecto: "Cerco daado", departamentoId: deptoAcabadoId, lineaExclusiva: null, activo: true },
      { id: 2, clave: 1702, defecto: "Cerco dañado", departamentoId: deptoAcabadoId, lineaExclusiva: null, activo: true },
    ];
    const indiceFake = construirIndiceDefectosAdorno(fakeCatalog);
    const resAmbiguo = resolverDefectoAdorno({
      defectoTexto: "Cerco daado",
      defDeptoId: deptoAcabadoId,
      indicePorNombre: indiceFake,
    });
    expect(resAmbiguo.estado).toBe("AMBIGUO");
    if (resAmbiguo.estado === "AMBIGUO") {
      expect(resAmbiguo.candidatosClaves).toEqual([1701, 1702]);
    }

    // 3) Crear archivo temporal de pruebas con fecha en TEST_ANIO / TEST_SEMANA
    const semOp = validarYObtenerSemanaOperativa(TEST_ANIO, TEST_SEMANA);
    const d = semOp.inicioUtc;
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const yyyy = d.getUTCFullYear();
    const fechaTxt = ` ${dd} / ${mm} / ${yyyy} `;

    // Usar un defecto real de CORTE existente (ej. Soltura de flor / Piel con falla zona "A") y nuestros L1/L2
    const defectoCorteReal = await prisma.defecto.findFirstOrThrow({
      where: {
        departamentoId: deptoCorteId,
        activo: true,
        eliminadoEn: null,
        clave: 1117, // "Soltura de flor" o similar; si no existe, cualquier defecto único en catálogo
      },
    }).catch(async () =>
      prisma.defecto.findFirstOrThrow({
        where: { departamentoId: deptoCorteId, activo: true, eliminadoEn: null },
      }),
    );

    // Crear 2 defectos temporales con el MISMO nombre normalizado para probar AMBIGUO en integración
    const ambClaveBase = 990000 + Math.floor(Math.random() * 900);
    const [amb1, amb2] = await Promise.all([
      prisma.defecto.create({
        data: {
          clave: ambClaveBase + 1,
          defecto: `Defecto Ambiguo Adorno ${ambClaveBase}`,
          clasificacion: "MENOR",
          departamentoId: deptoAdornoId,
          creadoPor: tempInspectorId,
        },
      }),
      prisma.defecto.create({
        data: {
          clave: ambClaveBase + 2,
          defecto: `Defecto Ambiguo Adorno ${ambClaveBase}`,
          clasificacion: "MAYOR",
          departamentoId: deptoAdornoId,
          creadoPor: tempInspectorId,
        },
      }),
    ]);
    tempDefectosIds.push(amb1.id, amb2.id);

    const defL1Row = await prisma.defecto.findUniqueOrThrow({ where: { id: defExclL1.id } });
    const defL2Row = await prisma.defecto.findUniqueOrThrow({ where: { id: defExclL2.id } });

    const header = "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario";
    const rowsTxt = [
      header,
      // 1. Exacta + línea en TXT L2 -> conserva L2
      `\tADORNO\t${fechaTxt}\t\t\tL2\tTST97A\t\tACABADO\t\t${defL2Row.defecto}\t3\t\tTest Insp`,
      // 2. Exacta sin línea en TXT pero defecto exclusivo L1 -> recupera L1 de lineaExclusiva
      `\tADORNO\t${fechaTxt}\t\t\t\tTST97B\t\tACABADO\t\t${defL1Row.defecto}\t2\t\tTest Insp`,
      // 3. Exacta CORTE sin línea -> queda null (general)
      `\tADORNO\t${fechaTxt}\t\t\t\tTST97C\t\tCORTE\t\t${defectoCorteReal.defecto}\t4\t\tTest Insp`,
      // 4. Ambigua -> pendiente AMBIGUO
      `\tADORNO\t${fechaTxt}\t\t\t\tTST97D\t\tADORNO\t\tDefecto Ambiguo Adorno ${ambClaveBase}\t1\t\tTest Insp`,
      // 5. No identificada -> pendiente NO_IDENTIFICADO
      `\tADORNO\t${fechaTxt}\t\t\t\tTST97E\t\tADORNO\t\tDefecto Inventado Inexistente XYZ\t5\t\tTest Insp`,
      // 6. Fila omitida por regla (#41 ACABADO | "Sin tiro") -> omitidosPorRegla
      `\tADORNO\t${fechaTxt}\t\t\t\tTST97F\t\tACABADO\t\tSin tiro\t2\t\tTest Insp`,
      // 7. Fila incompleta (sin modelo / pares=0) -> FILA_INCOMPLETA
      `\tADORNO\t${fechaTxt}\t\t\t\t\t\tADORNO\t\t${defectoCorteReal.defecto}\t0\t\t`,
    ];

    const txtPath = path.join(tempDir, "Df_Ado.txt");
    fs.writeFileSync(txtPath, rowsTxt.join("\n"), "latin1");

    // A) Simulación dry-run (cero escrituras)
    const dryRes = await adornoSyncService.sync({ filePath: txtPath, dryRun: true });
    expect(dryRes.estado).toBe("SIMULADO");
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.coincidenciasExactas).toBe(3);
    expect(dryRes.omitidosPorRegla).toBe(1);
    expect(dryRes.ambiguos).toBe(1);
    expect(dryRes.noIdentificados).toBe(1);
    expect(dryRes.filasIncompletas).toBe(1);
    expect(dryRes.nuevosPorInsertar).toBe(3);

    const countAntes = await prisma.inspeccionHistoricaOrigen.count({
      where: { archivoOrigen: "Df_Ado.txt", anioOrigen: TEST_ANIO },
    });
    expect(countAntes).toBe(0);

    // B) Ejecución real #1
    const run1 = await adornoSyncService.sync({ filePath: txtPath, dryRun: false });
    if (run1.sincronizacionId) tempSyncIds.push(run1.sincronizacionId);
    expect(run1.estado).toBe("EXITOSO");
    expect(run1.nuevosPorInsertar).toBe(3);

    const histInsertados = await prisma.inspeccionHistoricaOrigen.findMany({
      where: { archivoOrigen: "Df_Ado.txt", anioOrigen: TEST_ANIO },
      include: { detalle: { include: { inspeccion: true } } },
    });
    expect(histInsertados.length).toBe(3);

    const filaA = histInsertados.find((h) => h.modelo === "TST97A");
    expect(filaA?.linea).toBe("L2");
    expect(filaA?.pares).toBe(3);
    expect(filaA?.lote).toBeNull();
    expect(filaA?.detalle?.lineaResponsableTexto).toBe("L2");
    expect(filaA?.detalle?.inspeccion?.lineaTexto).toBeNull(); // "Test Insp" no es MBC Adorno 1/2/3
    expect(filaA?.detalle?.inspeccion?.inspectorTexto).toBe("TEST INSP");
    expect(filaA?.detalle?.inspeccion?.loteId).toBeNull();
    expect(filaA?.detalle?.inspeccion?.modeloTexto).toBe("TST97A");
    expect(filaA?.detalle?.notas).toBeNull();

    // Prohibido inventar lotes sintéticos (LOTE-<modelo>) o lista "N/A"
    const lotesSinteticosCount = await prisma.produccionLote.count({
      where: {
        OR: [{ lista: "N/A" }, { lote: { startsWith: "LOTE-TST" } }],
      },
    });
    expect(lotesSinteticosCount).toBe(0);

    // En /registro (con fecha pasada no acotada por finHoyUtc) debe exponerse lista y lote vacíos ("") y modeloTexto
    const inspRegSinLote = await prisma.inspeccionCabecera.create({
      data: {
        folio: `TEST-REG-SINLOTE-${Date.now()}`,
        loteId: null,
        modeloTexto: "TST01REG",
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAdornoId,
        lineaTexto: "L2",
        fechaInspeccion: new Date("2001-01-15T18:00:00.000Z"),
        estado: "RECHAZADO",
        procedencia: "LEGACY",
        creadoPor: tempInspectorId,
        detalles: {
          create: {
            defectoId: defExclL2.id,
            defDeptoId: deptoAcabadoId,
            paresDefectuosos: 2,
            esDeptoExterno: true,
            creadoPor: tempInspectorId,
          },
        },
      },
    });
    tempInspeccionesIds.push(inspRegSinLote.id);

    const registroRes = await inspeccionesService.getFilasInspeccion({
      periodo: "anio",
      anio: 2001,
      busqueda: "TST01REG",
      page: 1,
      limit: 10,
    });
    expect(registroRes.items.length).toBeGreaterThanOrEqual(1);
    const filaRegA = registroRes.items.find((r) => r.modelo === "TST01REG");
    expect(filaRegA?.lista).toBe("");
    expect(filaRegA?.lote).toBe("");
    expect(filaRegA?.modelo).toBe("TST01REG");
    expect(filaRegA?.defectoClave).not.toBe(9999);
    expect(filaRegA?.defectoNombre).not.toContain("9999");

    const filaB = histInsertados.find((h) => h.modelo === "TST97B");
    expect(filaB?.linea).toBeNull(); // Columna Linea vacía en TXT
    expect(filaB?.detalle?.lineaResponsableTexto).toBe("L1"); // Recuperado por exclusividad L1 de ACABADO
    expect(filaB?.detalle?.inspeccion?.lineaTexto).toBeNull(); // Captura ADORNO sin línea ("Test Insp")

    const filaC = histInsertados.find((h) => h.modelo === "TST97C");
    expect(filaC?.linea).toBeNull(); // Sin línea conserva null

    // C) Ejecución repetida #2 (idempotencia: 0 duplicados nuevos)
    const run2 = await adornoSyncService.sync({ filePath: txtPath, dryRun: false });
    if (run2.sincronizacionId) tempSyncIds.push(run2.sincronizacionId);
    expect(run2.estado).toBe("EXITOSO");
    expect(run2.nuevosPorInsertar).toBe(0);
    expect(run2.yaExistentesOmitidos).toBe(3);

    // =========================================================================
    // 4. AUDITORÍA DE INDICADORES (KPIs & DATOS G) CON DATOS ADORNO Y L1/L2
    // =========================================================================
    // Agregar además un defecto de ACABADO sin línea (histórico sin línea) y producción de prueba
    await prisma.produccionSemanalDepartamento.create({
      data: {
        anioIso: TEST_ANIO,
        semanaIso: TEST_SEMANA,
        yearWeek: TEST_ANIO * 100 + TEST_SEMANA,
        claveDeptoReporte: `ID:${deptoAcabadoId}`,
        departamentoId: deptoAcabadoId,
        produccionPares: 1000,
        devolucionesPares: 0,
        creadoPor: tempInspectorId,
      },
    });

    const loteRow = await prisma.produccionLote.findUniqueOrThrow({ where: { id: tempLoteId } });
    const inspSinLinea = await prisma.inspeccionCabecera.create({
      data: {
        folio: `TEST-SINLIN-${Date.now()}`,
        loteId: loteRow.id,
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAdornoId,
        lineaTexto: null,
        fechaInspeccion: d,
        estado: "RECHAZADO",
        procedencia: "LEGACY",
        creadoPor: tempInspectorId,
        detalles: {
          create: {
            defectoId: defCompartido.id,
            defDeptoId: deptoAcabadoId,
            paresDefectuosos: 7,
            esDeptoExterno: true,
            creadoPor: tempInspectorId,
          },
        },
      },
    });
    tempInspeccionesIds.push(inspSinLinea.id);

    const kpis = await kpisService.obtenerKpisSemana({
      anioIso: TEST_ANIO,
      semanaIso: TEST_SEMANA,
    });

    const fichaAcabadoGen = kpis.fichas.find(
      (f) => f.departamentoId === deptoAcabadoId && !f.esAcabadoPorLinea,
    );
    const fichaAcabadoL1 = kpis.fichas.find(
      (f) => f.departamentoId === deptoAcabadoId && f.lineaCodigo === "L1",
    );
    const fichaAcabadoL2 = kpis.fichas.find(
      (f) => f.departamentoId === deptoAcabadoId && f.lineaCodigo === "L2",
    );
    const fichaCorte = kpis.fichas.find((f) => f.departamentoId === deptoCorteId);

    // ACABADO L1 tiene 2 prs (filaB), L2 tiene 3 prs (filaA), General incluye L1 + L2 + sin línea (2 + 3 + 7 = 12)
    expect(fichaAcabadoL1?.kpis.defectosTotales).toBe(2);
    expect(fichaAcabadoL2?.kpis.defectosTotales).toBe(3);
    expect(fichaAcabadoGen?.kpis.defectosTotales).toBe(12);
    // CORTE incluye 4 prs de filaC (detectado en ADORNO)
    expect(fichaCorte?.kpis.defectosTotales).toBe(4);
    expect(fichaCorte?.eficienciaInspector.defectosEnOtrasAreas).toBe(4);

    // DATOS G: acumulado semanal conserva ACABADO = 12 (sin duplicación) y CORTE = 4
    const datosG = await acumuladoSemanalService.obtenerAcumuladoSemanal({
      usuarioId: tempAdminId,
      anioIso: TEST_ANIO,
      semanaIso: TEST_SEMANA,
    });
    const filaAcabadoDG = datosG.departamentos.find((f) => f.departamentoId === deptoAcabadoId);
    const filaCorteDG = datosG.departamentos.find((f) => f.departamentoId === deptoCorteId);
    expect(filaAcabadoDG?.defectosActual).toBe(12);
    expect(filaCorteDG?.defectosActual).toBe(4);
    expect(datosG.totales.defectosActual).toBe(16);
  });

  // =========================================================================
  // 5. EQUIVALENCIAS EXPLÍCITAS (SIN FUZZY) Y RECONCILIACIÓN ADO-1..N
  // =========================================================================
  test("ADORNO: aplica solo equivalencias aprobadas, nunca fuzzy, y reconcilia ADO-1..N sin duplicados ni sobrescritura", async () => {
    const TEST_ANIO_RECON = TEST_ANIO + 1;
    const semOp = validarYObtenerSemanaOperativa(TEST_ANIO_RECON, TEST_SEMANA);
    const d = semOp.inicioUtc;
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const yyyy = d.getUTCFullYear();
    const fechaTxt = ` ${dd} / ${mm} / ${yyyy} `;

    let def1818 = await prisma.defecto.findFirst({ where: { clave: 1818, eliminadoEn: null } });
    if (!def1818) {
      def1818 = await prisma.defecto.create({
        data: {
          clave: 1818,
          defecto: "Piel mal resanada o sin resanar",
          clasificacion: "MAYOR",
          departamentoId: deptoAdornoId,
          creadoPor: tempAdminId,
        },
      });
      tempDefectosIds.push(def1818.id);
    }
    const defectoCorteReal = await prisma.defecto.findFirstOrThrow({
      where: { departamentoId: deptoCorteId, activo: true, eliminadoEn: null },
      orderBy: { clave: "asc" },
    });
    const loteRecon = await prisma.produccionLote.create({
      data: {
        listaLote: `N/A-LOTE-TST98A`,
        lote: `LOTE-TST98A`,
        lista: "98",
        idProducto: "TST98A",
        modelo: "TST98A",
        cantidad: 0,
        horma: "H-ORIG-98",
        cliente: "LEGACY_ADORNO",
        creadoPor: tempAdminId,
      },
    });

    // 1) Equivalencias: aprobada=true resuelve, aprobada=false (Sin tiro) queda pendiente, texto parecido NO hace fuzzy
    const header = "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario";
    const equivTxtPath = path.join(tempDir, "Df_Ado_equiv_check.txt");
    fs.writeFileSync(
      equivTxtPath,
      [
        header,
        `\tADORNO\t${fechaTxt}\t\t\t\tTST98EQ1\t\tADORNO\t\tResanado mal o sin\t2\t\tInsp Equiv`,
        `\tADORNO\t${fechaTxt}\t\t\t\tTST98EQ2\t\tACABADO\t\tSin tiro\t3\t\tInsp Equiv`,
        `\tADORNO\t${fechaTxt}\t\t\t\tTST98EQ3\t\tADORNO\t\tResanado mall o sin\t1\t\tInsp Equiv`,
      ].join("\n"),
      "latin1",
    );

    const dryDefaultConConfirmadas = await adornoSyncService.sync({ filePath: equivTxtPath, dryRun: true });
    expect(dryDefaultConConfirmadas.resueltosPorEquivalencia).toBe(1); // Resanado mal o sin (aprobada)
    expect(dryDefaultConConfirmadas.omitidosPorRegla).toBe(1); // "Sin tiro" (#41 ACABADO) omitida por regla
    expect(dryDefaultConConfirmadas.noIdentificados).toBe(1); // solo typo (sin fuzzy)

    const reglaAprobada1818 = [
      {
        defDeptoOrigen: "ADORNO",
        defectoTextoOrigen: "Resanado mal o sin",
        claveCatalogo: 1818,
        certeza: "ALTA" as const,
        aprobada: true,
        nota: "Aprobada explícitamente en prueba",
      },
    ];

    const dryEquivConRegla = await adornoSyncService.sync({
      filePath: equivTxtPath,
      dryRun: true,
      equivalencias: reglaAprobada1818,
    });
    expect(dryEquivConRegla.resueltosPorEquivalencia).toBe(1);
    expect(dryEquivConRegla.noIdentificados).toBe(2); // "Arrugas" (no aprobada) + typo (sin fuzzy)

    // Si se desaprueba explícitamente, tampoco se resuelve
    const dryEquivSinAprobar = await adornoSyncService.sync({
      filePath: equivTxtPath,
      dryRun: true,
      equivalencias: [
        {
          defDeptoOrigen: "ADORNO",
          defectoTextoOrigen: "Resanado mal o sin",
          claveCatalogo: 1818,
          certeza: "ALTA",
          aprobada: false,
          nota: "Desaprobada en prueba",
        },
      ],
    });
    expect(dryEquivSinAprobar.resueltosPorEquivalencia).toBe(0);
    expect(dryEquivSinAprobar.noIdentificados).toBe(3);

    // 2) Sembrar 3 registros preexistentes estilo ADO-1..3 (sin historicoOrigenId en ADO-1, con clave!=9999 en ADO-2 y ADO-3)
    const cab1 = await prisma.inspeccionCabecera.create({
      data: {
        folio: `LEG-ADO1-${Date.now()}`,
        loteId: loteRecon.id,
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAdornoId,
        lineaTexto: "L1",
        horma: "HORMA-INTACTA-1",
        fechaInspeccion: d,
        estado: "RECHAZADO",
        procedencia: "LEGACY",
        notas: "Campo ajeno al TXT protegido #1",
        creadoPor: tempInspectorId,
      },
    });
    const cab2 = await prisma.inspeccionCabecera.create({
      data: {
        folio: `LEG-ADO2-${Date.now()}`,
        loteId: loteRecon.id,
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAdornoId,
        lineaTexto: "L1",
        horma: "HORMA-INTACTA-2",
        fechaInspeccion: d,
        estado: "RECHAZADO",
        procedencia: "LEGACY",
        notas: "Campo ajeno al TXT protegido #2",
        creadoPor: tempInspectorId,
      },
    });
    tempInspeccionesIds.push(cab1.id, cab2.id);

    const orig1 = await prisma.inspeccionHistoricaOrigen.create({
      data: {
        archivoOrigen: "Df_Ado.txt",
        anioOrigen: TEST_ANIO_RECON,
        noOriginal: "ADO-1",
        hashFila: "legacy-hash-ado-1",
        departamento: "ADORNO",
        fechaTexto: fechaTxt.trim(),
        fechaParseada: d,
        lista: "981",
        lote: "88001",
        linea: "L1",
        modelo: "TST98A",
        defDepto: "ADORNO",
        defectoClave: 9999,
        defectoNombre: "Resanado mal o sin",
        pares: 4,
        horma: "HORMA-INTACTA-1",
        usuarioTexto: "Insp 1",
      },
    });
    // Detalle legacy de ADO-1 inicialmente SIN historicoOrigenId y notas = defectoNombre (igual que Access)
    await prisma.inspeccionDetalle.create({
      data: {
        inspeccionId: cab1.id,
        defectoId: def1818!.id,
        defDeptoId: deptoAdornoId,
        paresDefectuosos: 4,
        esDeptoExterno: false,
        historicoOrigenId: null,
        notas: "Resanado mal o sin",
        creadoPor: tempInspectorId,
      },
    });

    const orig2 = await prisma.inspeccionHistoricaOrigen.create({
      data: {
        archivoOrigen: "Df_Ado.txt",
        anioOrigen: TEST_ANIO_RECON,
        noOriginal: "ADO-2",
        hashFila: "legacy-hash-ado-2",
        departamento: "ADORNO",
        fechaTexto: fechaTxt.trim(),
        fechaParseada: d,
        lista: "982",
        lote: "88002",
        linea: "L1",
        modelo: "TST98A",
        defDepto: "CORTE",
        defectoClave: defectoCorteReal.clave,
        defectoNombre: defectoCorteReal.defecto,
        pares: 2,
        horma: "HORMA-INTACTA-2",
        usuarioTexto: "Insp 2",
      },
    });
    await prisma.inspeccionDetalle.create({
      data: {
        inspeccionId: cab2.id,
        defectoId: defectoCorteReal.id,
        defDeptoId: deptoCorteId,
        paresDefectuosos: 2,
        esDeptoExterno: true,
        historicoOrigenId: orig2.id,
        notas: defectoCorteReal.defecto,
        creadoPor: tempInspectorId,
      },
    });

    const orig3 = await prisma.inspeccionHistoricaOrigen.create({
      data: {
        archivoOrigen: "Df_Ado.txt",
        anioOrigen: TEST_ANIO_RECON,
        noOriginal: "ADO-3",
        hashFila: "legacy-hash-ado-3",
        departamento: "ADORNO",
        fechaTexto: fechaTxt.trim(),
        fechaParseada: d,
        lista: "983",
        lote: "88003",
        linea: "L1",
        modelo: "TST98A",
        defDepto: "CORTE",
        defectoClave: defectoCorteReal.clave,
        defectoNombre: defectoCorteReal.defecto,
        pares: 2,
        horma: "HORMA-INTACTA-3",
        usuarioTexto: "Insp 3",
      },
    });
    const det3 = await prisma.inspeccionDetalle.create({
      data: {
        inspeccionId: cab2.id,
        defectoId: defectoCorteReal.id,
        defDeptoId: deptoCorteId,
        paresDefectuosos: 2,
        esDeptoExterno: true,
        historicoOrigenId: orig3.id,
        notas: "Nota detalle protegida ADO-3",
        creadoPor: tempInspectorId,
      },
    });

    const reconTxtPath = path.join(tempDir, "Df_Ado_recon.txt");
    const escribirTxtRecon = (pares3: number, pares4: number, linea4: string) => {
      fs.writeFileSync(
        reconTxtPath,
        [
          header,
          // ADO-1 (Txt sin línea -> debe resolver 1818 y conservar L1 heredada)
          `\tADORNO\t${fechaTxt}\t\t\t\tTST98A\t\tADORNO\t\tResanado mal o sin\t4\t\tInsp 1`,
          // ADO-2 (sin cambios respecto al TXT -> ya identificado -> NO se modifica)
          `\tADORNO\t${fechaTxt}\t\t\t\tTST98A\t\tCORTE\t\t${defectoCorteReal.defecto}\t2\t\tInsp 2`,
          // ADO-3 (pares editados en step posterior)
          `\tADORNO\t${fechaTxt}\t\t\t\tTST98A\t\tCORTE\t\t${defectoCorteReal.defecto}\t${pares3}\t\tInsp 3`,
          // Fila #4 nueva (para verificar hash de identidad estable ADO-H-...)
          `\tADORNO\t${fechaTxt}\t\t\t${linea4}\tTST98A\t\tCORTE\t\t${defectoCorteReal.defecto}\t${pares4}\t\tInsp 4`,
        ].join("\n"),
        "latin1",
      );
    };

    // Corrida 1: ADO-1 (9999 -> 1818) actualiza y vincula detalle; ADO-2 y ADO-3 intactos; fila #4 inserta
    escribirTxtRecon(2, 3, "L2");
    const recRun1 = await adornoSyncService.sync({
      filePath: reconTxtPath,
      dryRun: false,
      equivalencias: reglaAprobada1818,
    });
    if (recRun1.sincronizacionId) tempSyncIds.push(recRun1.sincronizacionId);
    expect(recRun1.nuevosPorInsertar).toBe(1);
    expect(recRun1.actualizadosPorCambio).toBe(1); // Solo ADO-1 (clave 9999 -> 1818)
    expect(recRun1.yaExistentesOmitidos).toBe(2); // ADO-2 y ADO-3 ya identificados sin cambios en TXT

    const orig1Despues = await prisma.inspeccionHistoricaOrigen.findUniqueOrThrow({
      where: { id: orig1.id },
      include: { detalle: true },
    });
    expect(orig1Despues.defectoClave).toBe(1818);
    expect(orig1Despues.linea).toBe("L1"); // Conserva línea heredada aunque TXT viniera vacío
    expect(orig1Despues.lista).toBe("981"); // No altera columnas legacy ajenas al TXT
    expect(orig1Despues.horma).toBe("HORMA-INTACTA-1");
    expect(orig1Despues.detalle?.historicoOrigenId).toBe(orig1.id);

    const cab2Despues1 = await prisma.inspeccionCabecera.findUniqueOrThrow({ where: { id: cab2.id } });
    expect(cab2Despues1.notas).toBe("Campo ajeno al TXT protegido #2");
    expect(cab2Despues1.horma).toBe("HORMA-INTACTA-2");

    // Corrida 2: Idempotencia total sin cambios
    const recRun2 = await adornoSyncService.sync({
      filePath: reconTxtPath,
      dryRun: false,
      equivalencias: reglaAprobada1818,
    });
    if (recRun2.sincronizacionId) tempSyncIds.push(recRun2.sincronizacionId);
    expect(recRun2.nuevosPorInsertar).toBe(0);
    expect(recRun2.actualizadosPorCambio).toBe(0);
    expect(recRun2.yaExistentesOmitidos).toBe(4);

    // Capturar noOriginal ADO-H-... de la fila #4 antes de editar pares y línea en el TXT
    const fila4Antes = await prisma.inspeccionHistoricaOrigen.findFirstOrThrow({
      where: {
        archivoOrigen: "Df_Ado.txt",
        anioOrigen: TEST_ANIO_RECON,
        usuarioTexto: "Insp 4",
      },
    });
    expect(fila4Antes.noOriginal?.startsWith("ADO-H-")).toBe(true);
    expect(fila4Antes.pares).toBe(3);
    expect(fila4Antes.linea).toBe("L2");

    // Corrida 3: Editar pares en ADO-3 (2 -> 5) y pares+línea en fila #4 (3/L2 -> 6/L1)
    escribirTxtRecon(5, 6, "L1");
    const recRun3 = await adornoSyncService.sync({
      filePath: reconTxtPath,
      dryRun: false,
      equivalencias: reglaAprobada1818,
    });
    if (recRun3.sincronizacionId) tempSyncIds.push(recRun3.sincronizacionId);
    expect(recRun3.nuevosPorInsertar).toBe(0); // Cero duplicados al editar pares/línea!
    expect(recRun3.actualizadosPorCambio).toBe(2);
    expect(recRun3.yaExistentesOmitidos).toBe(2);

    const totalReconRows = await prisma.inspeccionHistoricaOrigen.count({
      where: { archivoOrigen: "Df_Ado.txt", anioOrigen: TEST_ANIO_RECON },
    });
    expect(totalReconRows).toBe(4); // Exactamente 4 registros (ni 1 duplicado ni 1 perdido)

    const orig3Despues = await prisma.inspeccionHistoricaOrigen.findUniqueOrThrow({ where: { id: orig3.id } });
    const det3Despues = await prisma.inspeccionDetalle.findUniqueOrThrow({ where: { id: det3.id } });
    expect(orig3Despues.pares).toBe(5);
    expect(det3Despues.paresDefectuosos).toBe(5);
    expect(det3Despues.notas).toBe("Nota detalle protegida ADO-3"); // No sobrescribe campos no provenientes del TXT
    expect(orig3Despues.lote).toBe("88003");
    expect(orig3Despues.horma).toBe("HORMA-INTACTA-3");

    const fila4Despues = await prisma.inspeccionHistoricaOrigen.findUniqueOrThrow({
      where: { id: fila4Antes.id },
      include: { detalle: { include: { inspeccion: true } } },
    });
    expect(fila4Despues.noOriginal).toBe(fila4Antes.noOriginal);
    expect(fila4Despues.pares).toBe(6);
    expect(fila4Despues.linea).toBe("L1");
    expect(fila4Despues.detalle?.paresDefectuosos).toBe(6);
  });

  // =========================================================================
  // 6. PRUEBAS ESPECÍFICAS DEL EXTRACTOR TSV/CSV ROBUSTO (Df_Ado.txt)
  // =========================================================================
  test("Extractor ADORNO: comillas escapadas, comas, ñ/acentos, tabs embebidos, formato inválido, codificación y herencia L2 por depto", () => {
    // A) Decodificación BOM (UTF-8) y Windows-1252 (0xF1 'ñ', 0xF3 'ó', 0x93/0x94 comillas CP1252)
    const win1252Buf = Buffer.from("No\tDefecto\r\n1\tDescripción con \xF1 y acent\xF3s\r\n", "latin1");
    const decodedW1252 = decodificarContenidoAdorno(win1252Buf);
    expect(decodedW1252.encoding).toBe("windows-1252");
    expect(decodedW1252.contenido).toContain("Descripción con ñ y acentós");

    const utf8BomBuf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('No\tDefecto\n1\t"Descripción con ñ y acentos"\n', "utf8"),
    ]);
    const decodedBom = decodificarContenidoAdorno(utf8BomBuf);
    expect(decodedBom.encoding).toBe("utf8-bom");
    expect(decodedBom.hadBom).toBe(true);
    expect(decodedBom.contenido.startsWith("No\tDefecto")).toBe(true);

    // B) Parser RFC-4180 cubre los 12 casos mínimos del extractor
    const header = "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario";
    const tsvCasos = [
      header,
      // 1. Descripción exacta con comillas dobles internas ("Piel con falla zona ""A""")
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tCORTE\t\t"Piel con falla zona ""A"""\t9\t\tFernando Mendoza',
      // 2. Descripción con comas
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tACABADO\t\t"Mal corte, mal rebajado"\t2\t\tFernando Mendoza',
      // 3. Descripción con acentos y ñ (sin dañar) + campos entrecomillados (#6)
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tADORNO\t\t"Descripción con ñ y acentos"\t1\t\tFernando Mendoza',
      // 4. Campos entrecomillados simples y espacios adicionales (#5)
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tACABADO\t\t  "Suela dañada"  \t3\t\tFernando Mendoza',
      // 5. Campos vacíos + descripción con tabulaciones dentro de comillas (#4, #7)
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tMONTADO\t\t"Mal\tarmado\tcon tab"\t4\t\t',
      // 6. Fila con datos incompletos (#8: pares 0 y modelo vacío)
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t\t\tACABADO\t\t"Suela dañada"\t0\t\tFernando Mendoza',
      // 7. Registro con delimitador incorrecto (#9: punto y coma en vez de tabulador -> ERROR_FORMATO)
      'ADORNO;27/01/2026;4Q18RS;CORTE;Piel con falla;2;Fernando',
      // 8. Registro con codificación dañada (#10)
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tACABADO\t\tPiel daada\t2\t\tFernando Mendoza',
      // 9. Dos variantes de una misma descripción (#11) y ambigua (#12)
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tADORNO\t\t"  Resanado   mal o sin  "\t5\t\tFernando Mendoza',
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tPESPUNTE\t\tRemate chueco\t3\t\tFernando Mendoza',
      // 10. Exclusivo ACABADO L2 usado bajo DefDepto=ADORNO vs ACABADO sin línea en TXT
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tADORNO\t\tSucio de  pegamento\t6\t\tFernando Mendoza',
      '\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tACABADO\t\tSucio de  pegamento\t6\t\tFernando Mendoza',
    ].join("\r\n");

    const registros = parsearTsvAdorno(tsvCasos);
    expect(registros.length).toBe(13);
    // Caso 1: "Piel con falla zona ""A""" -> Piel con falla zona "A" y campos vecinos íntegros
    expect(registros[1]!.fields[10]).toBe('Piel con falla zona "A"');
    expect(registros[1]!.fields[6]).toBe("4Q18RS");
    expect(registros[1]!.fields[8]).toBe("CORTE");
    expect(registros[1]!.fields[11]).toBe("9");
    expect(registros[1]!.fields[13]).toBe("Fernando Mendoza");
    // Caso 2: comas
    expect(registros[2]!.fields[10]).toBe("Mal corte, mal rebajado");
    // Caso 3: ñ y acentos
    expect(registros[3]!.fields[10]).toBe("Descripción con ñ y acentos");
    // Caso 7: tabulación dentro de comillas no rompe columnas
    expect(registros[5]!.fields.length).toBe(14);
    expect(registros[5]!.fields[10]).toBe("Mal\tarmado\tcon tab");
    expect(registros[5]!.fields[11]).toBe("4");
    // Caso 9: delimitador erróneo detectado
    expect(registros[7]!.fields.length).toBe(1);

    // Probar extremo unclosed quote
    const conComillaAbierta = parsearTsvAdorno(`${header}\r\n\tADORNO\t 27 / 01 / 2026 \t\t\t\t4Q18RS\t\tCORTE\t\t"Texto sin cerrar\t1\t\tUser`);
    expect(conComillaAbierta[1]!.errorFormato).toBeDefined();

    // C) Prueba integrada de parseContent sobre catálogo realista (Piel con falla zona "A", ambigüedad, formato y no fabricación de L2 en ADORNO)
    const catalogoMini: CatalogoDefectoAdorno[] = [
      { id: 101, clave: 1113, defecto: 'Piel con falla zona "A"', departamentoId: deptoCorteId, lineaExclusiva: null, activo: true },
      { id: 102, clave: 1766, defecto: "Sucio de pegamento", departamentoId: deptoAcabadoId, lineaExclusiva: "L2", activo: true },
      { id: 103, clave: 1442, defecto: "Remate chueco", departamentoId: deptoAdornoId, lineaExclusiva: null, activo: true },
      { id: 104, clave: 1443, defecto: "Remate chueco", departamentoId: deptoAdornoId, lineaExclusiva: null, activo: true },
      { id: 105, clave: 1751, defecto: "Piel dañada", departamentoId: deptoAcabadoId, lineaExclusiva: null, activo: true },
    ];
    const deptoMapMini = new Map<string, number>([
      ["CORTE", deptoCorteId],
      ["ACABADO", deptoAcabadoId],
      ["ADORNO", deptoAdornoId],
      ["PESPUNTE", deptoAdornoId],
      ["MONTADO", deptoAdornoId],
    ]);

    const parsedMini = adornoSyncService.parseContent({
      contentLatin1: tsvCasos,
      deptoMap: deptoMapMini,
      indicePorNombre: construirIndiceDefectosAdorno(catalogoMini),
      indicePorClave: new Map(catalogoMini.map((c) => [c.clave, c])),
      equivalencias: [],
      adornoDeptoId: deptoAdornoId,
    });

    // Coincidencias exactas esperadas:
    // #1 Piel con falla zona "A" (1113), #8 Piel daada -> 1751 (solo normalización de daño), #11 y #12 Sucio de pegamento (1766)
    expect(parsedMini.coincidenciasExactas).toBe(4);
    expect(parsedMini.filasIncompletas).toBe(1);
    expect(parsedMini.filasConErrorFormato).toBe(1);
    expect(parsedMini.ambiguos).toBe(1); // "Remate chueco" coincide con 1442 y 1443
    expect(parsedMini.noIdentificados).toBe(5); // #2 comas, #3 ñ/acentos, #4 Suela dañada (sin clave en mini), #5 tabs, #9 Resanado sin aprobar

    const rowPielA = parsedMini.validRows.find((r) => r.defectoClave === 1113)!;
    expect(rowPielA).toBeDefined();
    expect(rowPielA.defectoNombreTxt).toBe('Piel con falla zona "A"');
    expect(rowPielA.modelo).toBe("4Q18RS");
    expect(rowPielA.pares).toBe(9);
    expect(rowPielA.usuarioTexto).toBe("FERNANDO MENDOZA");
    expect(rowPielA.fechaIso).toBe("2026-01-27");

    // #8 conserva texto original dañado ("Piel daada") sin destruirlo aunque normaliza para coincidir
    const rowDaada = parsedMini.validRows.find((r) => r.defectoClave === 1751)!;
    expect(rowDaada.defectoNombreTxt).toBe("Piel daada");

    // #11 (DefDepto=ADORNO) NO fabrica L2; #12 (DefDepto=ACABADO) SÍ hereda L2 en lineaResponsableTexto
    const rowsPeg = parsedMini.validRows.filter((r) => r.defectoClave === 1766);
    const pegAdorno = rowsPeg.find((r) => r.defDeptoTexto === "ADORNO")!;
    const pegAcabado = rowsPeg.find((r) => r.defDeptoTexto === "ACABADO")!;
    expect(pegAdorno.lineaResponsableTexto).toBeNull();
    expect(pegAdorno.lineaCapturaAdorno).toBeNull();
    expect(pegAcabado.lineaResponsableTexto).toBe("L2");
    expect(pegAcabado.lineaCapturaAdorno).toBeNull();

    // Los pendientes con espacios o comas conservan intacto defectoTexto original
    const pendComas = parsedMini.pendientes.find((p) => p.defectoTexto.includes("Mal corte"))!;
    expect(pendComas.defectoTexto).toBe("Mal corte, mal rebajado");
    const pendEspacios = parsedMini.pendientes.find((p) => p.defectoTexto.includes("Resanado"))!;
    expect(pendEspacios.defectoTexto).toBe("Resanado   mal o sin");

    // D) Verificar reglas confirmadas por el usuario y fallback multi-departamento a futuro sin pisar pendientes
    const idxOficial = construirIndiceEquivalenciasAdorno();
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ADORNO", defectoTexto: "Arrugas", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1817);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ADORNO", defectoTexto: "Mal conformado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1836);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "PESPUNTE", defectoTexto: "Mal armado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1441);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ADORNO", defectoTexto: "Rayador visible", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1429);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ACABADO", defectoTexto: "Rayador visible", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1429);
    // Fallback a futuro si mañana llega bajo otro depto (ej. MONTADO | Rayador visible)
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "MONTADO", defectoTexto: "Rayador visible", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1429);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ADORNO", defectoTexto: "Arrugas en chinela", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1544);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "AVÍOS", defectoTexto: "Injerto dañado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1606);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "PESPUNTE", defectoTexto: "Filos mal pintados", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1255);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "PESPUNTE", defectoTexto: "Forro dañado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1412);
    // Confirmaciones #41..#51
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ACABADO", defectoTexto: "Sin tiro", indiceEquivalencias: idxOficial })).toBeNull(); // #41 omitida
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "MONTADO", defectoTexto: "Bordos en punta", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1542);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ACABADO", defectoTexto: "Suela mal pintada", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1620);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "PESPUNTE", defectoTexto: "Remate chueco", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1443);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "MONTADO", defectoTexto: "Casco y contrafuerte mal activado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1501);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "MONTADO", defectoTexto: "Vivo viboreado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1439);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "PRELIMINARES", defectoTexto: "Mal deshebrados - Hebras de bordado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1318);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ACABADO", defectoTexto: "Forro dañado", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1107);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "ACABADO", defectoTexto: "Hebra de landis", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1811);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "KIT DE COMPLEMENTOS", defectoTexto: "Filos sin pintar", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1255);
    expect(buscarEquivalenciaExplicitaAdorno({ defDeptoTexto: "PRELIMINARES", defectoTexto: "Sin piedra / estoperol / cristales", indiceEquivalencias: idxOficial })?.claveCatalogo).toBe(1233);
    // Clave 9999 prohibida nunca se resuelve
    const idxCon9999 = construirIndiceDefectosAdorno([
      ...catalogoMini,
      { id: 999, clave: 9999, defecto: "Defecto histórico no catalogado", departamentoId: deptoCorteId, lineaExclusiva: null, activo: false },
    ]);
    expect(resolverDefectoAdorno({ defectoTexto: "Defecto histórico no catalogado", defDeptoId: deptoCorteId, indicePorNombre: idxCon9999 }).estado).toBe("NO_IDENTIFICADO");
  });

  test("Separación exclusiva ADORNO -> ACABADO: captura MBC Adorno 1/2/3 vs línea ACABADO, KPIs, /registro, inspectorTexto e idempotencia", async () => {
    const defAdornoReal = await prisma.defecto.findFirstOrThrow({
      where: { departamentoId: deptoAdornoId, activo: true, eliminadoEn: null, clave: { not: 9999 } },
      orderBy: { clave: "asc" },
    });
    const defAcabadoComp = await prisma.defecto.findUniqueOrThrow({ where: { id: defCompartido.id } });

    const ANIO_KPI = 2096;
    const SEM_KPI = 14;
    const semKpi = validarYObtenerSemanaOperativa(ANIO_KPI, SEM_KPI);
    const dk = semKpi.inicioUtc;
    const fechaKpiTxt = ` ${String(dk.getUTCDate()).padStart(2, "0")} / ${String(dk.getUTCMonth() + 1).padStart(2, "0")} / ${dk.getUTCFullYear()} `;
    const fechaRegTxt = " 15 / 01 / 2002 ";
    const fechaRegUtc = new Date("2002-01-15T18:00:00.000Z");

    const header = "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario";
    const dualTxtPath = path.join(tempDir, "Df_Ado_dual_kpi_reg.txt");
    const escribirDualTxt = (usuarioFila1: string) => {
      fs.writeFileSync(
        dualTxtPath,
        [
          header,
          // 1. MBC Adorno 1 (L1 ADORNO) -> ACABADO con Linea vacía (compartido) -> NO debe caer en ACABADO L1
          `\tADORNO\t${fechaKpiTxt}\t\t\t\tMODDUAL1\t\tACABADO\t\t${defAcabadoComp.defecto}\t5\t\t${usuarioFila1}`,
          // 2. MBC Adorno 1 (L1 ADORNO) -> ACABADO L2 -> debe ir a ACABADO L2, NO a L1
          `\tADORNO\t${fechaKpiTxt}\t\t\tL2\tMODDUAL1\t\tACABADO\t\t${defAcabadoComp.defecto}\t4\t\tMBC Adorno 1`,
          // 3. MBC Adorno 2 (L2 ADORNO) -> ACABADO L1 -> debe ir a ACABADO L1, NO a L2
          `\tADORNO\t${fechaKpiTxt}\t\t\tL1\tMODDUAL1\t\tACABADO\t\t${defAcabadoComp.defecto}\t6\t\tMBC Adorno 2`,
          // 4. MBC Adorno 3 (L3 ADORNO) -> ADORNO -> captura L3, NO línea responsable ACABADO
          `\tADORNO\t${fechaKpiTxt}\t\t\t\tMODDUAL1\t\tADORNO\t\t${defAdornoReal.defecto}\t3\t\tMBC Adorno 3`,
          // 5. Fernando Mendoza -> ACABADO sin línea -> captura null, responsable null (solo General)
          `\tADORNO\t${fechaKpiTxt}\t\t\t\tMODDUAL1\t\tACABADO\t\t${defAcabadoComp.defecto}\t7\t\tFernando Mendoza`,
          // Mismos casos en 2002-01-15 para probar /registro sin límite de fecha futura
          `\tADORNO\t${fechaRegTxt}\t\t\t\tMOD02DUAL\t\tACABADO\t\t${defAcabadoComp.defecto}\t5\t\t${usuarioFila1}`,
          `\tADORNO\t${fechaRegTxt}\t\t\tL2\tMOD02DUAL\t\tACABADO\t\t${defAcabadoComp.defecto}\t4\t\tMBC Adorno 1`,
          `\tADORNO\t${fechaRegTxt}\t\t\tL1\tMOD02DUAL\t\tACABADO\t\t${defAcabadoComp.defecto}\t6\t\tMBC Adorno 2`,
          `\tADORNO\t${fechaRegTxt}\t\t\t\tMOD02DUAL\t\tADORNO\t\t${defAdornoReal.defecto}\t3\t\tMBC Adorno 3`,
          `\tADORNO\t${fechaRegTxt}\t\t\t\tMOD02DUAL\t\tACABADO\t\t${defAcabadoComp.defecto}\t7\t\tFernando Mendoza`,
        ].join("\n"),
        "latin1",
      );
    };

    escribirDualTxt("MBC Adorno 1");
    const syncDual1 = await adornoSyncService.sync({ filePath: dualTxtPath, dryRun: false });
    if (syncDual1.sincronizacionId) tempSyncIds.push(syncDual1.sincronizacionId);
    expect(syncDual1.estado).toBe("EXITOSO");
    expect(syncDual1.nuevosPorInsertar).toBe(10);

    // Sembrar 1 captura WEB directa ACABADO->ACABADO (L1, 2 prs) y 1 Access-style ADORNO->ACABADO sin historicoOrigen (L1, 1 par)
    const cabWebAcabado = await prisma.inspeccionCabecera.create({
      data: {
        folio: `WEB-ACA-DUAL-${Date.now()}`,
        loteId: tempLoteId,
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAcabadoId,
        lineaTexto: "L1",
        fechaInspeccion: dk,
        estado: "RECHAZADO",
        procedencia: "WEB",
        creadoPor: tempInspectorId,
        detalles: {
          create: {
            defectoId: defAcabadoComp.id,
            defDeptoId: deptoAcabadoId,
            paresDefectuosos: 2,
            esDeptoExterno: false,
            creadoPor: tempInspectorId,
          },
        },
      },
    });
    const cabAccess2024Style = await prisma.inspeccionCabecera.create({
      data: {
        folio: `ACC-ADO-ACA-${Date.now()}`,
        loteId: tempLoteId,
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAdornoId,
        lineaTexto: "L1",
        fechaInspeccion: dk,
        estado: "RECHAZADO",
        procedencia: "LEGACY",
        creadoPor: tempInspectorId,
        detalles: {
          create: {
            defectoId: defAcabadoComp.id,
            defDeptoId: deptoAcabadoId,
            paresDefectuosos: 1,
            esDeptoExterno: true,
            creadoPor: tempInspectorId,
          },
        },
      },
    });
    const cabWebReg2002 = await prisma.inspeccionCabecera.create({
      data: {
        folio: `WEB-ACA-2002-${Date.now()}`,
        loteId: tempLoteId,
        inspectorId: tempInspectorId,
        departamentoAuditoriaId: deptoAcabadoId,
        lineaTexto: "L1",
        fechaInspeccion: fechaRegUtc,
        estado: "RECHAZADO",
        procedencia: "WEB",
        creadoPor: tempInspectorId,
        detalles: {
          create: {
            defectoId: defAcabadoComp.id,
            defDeptoId: deptoAcabadoId,
            paresDefectuosos: 2,
            esDeptoExterno: false,
            creadoPor: tempInspectorId,
          },
        },
      },
    });
    tempInspeccionesIds.push(cabWebAcabado.id, cabAccess2024Style.id, cabWebReg2002.id);

    // 1) Validar KPIs en ANIO_KPI/SEM_KPI:
    // ACABADO General = 5 + 4 + 6 + 7 + 2 + 1 = 25
    // ACABADO L1 = 6 (MBC Adorno 2 con Linea=L1) + 2 (WEB ACABADO) + 1 (Access sin historico) = 9 (NO suma los 5 de MBC Adorno 1 sin línea!)
    // ACABADO L2 = 4 (MBC Adorno 1 con Linea=L2)
    // ADORNO = solo General (3), sin fichas por línea
    const kpiDual = await kpisService.obtenerKpisSemana({ anioIso: ANIO_KPI, semanaIso: SEM_KPI });
    const fAcaGen = kpiDual.fichas.find((f) => f.departamentoId === deptoAcabadoId && !f.esAcabadoPorLinea);
    const fAcaL1 = kpiDual.fichas.find((f) => f.departamentoId === deptoAcabadoId && f.lineaCodigo === "L1");
    const fAcaL2 = kpiDual.fichas.find((f) => f.departamentoId === deptoAcabadoId && f.lineaCodigo === "L2");
    const fAdoFichas = kpiDual.fichas.filter((f) => f.departamentoId === deptoAdornoId);

    expect(fAcaGen?.kpis.defectosTotales).toBe(25);
    expect(fAcaGen?.eficienciaInspector.defectosEnOtrasAreas).toBe(23);
    expect(fAcaL1?.kpis.defectosTotales).toBe(9);
    expect(fAcaL2?.kpis.defectosTotales).toBe(4);
    expect(fAdoFichas.length).toBeLessThanOrEqual(1);
    if (fAdoFichas[0]) {
      expect(fAdoFichas[0].esAcabadoPorLinea).toBe(false);
    }

    // 2) Validar /registro (año 2002): usuario histórico real, línea responsable vs captura, y filtros L1/L2
    const regAll2002 = await inspeccionesService.getFilasInspeccion({
      periodo: "anio",
      anio: 2002,
      busqueda: "MOD02DUAL",
      page: 1,
      limit: 20,
    });
    expect(regAll2002.items.length).toBe(5);
    const rMbc1SinLin = regAll2002.items.find((r) => r.usuario === "MBC ADORNO 1" && r.paresDefectuosos === 5);
    const rMbc1L2 = regAll2002.items.find((r) => r.usuario === "MBC ADORNO 1" && r.paresDefectuosos === 4);
    const rMbc2L1 = regAll2002.items.find((r) => r.usuario === "MBC ADORNO 2" && r.paresDefectuosos === 6);
    const rMbc3Ado = regAll2002.items.find((r) => r.usuario === "MBC ADORNO 3" && r.paresDefectuosos === 3);
    const rFer = regAll2002.items.find((r) => r.usuario === "FERNANDO MENDOZA" && r.paresDefectuosos === 7);

    expect(rMbc1SinLin?.linea).toBe("");
    expect(rMbc1SinLin?.lineaCaptura).toBe("L1");
    expect(rMbc1L2?.linea).toBe("L2");
    expect(rMbc1L2?.lineaCaptura).toBe("L1");
    expect(rMbc2L1?.linea).toBe("L1");
    expect(rMbc2L1?.lineaCaptura).toBe("L2");
    expect(rMbc3Ado?.linea).toBe("L3"); // ADORNO -> ADORNO conserva línea captura L3
    expect(rFer?.linea).toBe("");

    // Filtro ACABADO + L2 en /registro incluye solo fila L2 de MBC Adorno 1 (4 prs)
    const regFiltroL2 = await inspeccionesService.getFilasInspeccion({
      periodo: "anio",
      anio: 2002,
      departamentoId: deptoAcabadoId,
      lineaTexto: "L2",
      page: 1,
      limit: 20,
    });
    expect(regFiltroL2.items.some((r) => r.id === rMbc1L2?.id)).toBe(true);
    expect(regFiltroL2.items.some((r) => r.id === rMbc2L1?.id)).toBe(false);
    expect(regFiltroL2.items.some((r) => r.id === rMbc1SinLin?.id)).toBe(false);

    // Filtro ACABADO + L1 en /registro incluye MBC Adorno 2 (L1) + WEB ACABADO (L1), excluye MBC Adorno 1 sin línea
    const regFiltroL1 = await inspeccionesService.getFilasInspeccion({
      periodo: "anio",
      anio: 2002,
      departamentoId: deptoAcabadoId,
      lineaTexto: "L1",
      page: 1,
      limit: 20,
    });
    expect(regFiltroL1.items.some((r) => r.id === rMbc2L1?.id)).toBe(true);
    expect(regFiltroL1.items.some((r) => r.folio === cabWebReg2002.folio)).toBe(true);
    expect(regFiltroL1.items.some((r) => r.id === rMbc1SinLin?.id)).toBe(false);

    const perL2 = await inspeccionesService.getPeriodosDisponibles({
      departamentoId: deptoAcabadoId,
      lineaTexto: "L2",
    });
    expect(perL2.anios.some((a) => a.anio === 2002)).toBe(true);

    // 3) Idempotencia y toUpdate al cambiar Usuario de fila #1 (MBC Adorno 1 -> MBC Adorno 3) sin afectar fila #2 hermana
    const syncDualIdem = await adornoSyncService.sync({ filePath: dualTxtPath, dryRun: false });
    if (syncDualIdem.sincronizacionId) tempSyncIds.push(syncDualIdem.sincronizacionId);
    expect(syncDualIdem.nuevosPorInsertar).toBe(0);
    expect(syncDualIdem.actualizadosPorCambio).toBe(0);
    expect(syncDualIdem.yaExistentesOmitidos).toBe(10);

    escribirDualTxt("MBC Adorno 3");
    const syncDualEdit = await adornoSyncService.sync({ filePath: dualTxtPath, dryRun: false });
    if (syncDualEdit.sincronizacionId) tempSyncIds.push(syncDualEdit.sincronizacionId);
    expect(syncDualEdit.actualizadosPorCambio).toBe(2); // fila 2096 y fila 2002 que cambiaron Usuario

    const regAfterEdit = await inspeccionesService.getFilasInspeccion({
      periodo: "anio",
      anio: 2002,
      busqueda: "MOD02DUAL",
      page: 1,
      limit: 20,
    });
    const rEdit1 = regAfterEdit.items.find((r) => r.paresDefectuosos === 5);
    const rHermana2 = regAfterEdit.items.find((r) => r.paresDefectuosos === 4);
    expect(rEdit1?.usuario).toBe("MBC ADORNO 3");
    expect(rEdit1?.lineaCaptura).toBe("L3");
    expect(rHermana2?.usuario).toBe("MBC ADORNO 1"); // Cabecera hermana intacta
    expect(rHermana2?.lineaCaptura).toBe("L1");
  });

  test("AdornoSyncSchedulerService: cron 02:10 AM, lock independiente, cutoff y recuperación", async () => {
    const scheduler = new AdornoSyncSchedulerService();

    expect(DEFAULT_ADORNO_CRON_EXPRESSION).toBe("10 2 * * *");
    expect(GLOBAL_ADORNO_LOCK_KEY).toBe("__WORKER_ADORNO_SYNC__");
    expect(scheduler.validateExpression(DEFAULT_ADORNO_CRON_EXPRESSION)).toBe(true);

    // 2026-12-15 02:15 AM America/Mexico_City = 08:15:00Z -> cutoff del mismo día 08:10:00Z
    const afterCutoff = new Date("2026-12-15T08:15:00.000Z");
    const cutoffSameDay = scheduler.getLastScheduledCutoffUtc(afterCutoff);
    expect(cutoffSameDay.toISOString()).toBe("2026-12-15T08:10:00.000Z");

    // 2026-12-15 02:05 AM America/Mexico_City = 08:05:00Z -> cutoff del día anterior 08:10:00Z
    const beforeCutoff = new Date("2026-12-15T08:05:00.000Z");
    const cutoffPrevDay = scheduler.getLastScheduledCutoffUtc(beforeCutoff);
    expect(cutoffPrevDay.toISOString()).toBe("2026-12-14T08:10:00.000Z");

    const init1 = await scheduler.initializeBackendScheduler({ runRecoveryOnStart: false });
    expect(init1.alreadyInitialized).toBe(false);
    const statusActive = scheduler.getStatus();
    expect(statusActive.schedulerInitialized).toBe(true);
    expect(statusActive.cronExpression).toBe("10 2 * * *");
    expect(statusActive.timeZone).toBe("America/Mexico_City");

    const init2 = await scheduler.initializeBackendScheduler({ runRecoveryOnStart: false });
    expect(init2.alreadyInitialized).toBe(true);

    // Simular ejecución EXITOSA posterior al cutoff de 2026-12-15 02:10 AM -> recuperación NO debe dispararse
    const controlOk = await prisma.controlSincronizacionLegacy.create({
      data: {
        ejecucionUuid: `test-adorno-sched-${Date.now()}`,
        archivo: ARCHIVO_ADORNO_TXT,
        departamento: "ADORNO",
        hashSha256Archivo: "test-scheduler-ok-hash",
        tamanoBytes: BigInt(0),
        fechaModificacionTxt: new Date("2026-12-15T08:10:00.000Z"),
        iniciadoEn: new Date("2026-12-15T08:11:00.000Z"),
        finalizadoEn: new Date("2026-12-15T08:11:02.000Z"),
        estado: "EXITOSO",
        registrosDetectados: 0,
        registrosInsertados: 0,
        registrosActualizados: 0,
        registrosOmitidos: 0,
        erroresCount: 0,
      },
    });
    tempSyncIds.push(controlOk.id);

    const recovery = await scheduler.checkAndRecoverMissedRun({
      referenceNow: afterCutoff,
    });
    expect(recovery.cutoffUtc.toISOString()).toBe("2026-12-15T08:10:00.000Z");
    expect(recovery.recoveryTriggered).toBe(false);

    const shutdown = await scheduler.gracefulShutdown(1000);
    expect(shutdown.waitedForActiveCycle).toBe(false);
    expect(shutdown.completedBeforeTimeout).toBe(true);
    expect(scheduler.getStatus().schedulerInitialized).toBe(false);
  });

  test("AdornoSyncSchedulerService: barrera contra Legacy, espera, recuperación, locks, huérfanos y gracefulShutdown", async () => {
    // Crear archivo TXT fixture vacío (solo encabezado) en tmpdir para no tocar archivos reales
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "adorno-sched-"));
    const emptyTxtPath = path.join(tmpDir, "Df_Ado_empty.txt");
    fs.writeFileSync(
      emptyTxtPath,
      "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario\r\n",
      "utf8"
    );

    const legacyOwner = "test-legacy-owner-" + Date.now();
    const otherAdornoOwner = "test-other-adorno-owner-" + Date.now();

    try {
      // Asegurar que no haya filas EXITOSO recientes de Df_Ado.txt que oculten la recuperación
      await prisma.controlSincronizacionLegacy.updateMany({
        where: { archivo: ARCHIVO_ADORNO_TXT, estado: "EXITOSO" },
        data: { estado: "FALLIDO" },
      });

      // 1. Legacy activo a las 02:10 -> ADORNO espera y programa un único sondeo
      const scheduler1 = new AdornoSyncSchedulerService();
      const acquiredLegacy = await legacySyncLockService.acquireLock(
        GLOBAL_WORKER_LOCK_KEY,
        legacyOwner,
        60_000
      );
      expect(acquiredLegacy).toBe(true);

      const resWait = await scheduler1.runCycle("CRON_SCHEDULED", {
        filePath: emptyTxtPath,
        dryRun: true,
        legacyPollIntervalMs: 5000,
      });
      expect(resWait.skipped).toBe(true);
      expect(resWait.skipReason).toBe("LEGACY_SYNC_ACTIVE");
      expect(scheduler1.getStatus().waitLegacyAttemptCount).toBe(1);
      expect(scheduler1.getStatus().nextLegacyPollAtUtc).not.toBeNull();

      // 2. Legacy termina exitosamente -> ADORNO comienza
      await legacySyncLockService.releaseLock(GLOBAL_WORKER_LOCK_KEY, legacyOwner);
      const legOk = await prisma.controlSincronizacionLegacy.create({
        data: {
          ejecucionUuid: `test-leg-ok-${Date.now()}`,
          archivo: "Defectos_Montado.txt",
          departamento: "MONTADO",
          hashSha256Archivo: "h1",
          tamanoBytes: BigInt(10),
          fechaModificacionTxt: new Date(),
          estado: "EXITOSO",
        },
      });
      tempSyncIds.push(legOk.id);

      const resAfterOk = await scheduler1.runCycle("WAIT_AFTER_LEGACY", {
        filePath: emptyTxtPath,
        dryRun: true,
      });
      expect(resAfterOk.skipped).toBe(false);
      expect(resAfterOk.result?.estado).toBe("SIMULADO");
      expect(scheduler1.getStatus().waitLegacyAttemptCount).toBe(0);
      await scheduler1.gracefulShutdown(500);

      // 3. Legacy termina con errores (FALLIDO) y libera lock -> ADORNO comienza igualmente
      const scheduler3 = new AdornoSyncSchedulerService();
      const legFail = await prisma.controlSincronizacionLegacy.create({
        data: {
          ejecucionUuid: `test-leg-fail-${Date.now()}`,
          archivo: "Defectos_corte.txt",
          departamento: "CORTE",
          hashSha256Archivo: "h2",
          tamanoBytes: BigInt(10),
          fechaModificacionTxt: new Date(),
          estado: "FALLIDO",
        },
      });
      tempSyncIds.push(legFail.id);

      const resAfterFail = await scheduler3.runCycle("CRON_SCHEDULED", {
        filePath: emptyTxtPath,
        dryRun: true,
      });
      expect(resAfterFail.skipped).toBe(false);
      expect(resAfterFail.result?.estado).toBe("SIMULADO");
      await scheduler3.gracefulShutdown(500);

      // 4. Reinicio del backend con Legacy activo -> no hay recuperación concurrente
      const scheduler4 = new AdornoSyncSchedulerService();
      await legacySyncLockService.acquireLock(GLOBAL_WORKER_LOCK_KEY, legacyOwner, 60_000);
      const recWhileLegacy = await scheduler4.checkAndRecoverMissedRun({
        filePath: emptyTxtPath,
        dryRun: true,
        legacyPollIntervalMs: 5000,
      });
      expect(recWhileLegacy.recoveryTriggered).toBe(false);
      expect(recWhileLegacy.cycleOutcome?.skipReason).toBe("LEGACY_SYNC_ACTIVE");
      expect(scheduler4.getStatus().nextLegacyPollAtUtc).not.toBeNull();
      await scheduler4.gracefulShutdown(500);
      await legacySyncLockService.releaseLock(GLOBAL_WORKER_LOCK_KEY, legacyOwner);

      // 5. Dos eventos de recuperación simultáneos -> no duplican la sincronización
      const scheduler5 = new AdornoSyncSchedulerService();
      const origSync5 = adornoSyncService.sync.bind(adornoSyncService);
      let syncCalls5 = 0;
      (adornoSyncService as any).sync = async (opts: any) => {
        syncCalls5++;
        await new Promise((r) => setTimeout(r, 80));
        return origSync5(opts);
      };
      try {
        const [recA, recB] = await Promise.all([
          scheduler5.checkAndRecoverMissedRun({ filePath: emptyTxtPath, dryRun: true }),
          scheduler5.checkAndRecoverMissedRun({ filePath: emptyTxtPath, dryRun: true }),
        ]);
        expect(syncCalls5).toBe(1);
        const triggeredCount = [recA, recB].filter((r) => r.recoveryTriggered).length;
        expect(triggeredCount).toBe(1);
      } finally {
        (adornoSyncService as any).sync = origSync5;
        await scheduler5.gracefulShutdown(500);
      }

      // 6. Reintento pendiente y nuevo evento cron -> no generan dos ejecuciones (cancela timer previo)
      const scheduler6 = new AdornoSyncSchedulerService();
      scheduler6.scheduleRetry(60_000, { filePath: emptyTxtPath, dryRun: true });
      expect(scheduler6.getStatus().nextRetryAtUtc).not.toBeNull();
      const cronRes6 = await scheduler6.runCycle("CRON_SCHEDULED", {
        filePath: emptyTxtPath,
        dryRun: true,
      });
      expect(cronRes6.skipped).toBe(false);
      expect(scheduler6.getStatus().nextRetryAtUtc).toBeNull();
      expect(scheduler6.getStatus().retryAttemptCount).toBe(0);
      await scheduler6.gracefulShutdown(500);

      // 7. Lock perteneciente a otra instancia -> no se libera
      const acquiredOther = await legacySyncLockService.acquireLock(
        GLOBAL_ADORNO_LOCK_KEY,
        otherAdornoOwner,
        60_000
      );
      expect(acquiredOther).toBe(true);
      const releasedWrongOwner = await legacySyncLockService.releaseLock(
        GLOBAL_ADORNO_LOCK_KEY,
        "uuid-ajeno-invalido"
      );
      expect(releasedWrongOwner).toBe(false);
      const lockStateAfterWrong = await legacySyncLockService.getLockState(GLOBAL_ADORNO_LOCK_KEY);
      expect(lockStateAfterWrong?.propietarioUuid).toBe(otherAdornoOwner);

      // 8. Ejecución huérfana se recupera sin afectar una ejecución vigente
      const enProcesoRow = await prisma.controlSincronizacionLegacy.create({
        data: {
          ejecucionUuid: `test-adorno-en-proc-${Date.now()}`,
          archivo: ARCHIVO_ADORNO_TXT,
          departamento: "ADORNO",
          hashSha256Archivo: "h-proc",
          tamanoBytes: BigInt(0),
          fechaModificacionTxt: new Date(),
          iniciadoEn: new Date(Date.now() - 15 * 60 * 1000),
          estado: "EN_PROCESO",
        },
      });
      tempSyncIds.push(enProcesoRow.id);

      // Con lock ajeno vigente, NO debe limpiar ni marcar como FALLIDO
      const scheduler8 = new AdornoSyncSchedulerService();
      const cleanedLocked = await scheduler8.cleanupOrphanedAdornoExecutions(new Date(), 60_000);
      expect(cleanedLocked).toBe(0);
      const stillRunning = await prisma.controlSincronizacionLegacy.findUnique({
        where: { id: enProcesoRow.id },
      });
      expect(stillRunning?.estado).toBe("EN_PROCESO");

      // Sin lock vigente, SÍ limpia la huérfana a FALLIDO
      await legacySyncLockService.releaseLock(GLOBAL_ADORNO_LOCK_KEY, otherAdornoOwner);
      const cleanedOrphan = await scheduler8.cleanupOrphanedAdornoExecutions(new Date(), 60_000);
      expect(cleanedOrphan).toBeGreaterThanOrEqual(1);
      const markedFailed = await prisma.controlSincronizacionLegacy.findUnique({
        where: { id: enProcesoRow.id },
      });
      expect(markedFailed?.estado).toBe("FALLIDO");
      await scheduler8.gracefulShutdown(500);

      // 9. Graceful shutdown y timeout -> libera solo lock propio, no deja estados falsos ni timers
      const scheduler9 = new AdornoSyncSchedulerService();
      const origSync9 = adornoSyncService.sync.bind(adornoSyncService);
      let resolveSlowSync: (() => void) | null = null;
      (adornoSyncService as any).sync = async () => {
        await new Promise<void>((r) => {
          resolveSlowSync = r;
        });
        return {
          archivo: ARCHIVO_ADORNO_TXT,
          dryRun: true,
          estado: "SIMULADO",
          totalLineasLeidas: 0,
          coincidenciasExactas: 0,
          resueltosPorEquivalencia: 0,
          omitidosPorRegla: 0,
          ambiguos: 0,
          noIdentificados: 0,
          filasIncompletas: 0,
          filasConErrorFormato: 0,
          nuevosPorInsertar: 0,
          yaExistentesOmitidos: 0,
          actualizadosPorCambio: 0,
          pendientes: [],
          resumenPendientesAgrupado: [],
        };
      };

      const slowCyclePromise = scheduler9.runCycle("CRON_SCHEDULED", {
        filePath: emptyTxtPath,
        dryRun: true,
      });
      await new Promise((r) => setTimeout(r, 30));

      const shutdownTimedOut = await scheduler9.gracefulShutdown(50);
      expect(shutdownTimedOut.waitedForActiveCycle).toBe(true);
      expect(shutdownTimedOut.completedBeforeTimeout).toBe(false);
      expect(shutdownTimedOut.interruptedOwnerUuid).not.toBeNull();

      // El lock global NO se libera anticipadamente mientras sync sigue activo
      const lockAfterTimeout = await legacySyncLockService.getLockState(GLOBAL_ADORNO_LOCK_KEY);
      expect(lockAfterTimeout?.propietarioUuid).toBe(shutdownTimedOut.interruptedOwnerUuid);

      // Una instancia nueva NO puede iniciar ADORNO mientras la anterior siga trabajando
      const newInstance = new AdornoSyncSchedulerService();
      const blockedByPrev = await newInstance.runCycle("CRON_SCHEDULED", {
        filePath: emptyTxtPath,
        dryRun: true,
      });
      expect(blockedByPrev.skipped).toBe(true);
      expect(blockedByPrev.skipReason).toBe("GLOBAL_LOCK_HELD");
      await newInstance.gracefulShutdown(100);

      // Nueva solicitud sobre la instancia en apagado también se rechaza
      const rejectedAfterShutdown = await scheduler9.runCycle("CRON_SCHEDULED", {
        filePath: emptyTxtPath,
        dryRun: true,
      });
      expect(rejectedAfterShutdown.skipped).toBe(true);
      expect(rejectedAfterShutdown.skipReason).toBe("SHUTTING_DOWN");

      // Desbloquear la promesa mock: al concluir realmente, su finally libera su propio lock
      (resolveSlowSync as (() => void) | null)?.();
      await slowCyclePromise;
      const lockAfterFinish = await legacySyncLockService.getLockState(GLOBAL_ADORNO_LOCK_KEY);
      expect(lockAfterFinish?.propietarioUuid).toBeNull();

      (adornoSyncService as any).sync = origSync9;
    } finally {
      await legacySyncLockService.releaseLock(GLOBAL_WORKER_LOCK_KEY, legacyOwner).catch(() => {});
      await legacySyncLockService.releaseLock(GLOBAL_ADORNO_LOCK_KEY, otherAdornoOwner).catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("AdornoSyncService: cancelación segura con shouldAbort hace rollback total y libera lock propio", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "adorno-abort-"));
    const txtPath = path.join(tmpDir, "Df_Ado_abort.txt");
    const defAcabadoSeed = await prisma.defecto.findFirst({
      where: { eliminadoEn: null, departamento: { codigo: "ACABADO" } },
      select: { defecto: true },
    });
    expect(defAcabadoSeed).not.toBeNull();

    // 2 filas reales con modelo sintético único MODABORT99
    fs.writeFileSync(
      txtPath,
      [
        "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario",
        `\tADORNO\t 08 / 12 / 2026 \t\t\tL1\tMODABORT99\t\tACABADO\t\t${defAcabadoSeed!.defecto}\t2\t\tMBC Adorno 1`,
        `\tADORNO\t 08 / 12 / 2026 \t\t\tL2\tMODABORT99\t\tACABADO\t\t${defAcabadoSeed!.defecto}\t1\t\tMBC Adorno 2`,
      ].join("\r\n"),
      "utf8"
    );

    try {
      // Disparar shouldAbort durante la 2da fila dentro de la transacción (después de insertar la 1ra en tx)
      let abortChecks = 0;
      const resAbort = await adornoSyncService.sync({
        filePath: txtPath,
        dryRun: false,
        shouldAbort: () => {
          abortChecks++;
          return abortChecks >= 6 ? "CANCEL_TEST_ABORT" : false;
        },
      });

      if (resAbort.sincronizacionId) tempSyncIds.push(resAbort.sincronizacionId);
      expect(resAbort.estado).toBe("FALLIDO");
      expect(resAbort.mensajeError).toContain("CANCELACION_SEGURA_ADORNO");

      // Verificar rollback total: cero filas persistidas para MODABORT99
      const persisted = await prisma.inspeccionHistoricaOrigen.count({
        where: { archivoOrigen: ARCHIVO_ADORNO_TXT, modelo: "MODABORT99" },
      });
      expect(persisted).toBe(0);

      // El lock de archivo quedó liberado tras la cancelación
      const fileLock = await legacySyncLockService.getLockState(ARCHIVO_ADORNO_TXT);
      expect(fileLock?.propietarioUuid ?? null).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("AdornoSyncService: normalización de usuarios a MAYÚSCULAS, Fernando Mendoza, noOriginal intacto, descripcion NULL e idempotencia", async () => {
    expect(normalizarUsuarioAdorno("  MBC Adorno 1  ")).toBe("MBC ADORNO 1");
    expect(normalizarUsuarioAdorno("MBC Adorno 2")).toBe("MBC ADORNO 2");
    expect(normalizarUsuarioAdorno("MBC Adorno 3")).toBe("MBC ADORNO 3");
    expect(normalizarUsuarioAdorno("  Fernando Mendoza ")).toBe("FERNANDO MENDOZA");
    expect(normalizarUsuarioAdorno("José   Álvarez Peña")).toBe("JOSÉ ÁLVAREZ PEÑA");

    const defAcabadoSeed = await prisma.defecto.findFirst({
      where: { eliminadoEn: null, departamento: { codigo: "ACABADO" } },
      select: { id: true, defecto: true, clave: true, departamentoId: true },
    });
    expect(defAcabadoSeed).not.toBeNull();
    const deptoAdorno = await prisma.departamento.findFirst({ where: { codigo: "ADORNO" } });
    expect(deptoAdorno).not.toBeNull();

    // Crear temporalmente usuario "Fernando Mendoza" en calidad_mbc_test para verificar asociación por inspectorId
    const rolAny = await prisma.rol.findFirst({ select: { id: true } });
    expect(rolAny).not.toBeNull();
    const ferUser = await prisma.usuario.create({
      data: {
        usuario: `fernando.mendoza.${Date.now()}`,
        nombre: "Fernando Mendoza",
        passwordHash: "test-hash",
        rolId: rolAny!.id,
      },
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "adorno-usr-"));
    const txtPath = path.join(tmpDir, "Df_Ado_usr.txt");

    try {
      // Construir TXT con usuarios mixtos y con columna Descripcion no vacía (debe quedar NULL)
      fs.writeFileSync(
        txtPath,
        [
          "No\tDepartamento\tFecha\tLista\tLote\tLinea\tModelo\tDescripcion\tDefDepto\tId\tDefecto\tPrs\tHorma\tUsuario",
          `\tADORNO\t 08 / 12 / 2026 \t\t\tL1\tMODUSR01\tBOTA DESC NO USADA\tACABADO\t\t${defAcabadoSeed!.defecto}\t2\t\tMBC Adorno 1`,
          `\tADORNO\t 08 / 12 / 2026 \t\t\tL2\tMODUSR01\tBOTA DESC NO USADA\tACABADO\t\t${defAcabadoSeed!.defecto}\t1\t\tMBC Adorno 2`,
          `\tADORNO\t 08 / 12 / 2026 \t\t\tL1\tMODUSR01\tBOTA DESC NO USADA\tACABADO\t\t${defAcabadoSeed!.defecto}\t1\t\tMBC Adorno 3`,
          `\tADORNO\t 08 / 12 / 2026 \t\t\t\tMODUSR01\tBOTA DESC NO USADA\tACABADO\t\t${defAcabadoSeed!.defecto}\t3\t\tFernando Mendoza`,
        ].join("\r\n"),
        "utf8"
      );

      // Primera sincronización para obtener las filas y simular estado previo en minúsculas en BD
      const syncInit = await adornoSyncService.sync({ filePath: txtPath, dryRun: false });
      if (syncInit.sincronizacionId) tempSyncIds.push(syncInit.sincronizacionId);
      expect(syncInit.estado).toBe("EXITOSO");
      expect(syncInit.nuevosPorInsertar).toBe(4);

      const origensAfter1 = await prisma.inspeccionHistoricaOrigen.findMany({
        where: { archivoOrigen: ARCHIVO_ADORNO_TXT, modelo: "MODUSR01" },
        include: { detalle: { include: { inspeccion: true } } },
        orderBy: { id: "asc" },
      });
      expect(origensAfter1.length).toBe(4);

      // Verificar normalización a MAYÚSCULAS, descripcion NULL, líneas y asociación Fernando Mendoza
      for (const o of origensAfter1) {
        expect(o.descripcion).toBeNull();
        expect(o.usuarioTexto).toBe(o.usuarioTexto!.toUpperCase());
        expect(o.detalle?.inspeccion.inspectorTexto).toBe(o.usuarioTexto);
      }
      const oFer = origensAfter1.find((o) => o.usuarioTexto === "FERNANDO MENDOZA")!;
      expect(oFer).toBeDefined();
      expect(oFer.detalle?.inspeccion.inspectorId).toBe(ferUser.id);
      expect(oFer.detalle?.inspeccion.lineaTexto).toBeNull(); // Sin línea asignada

      const oMbc1 = origensAfter1.find((o) => o.usuarioTexto === "MBC ADORNO 1")!;
      const oMbc2 = origensAfter1.find((o) => o.usuarioTexto === "MBC ADORNO 2")!;
      const oMbc3 = origensAfter1.find((o) => o.usuarioTexto === "MBC ADORNO 3")!;
      expect(oMbc1.detalle?.inspeccion.lineaTexto).toBe("L1");
      expect(oMbc2.detalle?.inspeccion.lineaTexto).toBe("L2");
      expect(oMbc3.detalle?.inspeccion.lineaTexto).toBe("L3");

      // Guardar noOriginal originales para comprobar que NO cambian al actualizar en sitio desde minúsculas
      const noOriginalsAntes = new Map(origensAfter1.map((o) => [o.id, o.noOriginal]));

      // Simular registros históricos ya importados previamente con usuarioTexto en minúsculas SIN cambiar hashFila
      await prisma.inspeccionHistoricaOrigen.update({
        where: { id: oMbc1.id },
        data: { usuarioTexto: "MBC Adorno 1" },
      });
      await prisma.inspeccionHistoricaOrigen.update({
        where: { id: oFer.id },
        data: { usuarioTexto: "Fernando Mendoza" },
      });

      // Primera sincronización tras simular registros existentes: debe actualizar en sitio sin duplicar
      const syncEnrich = await adornoSyncService.sync({ filePath: txtPath, dryRun: false });
      if (syncEnrich.sincronizacionId) tempSyncIds.push(syncEnrich.sincronizacionId);
      expect(syncEnrich.estado).toBe("EXITOSO");
      expect(syncEnrich.nuevosPorInsertar).toBe(0);
      expect(syncEnrich.actualizadosPorCambio).toBe(2);
      expect(syncEnrich.yaExistentesOmitidos).toBe(2);

      const origensAfterEnrich = await prisma.inspeccionHistoricaOrigen.findMany({
        where: { archivoOrigen: ARCHIVO_ADORNO_TXT, modelo: "MODUSR01" },
      });
      expect(origensAfterEnrich.length).toBe(4); // Cero duplicados
      for (const o of origensAfterEnrich) {
        expect(o.noOriginal).toBe(noOriginalsAntes.get(o.id)!); // Cero cambios en noOriginal
        expect(o.descripcion).toBeNull();
      }

      // Verificar auditoría en historico_modificaciones_legacy
      const mods = await prisma.historicoModificacionLegacy.findMany({
        where: { sincronizacionId: syncEnrich.sincronizacionId! },
      });
      expect(mods.length).toBe(2);
      const modFer = mods.find((m) => m.historicoOrigenId === oFer.id)!;
      expect((modFer.valoresAnteriores as any).usuarioTexto).toBe("Fernando Mendoza");
      expect((modFer.valoresNuevos as any).usuarioTexto).toBe("FERNANDO MENDOZA");

      // Segunda sincronización consecutiva: cero inserciones y cero actualizaciones
      const syncIdem2 = await adornoSyncService.sync({ filePath: txtPath, dryRun: false });
      if (syncIdem2.sincronizacionId) tempSyncIds.push(syncIdem2.sincronizacionId);
      expect(syncIdem2.estado).toBe("EXITOSO");
      expect(syncIdem2.nuevosPorInsertar).toBe(0);
      expect(syncIdem2.actualizadosPorCambio).toBe(0);
      expect(syncIdem2.yaExistentesOmitidos).toBe(4);
    } finally {
      // Limpiar usuario y cabeceras/detalles/origen creados para MODUSR01
      const origsToClean = await prisma.inspeccionHistoricaOrigen.findMany({
        where: { archivoOrigen: ARCHIVO_ADORNO_TXT, modelo: "MODUSR01" },
        select: { id: true, detalle: { select: { id: true, inspeccionId: true } } },
      });
      const cabIds = Array.from(
        new Set(origsToClean.map((o) => o.detalle?.inspeccionId).filter((v): v is number => Boolean(v)))
      );
      const detIds = origsToClean.map((o) => o.detalle?.id).filter((v): v is number => Boolean(v));
      const origIds = origsToClean.map((o) => o.id);
      if (detIds.length > 0) await prisma.inspeccionDetalle.deleteMany({ where: { id: { in: detIds } } });
      if (origIds.length > 0) {
        await prisma.historicoModificacionLegacy.deleteMany({ where: { historicoOrigenId: { in: origIds } } });
        await prisma.inspeccionHistoricaOrigen.deleteMany({ where: { id: { in: origIds } } });
      }
      if (cabIds.length > 0) await prisma.inspeccionCabecera.deleteMany({ where: { id: { in: cabIds } } });
      await prisma.usuario.delete({ where: { id: ferUser.id } }).catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
