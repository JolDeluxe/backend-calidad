import type { Request, Response, NextFunction } from "express";
import { inspeccionesService } from "./services/inspecciones.service";
import { obtenerResumenSemanalTerminal } from "./services/resumen-semanal-terminal.service";
import { sendSuccess, sendCreated } from "../../utils/response";
import { ForbiddenError, BadRequestError } from "../../utils/errors";
import { idempotencyKeySchema } from "./inspecciones.schema";
import type { AlcanceHistorial } from "./inspecciones.access";

const reqInfoDe = (req: Request) => ({
  ip: req.ip,
  userAgent: req.headers["user-agent"],
  method: req.method,
  url: req.originalUrl || req.url,
});

export class InspeccionesController {
  async getDashboardMetricas(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const metricas = await inspeccionesService.getDashboardMetricas(req.query as any);
      sendSuccess(res, metricas, "Métricas del dashboard obtenidas exitosamente");
    } catch (error) {
      next(error);
    }
  }

  /**
   * Resumen semanal agregado exclusivo para la terminal autenticada del inspector.
   * Ignora cualquier parámetro terminalId/departamentoId enviado por query o body.
   */
  async getResumenSemanalTerminal(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.terminal?.id) {
        throw new ForbiddenError(
          "Acceso denegado: se requiere una terminal física vinculada y activa para consultar el resumen semanal."
        );
      }

      const resumen = await obtenerResumenSemanalTerminal({
        terminal: {
          id: req.terminal.id,
          nombre: req.terminal.nombre,
          departamentoId: req.terminal.departamentoId,
          departamentosIds: req.terminal.departamentosIds ?? [req.terminal.departamentoId],
          lugarDeteccion: req.terminal.lugarDeteccion ?? req.terminal.nombre,
        },
      });

      sendSuccess(res, resumen, "Resumen semanal de terminal obtenido exitosamente");
    } catch (error) {
      next(error);
    }
  }
  async cancelarDetalle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const alcance = res.locals.alcanceHistorial as AlcanceHistorial | undefined;
      const restringidoATerminal =
        Boolean(alcance && (!alcance.general || alcance.rolCodigo === "INSPECTOR_ADMIN"));
      if (restringidoATerminal && !req.terminal?.id) {
        throw new ForbiddenError(
          "Acceso denegado: requiere terminal física vinculada y activa para eliminar defectos"
        );
      }
      const motivoVal = req.body?.motivo !== undefined ? String(req.body.motivo).trim() : undefined;
      const esSuperAdmin = alcance?.rolCodigo === "SUPER_ADMIN";
      const resultado = await inspeccionesService.cancelarDetalleInspeccion(String(req.params.id), {
        usuarioId: req.user!.usuarioId,
        motivo: motivoVal || "Eliminación de defecto en estación",
        terminalPermitidaId: restringidoATerminal ? req.terminal!.id : undefined,
        esSuperAdmin,
        reqInfo: reqInfoDe(req),
      });
      sendSuccess(res, resultado, "Registro de defecto eliminado exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async recuperarDetalle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const alcance = res.locals.alcanceHistorial as AlcanceHistorial | undefined;
      const restringidoATerminal =
        Boolean(alcance && (!alcance.general || alcance.rolCodigo === "INSPECTOR_ADMIN"));
      if (restringidoATerminal && !req.terminal?.id) {
        throw new ForbiddenError(
          "Acceso denegado: requiere terminal física vinculada y activa para recuperar defectos"
        );
      }
      const motivoVal = req.body?.motivo !== undefined ? String(req.body.motivo).trim() : undefined;
      const esSuperAdmin = alcance?.rolCodigo === "SUPER_ADMIN";
      const resultado = await inspeccionesService.recuperarDetalleInspeccion(String(req.params.id), {
        usuarioId: req.user!.usuarioId,
        motivo: motivoVal || "Recuperación de defecto en estación",
        terminalPermitidaId: restringidoATerminal ? req.terminal!.id : undefined,
        esSuperAdmin,
        reqInfo: reqInfoDe(req),
      });
      sendSuccess(res, resultado, "Registro de defecto recuperado exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async createInspeccion(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const {
        lote,
        lista,
        loteId,
        modeloTexto,
        departamentoAuditoriaId,
        lineaId,
        lineaTexto,
        horma,
        notas,
        detalles,
      } = req.body;

      let claveIdempotencia: string | undefined;
      const claveHeader = req.headers["idempotency-key"];
      if (claveHeader !== undefined) {
        const parsed = idempotencyKeySchema.safeParse(Array.isArray(claveHeader) ? claveHeader[0] : claveHeader);
        if (!parsed.success) {
          throw new BadRequestError(parsed.error.issues[0]?.message ?? "Clave de idempotencia no válida");
        }
        claveIdempotencia = parsed.data;
      }

      const { inspeccion, repetida } = await inspeccionesService.registrarInspeccion({
        lote,
        lista,
        loteId,
        modeloTexto,
        departamentoAuditoriaId,
        lineaId,
        lineaTexto,
        horma,
        notas,
        detalles,
        usuarioId: req.user!.usuarioId,
        terminal: req.terminal,
        claveIdempotencia,
        reqInfo: reqInfoDe(req),
      });

      const respuestaPublica = {
        folio: inspeccion.folio,
        fechaInspeccion: inspeccion.fechaInspeccion,
        estado: inspeccion.estado,
        detalles: Array.isArray(inspeccion.detalles)
          ? inspeccion.detalles.map((d: any) => ({
              ref: d.codigoPublico,
              serieConsecutivo: d.serieConsecutivo ?? null,
              consecutivoTerminal: d.consecutivoTerminal ?? null,
              defectoClave: d.defecto?.clave,
              defectoNombre: d.defecto?.defecto,
              paresDefectuosos: d.paresDefectuosos,
            }))
          : [],
      };

      if (repetida) {
        // Reintento idempotente: misma inspección, sin duplicar registros
        res.setHeader("Idempotent-Replayed", "true");
        sendSuccess(res, respuestaPublica, "Inspección ya registrada previamente (reintento idempotente)");
        return;
      }
      sendCreated(res, respuestaPublica, "Inspección registrada exitosamente");
    } catch (error) {
      next(error);
    }
  }

  private construirParametrosBaseFiltro(q: Record<string, any>, req: Request, alcance: AlcanceHistorial) {
    if (q.soloEliminados && !alcance.puedeVerEliminados) {
      throw new ForbiddenError("Acceso denegado: falta el permiso 'defectos.eliminar' para ver registros eliminados");
    }

    // 1. Roles con alcance global (SUPER_ADMIN, ADMIN, COORD, VISUALIZADOR, INSPECTOR_ADMIN):
    // Acceso total en /registro (consultas por departamento/periodo sin terminalId).
    // Para INSPECTOR_ADMIN, las consultas por terminal (/inspecciones?terminalId=...) permanecen
    // estrictamente acotadas a su terminal física vinculada.
    if (alcance.general) {
      if (alcance.rolCodigo === "INSPECTOR_ADMIN" && q.terminalId !== undefined) {
        if (!req.terminal?.id) {
          throw new ForbiddenError(
            "Acceso denegado: requiere terminal física vinculada y activa para consultar inspecciones de su estación"
          );
        }
        if (Number(q.terminalId) !== req.terminal.id) {
          throw new ForbiddenError(
            "Acceso denegado: no tiene permiso para consultar registros de otra terminal"
          );
        }
      }
      return {
        periodo: q.periodo || "ultimos",
        busqueda: q.busqueda || undefined,
        lote: q.lote || undefined,
        defectoClave: q.defectoClave,
        departamentoId: q.departamentoId,
        departamentosIds: q.departamentosIds,
        departamentoAuditoriaId: q.departamentoAuditoriaId,
        departamentoResponsableId: q.departamentoResponsableId,
        clasificacion: q.clasificacion,
        lineaId: q.lineaId,
        lineaTexto: q.lineaTexto || undefined,
        inspectorId: q.inspectorId,
        alcanceRestringido: undefined,
        departamentosPermitidosIds: undefined,
        terminalId: q.terminalId,
        dia: q.dia || undefined,
        semana: q.semana,
        anioIso: q.anioIso,
        mes: q.mes,
        anio: q.anio,
        fechaDesde: q.fechaDesde || undefined,
        fechaHasta: q.fechaHasta || undefined,
        soloEliminados: q.soloEliminados === true,
        soloExternos: q.soloExternos === true,
        esSuperAdmin: alcance.rolCodigo === "SUPER_ADMIN",
      };
    }

    // 2. Rol INSPECTOR:
    // Su departamento y alcance están determinados exclusivamente por la terminal física autenticada.
    const deptosTerminal = alcance.departamentosAlcanceIds;
    if (!req.terminal?.id || !deptosTerminal || deptosTerminal.length === 0) {
      throw new ForbiddenError(
        "Acceso denegado: requiere terminal física vinculada y activa para consultar inspecciones de su estación"
      );
    }

    if (q.terminalId !== undefined && Number(q.terminalId) !== req.terminal.id) {
      throw new ForbiddenError(
        "Acceso denegado: no tiene permiso para consultar registros de otra terminal"
      );
    }

    // Seguridad: Un inspector NO puede consultar registros de departamentos fuera del alcance de su terminal
    if (q.departamentoId && !deptosTerminal.includes(Number(q.departamentoId))) {
      throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
    }
    if (q.departamentoAuditoriaId && !deptosTerminal.includes(Number(q.departamentoAuditoriaId))) {
      throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
    }
    if (q.departamentosIds && q.departamentosIds.length > 0) {
      for (const dId of q.departamentosIds) {
        if (!deptosTerminal.includes(Number(dId))) {
          throw new ForbiddenError("Acceso denegado: no tiene permiso para consultar registros de otro departamento");
        }
      }
    }

    // Para el inspector, se acota a los departamentos de su terminal autenticada.
    // Los registros NO son privados por inspector: NO se filtra por usuario creador.
    return {
      periodo: q.periodo || "ultimos",
      busqueda: q.busqueda || undefined,
      lote: q.lote || undefined,
      defectoClave: q.defectoClave,
      departamentoId: q.departamentoId,
      departamentosIds: q.departamentosIds,
      departamentoAuditoriaId: undefined,
      departamentoResponsableId: q.departamentoResponsableId,
      clasificacion: q.clasificacion,
      lineaId: q.lineaId,
      lineaTexto: q.lineaTexto || undefined,
      inspectorId: undefined, // Nunca se acota por creador: ve todos los registros de la terminal/departamento
      alcanceRestringido: undefined,
      departamentosPermitidosIds: deptosTerminal,
      terminalId: req.terminal.id,
      dia: q.dia || undefined,
      semana: q.semana,
      anioIso: q.anioIso,
      mes: q.mes,
      anio: q.anio,
      fechaDesde: q.fechaDesde || undefined,
      fechaHasta: q.fechaHasta || undefined,
      soloEliminados: q.soloEliminados === true,
      soloExternos: q.soloExternos === true,
      esSuperAdmin: false,
    };
  }

  async getFilasInspeccion(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // `req.query` ya fue validado y normalizado por getInspeccionesQuerySchema
      const q = req.query as unknown as Record<string, any>;
      const alcance = res.locals.alcanceHistorial as AlcanceHistorial;
      const baseParams = this.construirParametrosBaseFiltro(q, req, alcance);

      const resultado = await inspeccionesService.getFilasInspeccion({
        ...baseParams,
        page: q.page || 1,
        limit: q.limit || 30,
      });

      sendSuccess(res, resultado, "Filas de inspección recuperadas exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async exportarFilasInspeccion(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as Record<string, any>;
      const alcance = res.locals.alcanceHistorial as AlcanceHistorial;
      const baseParams = this.construirParametrosBaseFiltro(q, req, alcance);

      const resultado = await inspeccionesService.exportarFilasInspeccion({
        ...baseParams,
        page: q.page !== undefined ? Number(q.page) : undefined,
        limit: q.limit !== undefined ? Number(q.limit) : undefined,
      });
      sendSuccess(res, resultado, "Datos de exportación recuperados exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async getPeriodosDisponibles(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as Record<string, any>;
      const alcance = res.locals.alcanceHistorial as AlcanceHistorial;
      const baseParams = this.construirParametrosBaseFiltro(q, req, alcance);

      const resultado = await inspeccionesService.getPeriodosDisponibles(baseParams);
      sendSuccess(res, resultado, "Periodos disponibles recuperados exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async getDetalle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const alcance = res.locals.alcanceHistorial as AlcanceHistorial;
      const incluirEliminados = (req.query as any).incluirEliminados === true;
      if (incluirEliminados && !alcance.puedeVerEliminados) {
        throw new ForbiddenError("Acceso denegado: falta el permiso 'defectos.eliminar' para ver registros eliminados");
      }

      if (!alcance.general && !req.terminal?.id) {
        throw new ForbiddenError(
          "Acceso denegado: requiere terminal física vinculada y activa para consultar el detalle de inspecciones"
        );
      }

      const detalle = await inspeccionesService.getDetalleInspeccion(Number(req.params.id), {
        departamentosPermitidosIds: alcance.general ? undefined : alcance.departamentosAlcanceIds,
        terminalPermitidaId: alcance.general ? undefined : req.terminal!.id,
        incluirEliminados,
        incluirTrazabilidad: alcance.puedeVerTrazabilidad,
      });
      sendSuccess(res, detalle, "Detalle de inspección recuperado exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async getInspectores(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as Record<string, any>;
      // Quien consulta inspectores ya cuenta con alcance general (requireAlcanceGeneral: SUPER_ADMIN, ADMIN, COORD, VISUALIZADOR).
      // Puede consultar libremente inspectores de cualquier departamento o todos.
      const inspectores = await inspeccionesService.getInspectores({
        departamentoId: q.departamentoId,
        departamentosPermitidosIds: undefined,
      });
      sendSuccess(res, inspectores, "Inspectores activos recuperados exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async syncOfflineBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { items } = req.body;
      const terminal = req.terminal!;

      const resultado = await inspeccionesService.sincronizarLoteOffline({
        items,
        terminal,
        reqInfo: reqInfoDe(req),
      });

      sendSuccess(res, resultado, "Lote de capturas offline procesado");
    } catch (error) {
      next(error);
    }
  }
}

export const inspeccionesController = new InspeccionesController();
