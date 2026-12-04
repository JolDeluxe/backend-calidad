import { Router, type Request, type Response, type NextFunction } from "express";
import { authenticate, requirePermission, requireRole } from "../../middlewares/auth";
import { validate } from "../../middlewares/validate";
import { ForbiddenError, UnauthorizedError } from "../../utils/errors";
import { permissionsService } from "../auth/services/permissions.service";
import { datosGController } from "./datos-g.controller";
import {
  guardarConfiguracionVigenciaBodySchema,
  guardarProduccionSemanalBodySchema,
  semanaQuerySchema,
} from "./datos-g.schema";

const requireAnyPermission = (codigos: string[]) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Usuario no autenticado");
      }
      const efectivos = await permissionsService.getPermisosEfectivos(req.user.usuarioId);
      const set = new Set(efectivos.permisos);
      const autorizado = codigos.some((c) => set.has(c));
      if (!autorizado) {
        throw new ForbiddenError(
          `Acceso denegado: se requiere al menos uno de los permisos [${codigos.join(", ")}]`
        );
      }
      next();
    } catch (error) {
      next(error);
    }
  };
};

const router = Router();

router.use(authenticate);
router.use(requireRole(["SUPER_ADMIN"]));

// Contexto operativo y capacidades efectivas del usuario
router.get(
  "/contexto",
  requirePermission("reportes.consultar"),
  (req, res, next) => datosGController.getContexto(req, res, next)
);

// Vista principal: Acumulado Semanal (4 semanas, S vs S-1, acumulados, metas, Top 3 y pendientes)
router.get(
  "/acumulado-semanal",
  requirePermission("reportes.consultar"),
  validate({ query: semanaQuerySchema }),
  (req, res, next) => datosGController.getAcumuladoSemanal(req, res, next)
);

// Consulta y registro/corrección de producción semanal manual
router.get(
  "/produccion-semanal",
  requirePermission("reportes.consultar"),
  validate({ query: semanaQuerySchema }),
  (req, res, next) => datosGController.getProduccionSemanal(req, res, next)
);

router.put(
  "/produccion-semanal",
  requireAnyPermission([
    "produccion_semanal.capturar",
    "produccion_semanal.corregir_cerrada",
  ]),
  validate({ body: guardarProduccionSemanalBodySchema }),
  (req, res, next) => datosGController.putProduccionSemanal(req, res, next)
);

// Administración de metas, departamentos incluidos y orden mediante vigencias semanales
router.get(
  "/configuracion",
  requirePermission("reportes.consultar"),
  validate({ query: semanaQuerySchema }),
  (req, res, next) => datosGController.getConfiguracion(req, res, next)
);

router.put(
  "/configuracion",
  requirePermission("reportes.configurar_metricas"),
  validate({ body: guardarConfiguracionVigenciaBodySchema }),
  (req, res, next) => datosGController.putConfiguracion(req, res, next)
);

export const datosGRouter = router;
