import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import type { Server } from "http";
import { createApp } from "../src/app";
import { prisma } from "../src/config/database";
import { securityService } from "../src/modules/auth/services/security.service";
import { getRangoSemanaIsoUtc } from "../src/utils/timezone";
import { desplazarSemanaOperativa } from "../src/modules/datos-g/services";

describe("Módulo DATOS G — Pruebas E2E Backend (SUPER_ADMIN, Cálculos, Top 3 y Metas Anuales)", () => {
  let appServer: Server;
  let baseUrl: string;

  const TEST_ANIO = 2098;
  const TEST_ANIO_SIGUIENTE = 2099;
  const SEM_INCOMPLETA = 8; // S-2: con defectos, sin producción
  const SEM_ANTERIOR = 9; // S-1
  const SEM_ACTUAL = 10; // S

  let superAdminToken = "";
  let adminToken = "";
  let coordToken = "";
  let viewerToken = "";
  let inspectorToken = "";

  const tempUsersIds: number[] = [];
  let tempLoteId = 0;
  const tempInspeccionesIds: number[] = [];
  let defectosCorte: Array<{ id: number; clave: number; defecto: string }> = [];

  async function crearUsuarioConToken(rolCodigo: string, sufijo: string) {
    const rol = await prisma.rol.findUnique({ where: { codigo: rolCodigo } });
    if (!rol) throw new Error(`Rol ${rolCodigo} no encontrado`);

    const user = await prisma.usuario.create({
      data: {
        usuario: `test_dg_${sufijo}_${Date.now()}`,
        nombre: `Test DatosG ${rolCodigo}`,
        passwordHash: "hash_dummy_test",
        rolId: rol.id,
      },
    });
    tempUsersIds.push(user.id);

    const sesion = await prisma.sesion.create({
      data: {
        usuarioId: user.id,
        refreshTokenHash: `hash_dg_${sufijo}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        fechaExpiracion: new Date(Date.now() + 3600_000),
      },
    });

    const token = securityService.generateAccessToken({
      usuarioId: user.id,
      usuario: user.usuario,
      nombre: user.nombre,
      rolId: rol.id,
      rolCodigo: rol.codigo,
      sesionId: sesion.id,
    });

    return { user, token };
  }

  beforeAll(async () => {
    const dbUrl = (process.env.DATABASE_URL || "").trim();
    if (!dbUrl) {
      throw new Error("Seguridad: DATABASE_URL no está definida.");
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(dbUrl);
    } catch {
      throw new Error("Seguridad: DATABASE_URL tiene un formato ambiguo o inválido.");
    }

    const host = parsedUrl.hostname.toLowerCase();
    const dbName = parsedUrl.pathname.replace(/^\/+/, "");
    const hostsLocales = new Set(["localhost", "127.0.0.1", "::1"]);
    const protocolosValidos = new Set(["mysql:", "mariadb:"]);

    if (!protocolosValidos.has(parsedUrl.protocol)) {
      throw new Error(`Seguridad: protocolo no permitido (${parsedUrl.protocol}).`);
    }
    if (!hostsLocales.has(host)) {
      throw new Error(
        `Seguridad: el host de pruebas debe ser local (localhost/127.0.0.1). Detectado: "${host}".`
      );
    }
    if (!dbName || dbName.includes("/") || dbName.includes("?")) {
      throw new Error(`Seguridad: nombre de base de datos ambiguo ("${dbName}").`);
    }
    if (!dbName.toLowerCase().endsWith("_test") && dbName.toLowerCase() !== "calidad_mbc_test") {
      throw new Error(
        `Seguridad: esta suite E2E exige una base exclusiva de pruebas (*_test o calidad_mbc_test). BD detectada: "${dbName}".`
      );
    }

    // Verificar la conexión efectiva real en MySQL antes de escribir
    const dbCheck = await prisma.$queryRaw<Array<{ dbActual: string | null }>>`
      SELECT DATABASE() AS dbActual
    `;
    const dbEfectiva = dbCheck[0]?.dbActual;
    if (!dbEfectiva || dbEfectiva !== dbName) {
      throw new Error(
        `Seguridad: la conexión efectiva ("${dbEfectiva}") no coincide con la base de pruebas esperada ("${dbName}").`
      );
    }

    const app = createApp();
    appServer = app.listen(0);
    const port = (appServer.address() as { port: number }).port;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;

    const uSuperAdmin = await crearUsuarioConToken("SUPER_ADMIN", "sadmin");
    const uAdmin = await crearUsuarioConToken("ADMIN", "admin");
    const uCoord = await crearUsuarioConToken("COORD", "coord");
    const uViewer = await crearUsuarioConToken("VISUALIZADOR", "viewer");
    const uInspector = await crearUsuarioConToken("INSPECTOR", "insp");

    superAdminToken = uSuperAdmin.token;
    adminToken = uAdmin.token;
    coordToken = uCoord.token;
    viewerToken = uViewer.token;
    inspectorToken = uInspector.token;

    defectosCorte = await prisma.defecto.findMany({
      where: { activo: true, eliminadoEn: null },
      orderBy: { clave: "asc" },
      take: 4,
      select: { id: true, clave: true, defecto: true },
    });
    if (defectosCorte.length < 4) {
      throw new Error("Se requieren al menos 4 defectos activos en la BD de pruebas.");
    }

    const lote = await prisma.produccionLote.create({
      data: {
        listaLote: `TMP-DG-${Date.now()}`,
        lista: `LDG${String(Date.now()).slice(-5)}`,
        lote: `LOT${String(Date.now()).slice(-5)}`,
        idProducto: "PROD-DG-TEST",
        modelo: "MOD-DG",
        cantidad: 9999,
        cliente: "CLIENTE TEST DG",
      },
    });
    tempLoteId = lote.id;

    const rangoSem8 = getRangoSemanaIsoUtc(TEST_ANIO, SEM_INCOMPLETA);
    const rangoSem9 = getRangoSemanaIsoUtc(TEST_ANIO, SEM_ANTERIOR);
    const rangoSem10 = getRangoSemanaIsoUtc(TEST_ANIO, SEM_ACTUAL);

    const inspS8 = await prisma.inspeccionCabecera.create({
      data: {
        folio: `DG-S8-${Date.now()}`,
        loteId: tempLoteId,
        inspectorId: uSuperAdmin.user.id,
        departamentoAuditoriaId: 6,
        fechaInspeccion: new Date(rangoSem8.inicioUtc.getTime() + 3600_000),
        detalles: {
          create: [{ defectoId: defectosCorte[0]!.id, defDeptoId: 1, paresDefectuosos: 15 }],
        },
      },
    });
    tempInspeccionesIds.push(inspS8.id);

    const inspS9 = await prisma.inspeccionCabecera.create({
      data: {
        folio: `DG-S9-${Date.now()}`,
        loteId: tempLoteId,
        inspectorId: uSuperAdmin.user.id,
        departamentoAuditoriaId: 6,
        fechaInspeccion: new Date(rangoSem9.finUtc.getTime() - 1000),
        detalles: {
          create: [
            { defectoId: defectosCorte[0]!.id, defDeptoId: 1, paresDefectuosos: 10 },
            { defectoId: defectosCorte[1]!.id, defDeptoId: 1, paresDefectuosos: 5 },
            { defectoId: defectosCorte[2]!.id, defDeptoId: 1, paresDefectuosos: 20 },
          ],
        },
      },
    });
    tempInspeccionesIds.push(inspS9.id);

    const inspS10 = await prisma.inspeccionCabecera.create({
      data: {
        folio: `DG-S10-${Date.now()}`,
        loteId: tempLoteId,
        inspectorId: uSuperAdmin.user.id,
        departamentoAuditoriaId: 6,
        fechaInspeccion: new Date(rangoSem10.inicioUtc.getTime() + 1000),
        detalles: {
          create: [
            { defectoId: defectosCorte[0]!.id, defDeptoId: 1, paresDefectuosos: 20 },
            { defectoId: defectosCorte[1]!.id, defDeptoId: 1, paresDefectuosos: 7 },
            { defectoId: defectosCorte[1]!.id, defDeptoId: 1, paresDefectuosos: 5 },
            { defectoId: defectosCorte[2]!.id, defDeptoId: 1, paresDefectuosos: 12 },
            { defectoId: defectosCorte[3]!.id, defDeptoId: 1, paresDefectuosos: 12 },
            { defectoId: defectosCorte[0]!.id, defDeptoId: 2, paresDefectuosos: 4 },
          ],
        },
      },
    });
    tempInspeccionesIds.push(inspS10.id);
  });

  afterAll(async () => {
    if (appServer) appServer.close();

    await prisma.produccionSemanalDepartamento.deleteMany({
      where: { anioIso: { in: [TEST_ANIO, TEST_ANIO_SIGUIENTE] } },
    });
    await prisma.configuracionReporteDeptoVigencia.deleteMany({
      where: { anioIsoVigencia: { in: [TEST_ANIO, TEST_ANIO_SIGUIENTE] } },
    });

    if (tempInspeccionesIds.length > 0) {
      await prisma.inspeccionCabecera.deleteMany({
        where: { id: { in: tempInspeccionesIds } },
      });
    }
    if (tempLoteId) {
      await prisma.produccionLote.deleteMany({ where: { id: tempLoteId } });
    }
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
  });

  it("1. Calendario compartido cruza correctamente límites de año", () => {
    const prev = desplazarSemanaOperativa(2027, 1, -1);
    expect(prev.anioIso).toBe(2026);
    expect(prev.semanaIso).toBeGreaterThanOrEqual(52);
  });

  it("2. Restringe DATOS G exclusivamente a SUPER_ADMIN (403 para ADMIN, COORD, VISUALIZADOR e INSPECTOR)", async () => {
    const tokensDenegados = [adminToken, coordToken, viewerToken, inspectorToken];

    for (const token of tokensDenegados) {
      const resCtx = await fetch(`${baseUrl}/datos-g/contexto`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(resCtx.status).toBe(403);

      const resAc = await fetch(
        `${baseUrl}/datos-g/acumulado-semanal?anioIso=${TEST_ANIO}&semanaIso=${SEM_ACTUAL}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      expect(resAc.status).toBe(403);

      const resPutProd = await fetch(`${baseUrl}/datos-g/produccion-semanal`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          anioIso: TEST_ANIO,
          semanaIso: SEM_ACTUAL,
          registros: [{ claveDeptoReporte: "ID:1", produccionPares: 4000 }],
        }),
      });
      expect(resPutProd.status).toBe(403);
    }

    // SUPER_ADMIN conserva acceso autorizado
    const resOk = await fetch(
      `${baseUrl}/datos-g/acumulado-semanal?anioIso=${TEST_ANIO}&semanaIso=${SEM_ACTUAL}`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    expect(resOk.status).toBe(200);
  });

  it("3. SUPER_ADMIN captura producción en S-1 y S; verifica estados, Top 3 determinista y acumulados incompletos", async () => {
    const resS9 = await fetch(`${baseUrl}/datos-g/produccion-semanal`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${superAdminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        anioIso: TEST_ANIO,
        semanaIso: SEM_ANTERIOR,
        registros: [{ claveDeptoReporte: "ID:1", produccionPares: 3500 }],
      }),
    });
    expect(resS9.status).toBe(200);

    const resS10 = await fetch(`${baseUrl}/datos-g/produccion-semanal`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${superAdminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        anioIso: TEST_ANIO,
        semanaIso: SEM_ACTUAL,
        registros: [
          { claveDeptoReporte: "ID:1", produccionPares: 5600 },
          { claveDeptoReporte: "ID:2", produccionPares: 0 },
          { claveDeptoReporte: "ID:4", produccionPares: 0 },
        ],
      }),
    });
    expect(resS10.status).toBe(200);

    const resAc = await fetch(
      `${baseUrl}/datos-g/acumulado-semanal?anioIso=${TEST_ANIO}&semanaIso=${SEM_ACTUAL}`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    expect(resAc.status).toBe(200);
    const { data } = (await resAc.json()) as any;

    const corte = data.departamentos.find((d: any) => d.departamentoId === 1);
    const acabado = data.departamentos.find((d: any) => d.departamentoId === 6);
    expect(corte.defectosActual).toBe(56);
    expect(corte.produccionActual).toBe(5600);
    expect(corte.porcentajeActual).toBe(1);
    expect(corte.defectosAnterior).toBe(35);
    expect(corte.porcentajeAnterior).toBe(1);
    expect(acabado.defectosActual).toBe(0);

    expect(corte.acumulado.acumuladoCompleto).toBe(false);
    expect(corte.acumulado.defectosSinProduccion).toBe(15);
    expect(corte.acumulado.defectosConProduccionValida).toBe(91);
    expect(corte.acumulado.defectosTotalesPeriodo).toBe(106);

    expect(corte.topDefectos).toHaveLength(3);
    expect(corte.topDefectos[0].defectoId).toBe(defectosCorte[0]!.id);
    expect(corte.topDefectos[0].comparativoTexto).toBe("20 / 10");
    expect(corte.topDefectos[1].defectoId).toBe(defectosCorte[1]!.id);
    expect(corte.topDefectos[1].comparativoTexto).toBe("12 / 5");
    expect(corte.topDefectos[2].defectoId).toBe(defectosCorte[2]!.id);
    expect(corte.topDefectos[2].comparativoTexto).toBe("12 / 20");

    const prelim = data.departamentos.find((d: any) => d.departamentoId === 2);
    expect(prelim.estadoProduccionActual).toBe("CAPTURADA_CERO");
    expect(prelim.inconsistenciaActual).toBe("PRODUCCION_CERO_CON_DEFECTOS");
    expect(prelim.porcentajeActual).toBeNull();

    const pespunte = data.departamentos.find((d: any) => d.departamentoId === 4);
    expect(pespunte.estadoProduccionActual).toBe("CAPTURADA_CERO");
    expect(pespunte.inconsistenciaActual).toBe("NINGUNA");
    expect(pespunte.porcentajeActual).toBe(0);
  });

  it("4. Metas anuales: rechaza semana != 1, guarda en semana ISO 1 sin alterar otros años y registra auditoría", async () => {
    const cfgInicialRes = await fetch(
      `${baseUrl}/datos-g/configuracion?anioIso=${TEST_ANIO}&semanaIso=1`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    expect(cfgInicialRes.status).toBe(200);
    const cfgDeptos = ((await cfgInicialRes.json()) as any).data.departamentos;

    const payloadAnual = cfgDeptos
      .filter((d: any) => d.incluirEnReporte)
      .map((d: any, idx: number) => ({
        claveDeptoReporte: d.claveDeptoReporte,
        departamentoId: d.departamentoId,
        incluirEnReporte: true,
        ordenReporte: (idx + 1) * 10,
        metaDefectoPct: 2.0,
      }));

    // Semana 2 rechazada por regla anual (400)
    const resSem2 = await fetch(`${baseUrl}/datos-g/configuracion`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${superAdminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        anioIsoVigencia: TEST_ANIO,
        semanaIsoVigencia: 2,
        configuraciones: payloadAnual,
      }),
    });
    expect(resSem2.status).toBe(400);

    // Semana 1 aceptada (200)
    const resSem1 = await fetch(`${baseUrl}/datos-g/configuracion`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${superAdminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        anioIsoVigencia: TEST_ANIO,
        semanaIsoVigencia: 1,
        configuraciones: payloadAnual,
      }),
    });
    expect(resSem1.status).toBe(200);

    // Guardar metas distintas para TEST_ANIO_SIGUIENTE (6.00%) no altera TEST_ANIO (2.00%)
    const resAnioSig = await fetch(`${baseUrl}/datos-g/configuracion`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${superAdminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        anioIsoVigencia: TEST_ANIO_SIGUIENTE,
        semanaIsoVigencia: 1,
        configuraciones: payloadAnual.map((p: any) => ({ ...p, metaDefectoPct: 6.0 })),
      }),
    });
    expect(resAnioSig.status).toBe(200);

    const resVerAnioActual = await fetch(
      `${baseUrl}/datos-g/acumulado-semanal?anioIso=${TEST_ANIO}&semanaIso=${SEM_ACTUAL}`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    const dataVerAnioActual = ((await resVerAnioActual.json()) as any).data;
    expect(dataVerAnioActual.configuracionMetas.completa).toBe(true);
    expect(dataVerAnioActual.configuracionMetas.metaGeneralPct).toBe(2);

    const eventosAudit = await prisma.registroAuditoria.findMany({
      where: {
        entidadId: { in: [String(TEST_ANIO * 100 + SEM_ACTUAL), String(TEST_ANIO * 100 + 1)] },
      },
      select: { accion: true, hashIntegridad: true },
    });
    const acciones = eventosAudit.map((e) => e.accion);
    expect(acciones).toContain("PRODUCCION_SEMANAL_GUARDADA");
    expect(acciones).toContain("CONFIGURACION_METRICAS_VIGENCIA_GUARDADA");
    expect(eventosAudit.every((e) => Boolean(e.hashIntegridad))).toBe(true);
  });

  it("5. Filtra acumulado, producción y configuración exclusivamente por línea activa (sin TODAS)", async () => {
    const resCtx = await fetch(`${baseUrl}/datos-g/contexto`, {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    expect(resCtx.status).toBe(200);
    const ctxData = ((await resCtx.json()) as any).data;
    expect(Array.isArray(ctxData.lineasDisponibles)).toBe(true);
    expect(ctxData.lineasDisponibles.length).toBeGreaterThanOrEqual(1);

    const primeraLinea = ctxData.lineasDisponibles[0];
    const resAcumDefault = await fetch(
      `${baseUrl}/datos-g/acumulado-semanal?anioIso=${TEST_ANIO}&semanaIso=${SEM_ACTUAL}`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    expect(resAcumDefault.status).toBe(200);
    const acumDefault = ((await resAcumDefault.json()) as any).data;
    expect(acumDefault.lineaActiva?.id).toBe(primeraLinea.id);

    const resInvalida = await fetch(
      `${baseUrl}/datos-g/acumulado-semanal?anioIso=${TEST_ANIO}&semanaIso=${SEM_ACTUAL}&lineaId=999999`,
      { headers: { Authorization: `Bearer ${superAdminToken}` } }
    );
    expect(resInvalida.status).toBe(400);
  });
});
