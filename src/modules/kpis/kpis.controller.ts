import type { Request, Response, NextFunction } from "express";
import { sendSuccess } from "../../utils/response";
import { kpisService } from "./kpis.service";
import { kpisAnalisisModelosService } from "./kpis-analisis-modelos.service";
import type { AnalisisModelosDetalleQuery, AnalisisModelosQuery } from "./kpis.schema";

export class KpisController {
  async getResumenSemana(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as {
        periodo?: "semana" | "mes" | "rango";
        anioIso?: number;
        semanaIso?: number;
        anio?: number;
        mes?: number;
        fechaDesde?: string;
        fechaHasta?: string;
        departamentoId?: number;
        lineaId?: number;
      };
      const data = await kpisService.obtenerKpisSemana({
        periodo: q.periodo,
        anioIso: q.anioIso,
        semanaIso: q.semanaIso,
        anio: q.anio,
        mes: q.mes,
        fechaDesde: q.fechaDesde,
        fechaHasta: q.fechaHasta,
        departamentoId: q.departamentoId,
        lineaId: q.lineaId,
      });
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  async getCalidadCsc(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as {
        anioIso?: number;
        semanaIso?: number;
      };
      const data = await kpisService.obtenerCalidadCsc({
        anioIso: q.anioIso,
        semanaIso: q.semanaIso,
      });
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  async putCalidadCsc(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as {
        anioIso: number;
        semanaIso: number;
        totalRechazos: number;
        paresSinIncidencia: number;
      };
      const data = await kpisService.guardarCalidadCsc({
        ...body,
        usuarioId: req.user!.usuarioId,
      });
      sendSuccess(res, data, "Métricas de calidad CSC guardadas correctamente");
    } catch (error) {
      next(error);
    }
  }

  async postSincronizarArchivos(
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const data = await kpisService.iniciarSincronizacionArchivos();
      sendSuccess(
        res,
        data,
        "Sincronización de archivos iniciada en segundo plano.",
        202
      );
    } catch (error) {
      next(error);
    }
  }

  async getEstadoSincronizacionArchivos(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const q = req.query as unknown as { desde: string; ejecucionId?: string };
      const data = await kpisService.obtenerEstadoSincronizacionArchivos(
        q.desde,
        q.ejecucionId
      );
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  async getAnalisisModelos(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as AnalisisModelosQuery;
      const data = await kpisAnalisisModelosService.obtenerAnalisisModelos({
        periodo: q.periodo,
        anioIso: q.anioIso,
        semanaIso: q.semanaIso,
        anio: q.anio,
        mes: q.mes,
        fechaDesde: q.fechaDesde,
        fechaHasta: q.fechaHasta,
        lineaId: q.lineaId,
        ambito: q.ambito,
        incluirConcentradoSinLote: q.incluirConcentradoSinLote,
        modo: q.modo,
      });
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  async getAnalisisModelosDetalle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as AnalisisModelosDetalleQuery;
      const data = await kpisAnalisisModelosService.obtenerDetalleIncidencias({
        periodo: q.periodo,
        anioIso: q.anioIso,
        semanaIso: q.semanaIso,
        anio: q.anio,
        mes: q.mes,
        fechaDesde: q.fechaDesde,
        fechaHasta: q.fechaHasta,
        lineaId: q.lineaId,
        ambito: q.ambito,
        defectoId: q.defectoId,
        modelo: q.modelo,
        soloConcentradoSinLote: q.soloConcentradoSinLote,
        incluirConcentradoSinLote: q.incluirConcentradoSinLote,
        page: q.page,
        limit: q.limit,
      });
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }
}

export const kpisController = new KpisController();
