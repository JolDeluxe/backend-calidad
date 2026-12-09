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
}

export const kpisController = new KpisController();
