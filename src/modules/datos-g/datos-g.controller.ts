import type { Request, Response, NextFunction } from "express";
import { sendSuccess } from "../../utils/response";
import { UnauthorizedError } from "../../utils/errors";
import type { AuditContext } from "../audit/services/audit.service";
import type {
  GuardarConfiguracionVigenciaBody,
  GuardarProduccionSemanalBody,
  SemanaQueryInput,
} from "./datos-g.schema";
import {
  acumuladoSemanalService,
  produccionSemanalService,
} from "./services";

function construirContextoAuditoria(req: Request): AuditContext {
  const ip =
    (typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",")[0]?.trim()
      : undefined) || req.socket.remoteAddress;

  return {
    usuarioId: req.user?.usuarioId,
    usuarioNombre: req.user?.usuario,
    rolCodigo: req.user?.rolCodigo,
    terminalId: req.terminal?.id,
    ipOrigen: ip ? ip.slice(0, 45) : undefined,
    agenteUsuario: req.headers["user-agent"]?.slice(0, 255),
    requestId:
      typeof req.headers["x-request-id"] === "string"
        ? req.headers["x-request-id"]
        : undefined,
    correlationId:
      typeof req.headers["x-correlation-id"] === "string"
        ? req.headers["x-correlation-id"]
        : undefined,
    metodoHttp: req.method,
    rutaHttp: req.originalUrl,
  };
}

export class DatosGController {
  async getContexto(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError("Usuario no autenticado");
      const data = await produccionSemanalService.obtenerContextoInicial(req.user.usuarioId);
      sendSuccess(res, data, "Contexto operativo de Datos G obtenido exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async getAcumuladoSemanal(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError("Usuario no autenticado");
      const query = req.query as unknown as SemanaQueryInput;
      const semanasVentana = query.semanasVentana
        ? query.semanasVentana
            .split(",")
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isInteger(n) && n >= 1 && n <= 53)
        : undefined;
      const data = await acumuladoSemanalService.obtenerAcumuladoSemanal({
        usuarioId: req.user.usuarioId,
        anioIso: query.anioIso,
        semanaIso: query.semanaIso,
        lineaId: query.lineaId,
        semanasVentana,
      });
      sendSuccess(res, data, "Acumulado semanal calculado exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async getProduccionSemanal(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as SemanaQueryInput;
      const data = await produccionSemanalService.consultarProduccionSemana({
        anioIso: query.anioIso,
        semanaIso: query.semanaIso,
        lineaId: query.lineaId,
      });
      sendSuccess(res, data, "Producción semanal obtenida exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async putProduccionSemanal(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError("Usuario no autenticado");
      const body = req.body as GuardarProduccionSemanalBody;
      const data = await produccionSemanalService.guardarProduccionSemanal(
        body,
        req.user.usuarioId,
        construirContextoAuditoria(req)
      );
      sendSuccess(res, data, "Producción semanal guardada exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async getConfiguracion(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as SemanaQueryInput;
      const data = await produccionSemanalService.consultarConfiguracionReporte({
        anioIso: query.anioIso,
        semanaIso: query.semanaIso,
        lineaId: query.lineaId,
      });
      sendSuccess(res, data, "Configuración vigente del reporte obtenida exitosamente");
    } catch (error) {
      next(error);
    }
  }

  async putConfiguracion(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError("Usuario no autenticado");
      const body = req.body as GuardarConfiguracionVigenciaBody;
      const data = await produccionSemanalService.guardarConfiguracionVigencia(
        body,
        req.user.usuarioId,
        construirContextoAuditoria(req)
      );
      sendSuccess(res, data, "Configuración de métricas guardada exitosamente");
    } catch (error) {
      next(error);
    }
  }
}

export const datosGController = new DatosGController();
