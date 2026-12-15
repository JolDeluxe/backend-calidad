import { Router } from "express";
import { authenticate, requireRole } from "../../middlewares/auth";
import { validate } from "../../middlewares/validate";
import { datosGController } from "./datos-g.controller";
import {
  guardarConfiguracionVigenciaBodySchema,
  guardarProduccionSemanalBodySchema,
  semanaQuerySchema,
} from "./datos-g.schema";

const ROLES_DATOS_G = ["SUPER_ADMIN", "ADMIN", "COORD", "INSPECTOR_ADMIN"];

const router = Router();

router.use(authenticate);
router.use(requireRole(ROLES_DATOS_G));

// Contexto operativo y capacidades efectivas del usuario
router.get(
  "/contexto",
  (req, res, next) => datosGController.getContexto(req, res, next)
);

// Vista principal: Acumulado Semanal (4 semanas, S vs S-1, acumulados, metas, Top 3 y pendientes)
router.get(
  "/acumulado-semanal",
  validate({ query: semanaQuerySchema }),
  (req, res, next) => datosGController.getAcumuladoSemanal(req, res, next)
);

// Consulta y registro/corrección de producción semanal manual
router.get(
  "/produccion-semanal",
  validate({ query: semanaQuerySchema }),
  (req, res, next) => datosGController.getProduccionSemanal(req, res, next)
);

router.put(
  "/produccion-semanal",
  validate({ body: guardarProduccionSemanalBodySchema }),
  (req, res, next) => datosGController.putProduccionSemanal(req, res, next)
);

// Administración de metas, departamentos incluidos y orden mediante vigencias semanales
router.get(
  "/configuracion",
  validate({ query: semanaQuerySchema }),
  (req, res, next) => datosGController.getConfiguracion(req, res, next)
);

router.put(
  "/configuracion",
  validate({ body: guardarConfiguracionVigenciaBodySchema }),
  (req, res, next) => datosGController.putConfiguracion(req, res, next)
);

export const datosGRouter = router;
