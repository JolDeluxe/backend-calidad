import type { Request, Response, NextFunction } from "express";
import { sendSuccess } from "../../utils/response";
import { kpisService } from "./kpis.service";

export class KpisController {
  async getResumenSemana(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = req.query as unknown as {
        anioIso?: number;
        semanaIso?: number;
        departamentoId?: number;
        lineaId?: number;
      };
      const data = await kpisService.obtenerKpisSemana({
        anioIso: q.anioIso,
        semanaIso: q.semanaIso,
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
}

export const kpisController = new KpisController();
