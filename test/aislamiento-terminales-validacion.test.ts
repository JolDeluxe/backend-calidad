import { describe, it, expect, mock, afterEach } from "bun:test";
import { inspeccionesController } from "../src/modules/inspecciones/inspecciones.controller";
import { inspeccionesService } from "../src/modules/inspecciones/services/inspecciones.service";
import { prisma } from "../src/config/database";
import { ForbiddenError } from "../src/utils/errors";
import type { AlcanceHistorial } from "../src/modules/inspecciones/inspecciones.access";

const originalCabecera = prisma.inspeccionCabecera;
const originalDetalle = prisma.inspeccionDetalle;

afterEach(() => {
  Object.defineProperty(prisma, "inspeccionCabecera", {
    value: originalCabecera,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(prisma, "inspeccionDetalle", {
    value: originalDetalle,
    configurable: true,
    writable: true,
  });
});

describe("Validación automatizada — Seguridad, Segmentación y Métricas (sin escritura en BD)", () => {
  const alcanceInspectorSigma: AlcanceHistorial = {
    general: false,
    rolCodigo: "INSPECTOR",
    puedeVerEliminados: true,
    puedeVerTrazabilidad: false,
    departamentosAlcanceIds: [2, 3], // PRELIMINARES + BORDADO Y LASER
  };

  const alcanceSuperAdmin: AlcanceHistorial = {
    general: true,
    rolCodigo: "SUPER_ADMIN",
    puedeVerEliminados: true,
    puedeVerTrazabilidad: true,
    departamentosAlcanceIds: [],
  };

  describe("A. Seguridad — Aislamiento del rol INSPECTOR", () => {
    it("A1. INSPECTOR no puede consultar otra terminal manipulando ?terminalId", () => {
      const req = {
        terminal: { id: 2, nombre: "SIGMA", departamentoId: 2, departamentosIds: [2, 3] },
      } as any;

      expect(() =>
        (inspeccionesController as any).construirParametrosBaseFiltro(
          { periodo: "ultimos", terminalId: 4 }, // intenta consultar PC-PESPUNTE-01
          req,
          alcanceInspectorSigma
        )
      ).toThrow(ForbiddenError);
    });

    it("A2. INSPECTOR no puede evadir el aislamiento omitiendo ?terminalId ni sin credencial de terminal", () => {
      // Sin terminal autenticada -> 403
      const reqSinTerminal = {} as any;
      expect(() =>
        (inspeccionesController as any).construirParametrosBaseFiltro(
          { periodo: "ultimos" },
          reqSinTerminal,
          alcanceInspectorSigma
        )
      ).toThrow(ForbiddenError);

      // Con terminal SIGMA (id=2) pero omitiendo ?terminalId -> fuerza terminalId = 2
      const reqSigma = {
        terminal: { id: 2, nombre: "SIGMA", departamentoId: 2, departamentosIds: [2, 3] },
      } as any;
      const params = (inspeccionesController as any).construirParametrosBaseFiltro(
        { periodo: "ultimos" },
        reqSigma,
        alcanceInspectorSigma
      );
      expect(params.terminalId).toBe(2);
    });

    it("A3. INSPECTOR no puede consultar GET /:id de registros LEGACY ni de otra terminal", async () => {
      const mockFindFirst = mock();
      Object.defineProperty(prisma, "inspeccionCabecera", {
        value: { findFirst: mockFindFirst },
        configurable: true,
        writable: true,
      });

      // Caso 1: Registro LEGACY (terminalId = null, procedencia = LEGACY)
      mockFindFirst.mockResolvedValueOnce({
        id: 1001,
        departamentoAuditoriaId: 2,
        terminalId: null,
        procedencia: "LEGACY",
        detalles: [],
      } as any);

      await expect(
        inspeccionesService.getDetalleInspeccion(1001, {
          departamentosPermitidosIds: [2, 3],
          terminalPermitidaId: 2,
          incluirEliminados: false,
          incluirTrazabilidad: false,
        })
      ).rejects.toThrow(ForbiddenError);

      // Caso 2: Registro WEB de otra terminal (terminalId = 4)
      mockFindFirst.mockResolvedValueOnce({
        id: 1002,
        departamentoAuditoriaId: 2,
        terminalId: 4,
        procedencia: "WEB",
        detalles: [],
      } as any);

      await expect(
        inspeccionesService.getDetalleInspeccion(1002, {
          departamentosPermitidosIds: [2, 3],
          terminalPermitidaId: 2,
          incluirEliminados: false,
          incluirTrazabilidad: false,
        })
      ).rejects.toThrow(ForbiddenError);

      // Caso 3: Registro WEB propio de SIGMA (terminalId = 2, procedencia = WEB) -> permitido
      mockFindFirst.mockResolvedValueOnce({
        id: 1003,
        departamentoAuditoriaId: 2,
        terminalId: 2,
        procedencia: "WEB",
        detalles: [],
      } as any);

      const res = await inspeccionesService.getDetalleInspeccion(1003, {
        departamentosPermitidosIds: [2, 3],
        terminalPermitidaId: 2,
        incluirEliminados: false,
        incluirTrazabilidad: false,
      });
      expect(res.id).toBe(1003);
    });

    it("A4. INSPECTOR no puede cancelar ni recuperar detalles de otra terminal ni LEGACY", async () => {
      const mockFindUnique = mock();
      Object.defineProperty(prisma, "inspeccionDetalle", {
        value: { findUnique: mockFindUnique },
        configurable: true,
        writable: true,
      });

      // Cancelar detalle de otra terminal (terminalId = 4)
      mockFindUnique.mockResolvedValueOnce({
        id: 5001,
        eliminadoEn: null,
        inspeccion: {
          id: 2001,
          terminalId: 4,
          procedencia: "WEB",
          fechaInspeccion: new Date(),
          eliminadoEn: null,
          lote: { lote: "L-1" },
        },
        defecto: { clave: 101 },
      } as any);

      await expect(
        inspeccionesService.cancelarDetalleInspeccion(5001, {
          usuarioId: 10,
          motivo: "Test",
          terminalPermitidaId: 2,
        })
      ).rejects.toThrow(ForbiddenError);

      // Cancelar detalle LEGACY (terminalId = null, procedencia = LEGACY)
      mockFindUnique.mockResolvedValueOnce({
        id: 5002,
        eliminadoEn: null,
        inspeccion: {
          id: 2002,
          terminalId: null,
          procedencia: "LEGACY",
          fechaInspeccion: new Date(),
          eliminadoEn: null,
          lote: { lote: "L-2" },
        },
        defecto: { clave: 102 },
      } as any);

      await expect(
        inspeccionesService.cancelarDetalleInspeccion(5002, {
          usuarioId: 10,
          motivo: "Test",
          terminalPermitidaId: 2,
        })
      ).rejects.toThrow(ForbiddenError);

      // Recuperar detalle de otra terminal (terminalId = 4)
      mockFindUnique.mockResolvedValueOnce({
        id: 5003,
        eliminadoEn: new Date(),
        inspeccion: {
          id: 2003,
          terminalId: 4,
          procedencia: "WEB",
          eliminadoEn: null,
          lote: { lote: "L-3" },
        },
        defecto: { clave: 103 },
      } as any);

      await expect(
        inspeccionesService.recuperarDetalleInspeccion(5003, {
          usuarioId: 10,
          motivo: "Test",
          terminalPermitidaId: 2,
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("A5. SUPER_ADMIN / ADMIN / COORD conservan acceso administrativo sin terminalPermitidaId", () => {
      const reqAdmin = {} as any;
      const params = (inspeccionesController as any).construirParametrosBaseFiltro(
        { periodo: "mes", anio: 2026, mes: 11 },
        reqAdmin,
        alcanceSuperAdmin
      );
      expect(params.terminalId).toBeUndefined();
      expect(params.departamentosPermitidosIds).toBeUndefined();
    });
  });

  describe("B. Segmentación — Terminales WEB vs /registro (LEGACY + WEB)", () => {
    it("B1. SIGMA (terminalId=2) filtra estrictamente terminalId=2, procedencia='WEB' y eliminadoEn=null", () => {
      const { where } = (inspeccionesService as any).construirWhereFilasInspeccion({
        periodo: "ultimos",
        terminalId: 2,
        soloEliminados: false,
      });
      expect((where.inspeccion as any).terminalId).toBe(2);
      expect((where.inspeccion as any).procedencia).toBe("WEB");
      expect((where.inspeccion as any).eliminadoEn).toBeNull();
    });

    it("B2. PC-PESPUNTE-01 (terminalId=4) filtra estrictamente terminalId=4 y procedencia='WEB'", () => {
      const { where } = (inspeccionesService as any).construirWhereFilasInspeccion({
        periodo: "ultimos",
        terminalId: 4,
        soloEliminados: false,
      });
      expect((where.inspeccion as any).terminalId).toBe(4);
      expect((where.inspeccion as any).procedencia).toBe("WEB");
    });

    it("B3. /registro (sin terminalId) NO restringe procedencia ni terminalId, conservando LEGACY + WEB", () => {
      const { where } = (inspeccionesService as any).construirWhereFilasInspeccion({
        periodo: "mes",
        anio: 2026,
        mes: 11,
        departamentosIds: [2, 3],
        soloEliminados: false,
      });
      expect((where.inspeccion as any).terminalId).toBeUndefined();
      expect((where.inspeccion as any).procedencia).toBeUndefined();
    });
  });
});
