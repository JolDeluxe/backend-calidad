-- Migración aditiva no destructiva:
-- 1) Conservar nombre histórico original en inspecciones_cabecera sin crear cuentas ficticias
-- 2) Conservar la línea responsable (ej. ACABADO L1/L2) separada de la línea de captura en ADORNO

ALTER TABLE `inspecciones_cabecera`
  ADD COLUMN `inspector_texto` VARCHAR(150) NULL;

ALTER TABLE `inspecciones_detalle`
  ADD COLUMN `linea_responsable_texto` VARCHAR(30) NULL;

CREATE INDEX `inspecciones_detalle_def_depto_id_linea_responsable_texto_idx`
  ON `inspecciones_detalle`(`def_depto_id`, `linea_responsable_texto`);
