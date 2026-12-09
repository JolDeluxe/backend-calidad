import { Router } from "express";
import { authenticate, requirePermission, requireRole } from "../../middlewares/auth";
import { validate } from "../../middlewares/validate";
import { kpisController } from "./kpis.controller";
import { kpisSemanaQuerySchema } from "./kpis.schema";

const router = Router();

router.use(authenticate);
router.use(requireRole(["SUPER_ADMIN", "ADMIN", "COORD", "VISUALIZADOR"]));

router.get(
  "/semana",
  requirePermission("reportes.consultar"),
  validate({ query: kpisSemanaQuerySchema }),
  (req, res, next) => kpisController.getResumenSemana(req, res, next)
);

export const kpisRouter = router;
