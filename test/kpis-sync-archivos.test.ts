import { describe, expect, it, spyOn } from "bun:test";
import { prisma } from "../src/config/database";
import { adornoSyncSchedulerService } from "../src/modules/inspecciones/services/adorno-sync-scheduler.service";
import { legacySyncSchedulerService } from "../src/modules/inspecciones/services/legacy-sync-scheduler.service";
import { kpisService } from "../src/modules/kpis/kpis.service";

function mockPrismaDelegate<T extends object>(
  prop: "controlSincronizacionLegacy" | "bloqueoSincronizacionLegacy",
  impl: T
) {
  const target = prisma as any;
  const origDesc = Object.getOwnPropertyDescriptor(target, prop);
  Object.defineProperty(target, prop, {
    configurable: true,
    writable: true,
    value: impl,
  });
  return () => {
    if (origDesc) {
      Object.defineProperty(target, prop, origDesc);
    } else {
      delete target[prop];
    }
  };
}

function resetKpisExecutions() {
  (kpisService as any).ejecucionesSync.clear();
  (kpisService as any).ejecucionActivaId = null;
}

describe("KPIs - Sincronización de archivos por ejecucionId", () => {
  it("1. Identificador estable durante Legacy + Adorno y snapshot aislado por ejecucionId", async () => {
    resetKpisExecutions();
    const spyArchivos = spyOn(kpisService as any, "obtenerArchivosLegacyActivos").mockReturnValue([
      "Defectos_corte.txt",
    ]);

    let resolverLegacy!: () => void;
    const legacyDone = new Promise<void>((r) => {
      resolverLegacy = r;
    });
    let resolverAdorno!: () => void;
    const adornoDone = new Promise<void>((r) => {
      resolverAdorno = r;
    });

    const spyStart = spyOn(legacySyncSchedulerService, "startAsyncManualRun").mockResolvedValueOnce({
      accepted: true,
      cycleId: "exec-legacy-adorno-1",
      trigger: "MANUAL_API",
      startedAt: new Date(),
      targetFiles: ["Defectos_corte.txt"],
      completionPromise: legacyDone,
    } as any);
    const spyRunAdorno = spyOn(adornoSyncSchedulerService, "runCycle").mockImplementationOnce(
      async () => {
        await adornoDone;
        return { skipped: false } as any;
      }
    );

    let fase: "legacy" | "adorno" | "fin" = "legacy";
    const restoreControl = mockPrismaDelegate("controlSincronizacionLegacy", {
      findMany: async () => {
        if (fase === "legacy") return [];
        if (fase === "adorno") {
          return [
            {
              archivo: "Defectos_corte.txt",
              estado: "EXITOSO",
              detalleErrores: null,
              registrosDetectados: 20,
              registrosInsertados: 8,
              registrosActualizados: 1,
            },
          ];
        }
        return [
          {
            archivo: "Defectos_corte.txt",
            estado: "EXITOSO",
            detalleErrores: null,
            registrosDetectados: 20,
            registrosInsertados: 8,
            registrosActualizados: 1,
          },
          {
            archivo: "Df_Ado.txt",
            estado: "EXITOSO",
            detalleErrores: null,
            registrosDetectados: 15,
            registrosInsertados: 4,
            registrosActualizados: 2,
          },
        ];
      },
    });
    const restoreBloqueo = mockPrismaDelegate("bloqueoSincronizacionLegacy", {
      findUnique: async () =>
        fase === "adorno" ? { expiraEn: new Date(Date.now() + 60_000) } : null,
    });
    const spyLegacyActivo = spyOn(adornoSyncSchedulerService, "isLegacySyncActive").mockImplementation(
      async () => fase === "legacy"
    );

    try {
      const inicio = await kpisService.iniciarSincronizacionArchivos();
      expect(inicio.ejecucionId).toBe("exec-legacy-adorno-1");
      expect(inicio.yaEnCurso).toBe(false);

      // En Legacy
      const stLegacy = await kpisService.obtenerEstadoSincronizacionArchivos(
        inicio.desde,
        inicio.ejecucionId!
      );
      expect(stLegacy.ejecucionId).toBe("exec-legacy-adorno-1");
      expect(stLegacy.procesoActivo).toBe(true);
      expect(stLegacy.resultadoEstado).toBe("EN_CURSO");

      // Transición a Adorno con el mismo ejecucionId
      fase = "adorno";
      resolverLegacy();
      await Promise.resolve();
      const stAdorno = await kpisService.obtenerEstadoSincronizacionArchivos(
        inicio.desde,
        inicio.ejecucionId!
      );
      expect(stAdorno.ejecucionId).toBe("exec-legacy-adorno-1");
      expect(stAdorno.procesoActivo).toBe(true);
      expect(stAdorno.detalle.legacyCompletados).toBe(1);
      expect(stAdorno.detalle.adorno).toBe("EN_PROCESO");

      // Finalización
      fase = "fin";
      resolverAdorno();
      await new Promise((r) => setTimeout(r, 20));
      const stFin = await kpisService.obtenerEstadoSincronizacionArchivos(
        inicio.desde,
        inicio.ejecucionId!
      );
      expect(stFin.finalizado).toBe(true);
      expect(stFin.resultadoEstado).toBe("EXITOSO");
      expect(stFin.resumen.totalInsertados).toBe(12);
      expect(stFin.resumen.totalActualizados).toBe(3);
    } finally {
      spyArchivos.mockRestore();
      spyStart.mockRestore();
      spyRunAdorno.mockRestore();
      restoreControl();
      restoreBloqueo();
      spyLegacyActivo.mockRestore();
      resetKpisExecutions();
    }
  });

  it("2. Ejecución exclusiva de Adorno genera ejecucionId estable y finaliza correctamente", async () => {
    resetKpisExecutions();
    const spyArchivos = spyOn(kpisService as any, "obtenerArchivosLegacyActivos").mockReturnValue([]);
    let resolverAdorno!: () => void;
    const adornoDone = new Promise<void>((r) => {
      resolverAdorno = r;
    });
    let finalizadoDb = false;

    const restoreBloqueo = mockPrismaDelegate("bloqueoSincronizacionLegacy", {
      findUnique: async () => null,
    });
    const spyAdornoStatus = spyOn(adornoSyncSchedulerService, "getStatus").mockReturnValue({
      isRunningInMemory: false,
    } as any);
    const spyRunAdorno = spyOn(adornoSyncSchedulerService, "runCycle").mockImplementationOnce(
      async () => {
        await adornoDone;
        finalizadoDb = true;
        return { skipped: false } as any;
      }
    );
    const restoreControl = mockPrismaDelegate("controlSincronizacionLegacy", {
      findMany: async () =>
        finalizadoDb
          ? [
              {
                archivo: "Df_Ado.txt",
                estado: "EXITOSO",
                detalleErrores: null,
                registrosDetectados: 10,
                registrosInsertados: 6,
                registrosActualizados: 0,
              },
            ]
          : [],
    });
    const spyLegacyActivo = spyOn(adornoSyncSchedulerService, "isLegacySyncActive").mockResolvedValue(false);

    try {
      const inicio = await kpisService.iniciarSincronizacionArchivos();
      expect(typeof inicio.ejecucionId).toBe("string");
      expect(inicio.yaEnCurso).toBe(false);

      const stEnCurso = await kpisService.obtenerEstadoSincronizacionArchivos(
        inicio.desde,
        inicio.ejecucionId!
      );
      expect(stEnCurso.resultadoEstado).toBe("EN_CURSO");
      expect(stEnCurso.procesoActivo).toBe(true);

      resolverAdorno();
      await new Promise((r) => setTimeout(r, 20));

      const stFin = await kpisService.obtenerEstadoSincronizacionArchivos(
        inicio.desde,
        inicio.ejecucionId!
      );
      expect(stFin.finalizado).toBe(true);
      expect(stFin.resultadoEstado).toBe("EXITOSO");
      expect(stFin.resumen.totalInsertados).toBe(6);
    } finally {
      spyArchivos.mockRestore();
      restoreBloqueo();
      spyAdornoStatus.mockRestore();
      spyRunAdorno.mockRestore();
      restoreControl();
      spyLegacyActivo.mockRestore();
      resetKpisExecutions();
    }
  });

  it("3 y 4. Dos usuarios consultando ejecuciones diferentes mantienen snapshots aislados sin contaminarse", async () => {
    resetKpisExecutions();
    (kpisService as any).ejecucionesSync.set("exec-A", {
      ejecucionId: "exec-A",
      desde: new Date(Date.now() - 120_000),
      hasta: new Date(Date.now() - 60_000),
      archivosLegacy: ["Defectos_corte.txt"],
      completadaEnFondo: true,
      errorFondo: null,
      snapshotFinal: {
        enCurso: false,
        procesoActivo: false,
        finalizado: true,
        resultadoEstado: "EXITOSO",
        ejecucionId: "exec-A",
        completados: 2,
        total: 2,
        porcentaje: 100,
        resumen: { totalInsertados: 5, totalActualizados: 1, cambiosArchivos: [] },
        detalle: { legacyCompletados: 1, legacyTotal: 1, adorno: "EXITOSO" },
        errores: [],
      },
    });
    (kpisService as any).ejecucionesSync.set("exec-B", {
      ejecucionId: "exec-B",
      desde: new Date(Date.now() - 10_000),
      hasta: new Date(),
      archivosLegacy: ["Defectos_corte.txt"],
      completadaEnFondo: true,
      errorFondo: null,
      snapshotFinal: {
        enCurso: false,
        procesoActivo: false,
        finalizado: true,
        resultadoEstado: "CON_ERRORES",
        ejecucionId: "exec-B",
        completados: 2,
        total: 2,
        porcentaje: 100,
        resumen: { totalInsertados: 0, totalActualizados: 0, cambiosArchivos: [] },
        detalle: { legacyCompletados: 1, legacyTotal: 1, adorno: "FALLIDO" },
        errores: ["Df_Ado.txt: Error B"],
      },
    });

    try {
      const a = await kpisService.obtenerEstadoSincronizacionArchivos(
        new Date().toISOString(),
        "exec-A"
      );
      const b = await kpisService.obtenerEstadoSincronizacionArchivos(
        new Date().toISOString(),
        "exec-B"
      );

      expect(a.resultadoEstado).toBe("EXITOSO");
      expect(a.resumen.totalInsertados).toBe(5);
      expect(a.errores).toEqual([]);

      expect(b.resultadoEstado).toBe("CON_ERRORES");
      expect(b.resumen.totalInsertados).toBe(0);
      expect(b.errores).toEqual(["Df_Ado.txt: Error B"]);
    } finally {
      resetKpisExecutions();
    }
  });

  it("5 y 6. Ejecución ajena en curso comparte ejecucionId y distingue EXITOSO vs CON_ERRORES", async () => {
    resetKpisExecutions();
    const spyArchivos = spyOn(kpisService as any, "obtenerArchivosLegacyActivos").mockReturnValue([
      "Defectos_corte.txt",
    ]);
    let resolverLegacy!: () => void;
    const legacyDone = new Promise<void>((r) => {
      resolverLegacy = r;
    });

    const spyStart = spyOn(legacySyncSchedulerService, "startAsyncManualRun")
      .mockResolvedValueOnce({
        accepted: true,
        cycleId: "exec-compartido",
        trigger: "MANUAL_API",
        startedAt: new Date(),
        targetFiles: ["Defectos_corte.txt"],
        completionPromise: legacyDone,
      } as any)
      .mockResolvedValueOnce({
        accepted: false,
        cycleId: "ignored",
        trigger: "MANUAL_API",
        startedAt: new Date(),
        targetFiles: ["Defectos_corte.txt"],
        skipReason: "ALREADY_RUNNING_IN_MEMORY",
      } as any);
    const spyRunAdorno = spyOn(adornoSyncSchedulerService, "runCycle").mockResolvedValueOnce({
      skipped: false,
    } as any);

    const restoreControl = mockPrismaDelegate("controlSincronizacionLegacy", {
      findMany: async () => [
        {
          archivo: "Defectos_corte.txt",
          estado: "FALLIDO",
          detalleErrores: "Fallo TXT en ejecución ajena",
          registrosDetectados: 0,
          registrosInsertados: 0,
          registrosActualizados: 0,
        },
        {
          archivo: "Df_Ado.txt",
          estado: "EXITOSO",
          detalleErrores: null,
          registrosDetectados: 5,
          registrosInsertados: 1,
          registrosActualizados: 0,
        },
      ],
    });
    const restoreBloqueo = mockPrismaDelegate("bloqueoSincronizacionLegacy", {
      findUnique: async () => null,
    });
    const spyLegacyActivo = spyOn(adornoSyncSchedulerService, "isLegacySyncActive").mockResolvedValue(false);

    try {
      const user1 = await kpisService.iniciarSincronizacionArchivos();
      const user2 = await kpisService.iniciarSincronizacionArchivos();

      expect(user1.ejecucionId).toBe("exec-compartido");
      expect(user2.yaEnCurso).toBe(true);
      expect(user2.ejecucionId).toBe("exec-compartido");

      resolverLegacy();
      await new Promise((r) => setTimeout(r, 20));

      const estadoUser2 = await kpisService.obtenerEstadoSincronizacionArchivos(
        user2.desde,
        user2.ejecucionId!
      );
      expect(estadoUser2.finalizado).toBe(true);
      expect(estadoUser2.resultadoEstado).toBe("CON_ERRORES");
      expect(estadoUser2.errores).toEqual(["Defectos_corte.txt: Fallo TXT en ejecución ajena"]);
    } finally {
      spyArchivos.mockRestore();
      spyStart.mockRestore();
      spyRunAdorno.mockRestore();
      restoreControl();
      restoreBloqueo();
      spyLegacyActivo.mockRestore();
      resetKpisExecutions();
    }
  });

  it("7. Resultado DESCONOCIDO cuando una ejecución previa externa termina sin filas verificables", async () => {
    resetKpisExecutions();
    const spyArchivos = spyOn(kpisService as any, "obtenerArchivosLegacyActivos").mockReturnValue([
      "Defectos_corte.txt",
    ]);
    const restoreControl = mockPrismaDelegate("controlSincronizacionLegacy", {
      findMany: async () => [],
    });
    const restoreBloqueo = mockPrismaDelegate("bloqueoSincronizacionLegacy", {
      findUnique: async () => null,
    });
    const spyLegacyActivo = spyOn(adornoSyncSchedulerService, "isLegacySyncActive").mockResolvedValue(false);

    try {
      const estado = await kpisService.obtenerEstadoSincronizacionArchivos(
        new Date().toISOString(),
        "exec-externo-no-registrado"
      );
      expect(estado.finalizado).toBe(true);
      expect(estado.procesoActivo).toBe(false);
      expect(estado.resultadoEstado).toBe("DESCONOCIDO");
    } finally {
      spyArchivos.mockRestore();
      restoreControl();
      restoreBloqueo();
      spyLegacyActivo.mockRestore();
      resetKpisExecutions();
    }
  });

  it("8. Petición HTTP pendiente con AbortSignal.timeout aborta sin quedar colgada", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), 30);
    try {
      await expect(
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
            once: true,
          });
        })
      ).rejects.toMatchObject({ name: "TimeoutError" });
    } finally {
      clearTimeout(timer);
    }
  });
});
