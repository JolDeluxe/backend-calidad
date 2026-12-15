import { Router } from "express";
import { authenticate, requirePermission, requireRole } from "../../middlewares/auth";
import { validate } from "../../middlewares/validate";
import { kpisController } from "./kpis.controller";
import {
  calidadCscQuerySchema,
  guardarCalidadCscBodySchema,
  kpisSemanaQuerySchema,
  sincronizarArchivosEstadoQuerySchema,
} from "./kpis.schema";

const router = Router();

router.use(authenticate);
router.use(requireRole(["SUPER_ADMIN", "ADMIN", "COORD", "VISUALIZADOR", "INSPECTOR_ADMIN"]));

router.get(
  "/semana",
  requirePermission("reportes.consultar"),
  validate({ query: kpisSemanaQuerySchema }),
  (req, res, next) => kpisController.getResumenSemana(req, res, next)
);

router.get(
  "/calidad-csc",
  requirePermission("reportes.consultar"),
  validate({ query: calidadCscQuerySchema }),
  (req, res, next) => kpisController.getCalidadCsc(req, res, next)
);

router.put(
  "/calidad-csc",
  requireRole(["SUPER_ADMIN", "ADMIN", "COORD", "INSPECTOR_ADMIN"]),
  validate({ body: guardarCalidadCscBodySchema }),
  (req, res, next) => kpisController.putCalidadCsc(req, res, next)
);

router.post(
  "/sincronizar-archivos",
  requireRole(["SUPER_ADMIN", "ADMIN", "COORD", "INSPECTOR_ADMIN"]),
  (req, res, next) => kpisController.postSincronizarArchivos(req, res, next)
);

router.get(
  "/sincronizar-archivos/estado",
  requirePermission("reportes.consultar"),
  validate({ query: sincronizarArchivosEstadoQuerySchema }),
  (req, res, next) => kpisController.getEstadoSincronizacionArchivos(req, res, next)
);

export const kpisRouter = router;
