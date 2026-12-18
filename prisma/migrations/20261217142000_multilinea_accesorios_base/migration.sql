-- Migración aditiva Fase 1: Soporte multilínea BOTA (PARES) / ACCESORIOS (PIEZAS)
-- IMPORTANTE: Ejecutar únicamente tras respaldo lógico completo de MySQL.
-- Resuelve los IDs de BOTA y ACCESORIOS dinámicamente por `codigo` (nunca asume IDs fijos).

SET @bota_linea_id = (
  SELECT `id` FROM `lineas`
  WHERE UPPER(TRIM(`codigo`)) = 'BOTA' AND `eliminado_en` IS NULL
  ORDER BY `id` ASC
  LIMIT 1
);

-- 1. Unidad de medida en `lineas` (default PARES para preservar BOTA)
ALTER TABLE `lineas`
  ADD COLUMN `unidad_medida` ENUM('PARES', 'PIEZAS') NOT NULL DEFAULT 'PARES' AFTER `descripcion`;

UPDATE `lineas`
  SET `unidad_medida` = 'PIEZAS'
  WHERE UPPER(TRIM(`codigo`)) IN ('ACCESORIOS', 'ACCESORIO');

-- 2. Aislamiento por línea y origen de importación en `produccion_lotes`
ALTER TABLE `produccion_lotes`
  ADD COLUMN `linea_id` INTEGER NOT NULL DEFAULT 1 AFTER `id`,
  ADD COLUMN `origen_importacion` VARCHAR(60) NULL AFTER `linea_id`;

UPDATE `produccion_lotes`
  SET `linea_id` = COALESCE(@bota_linea_id, `linea_id`),
      `origen_importacion` = 'BOTA_CSV'
  WHERE `origen_importacion` IS NULL;

ALTER TABLE `produccion_lotes`
  DROP INDEX `produccion_lotes_lista_lote_unique`,
  ADD UNIQUE INDEX `produccion_lotes_linea_id_lista_lote_key`(`linea_id`, `lista`, `lote`),
  ADD INDEX `produccion_lotes_linea_id_idx`(`linea_id`),
  ADD INDEX `produccion_lotes_origen_importacion_idx`(`origen_importacion`),
  ADD CONSTRAINT `produccion_lotes_linea_id_fkey`
    FOREIGN KEY (`linea_id`) REFERENCES `lineas`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3. Aislamiento por línea en `configuracion_reporte_depto_vigencias` (permite TOTAL_GENERAL independiente)
ALTER TABLE `configuracion_reporte_depto_vigencias`
  ADD COLUMN `linea_id` INTEGER NOT NULL DEFAULT 1 AFTER `id`;

UPDATE `configuracion_reporte_depto_vigencias`
  SET `linea_id` = COALESCE(@bota_linea_id, `linea_id`);

ALTER TABLE `configuracion_reporte_depto_vigencias`
  DROP INDEX `configuracion_reporte_depto_vigencias_clave_depto_reporte_vi_key`,
  DROP INDEX `configuracion_reporte_depto_vigencias_clave_depto_reporte_an_key`,
  ADD UNIQUE INDEX `cfg_rep_depto_vig_linea_clave_vig_key`(`linea_id`, `clave_depto_reporte`, `vigente_desde_year_week`),
  ADD UNIQUE INDEX `cfg_rep_depto_vig_linea_clave_anio_sem_key`(`linea_id`, `clave_depto_reporte`, `anio_iso_vigencia`, `semana_iso_vigencia`),
  ADD INDEX `configuracion_reporte_depto_vigencias_linea_id_idx`(`linea_id`),
  ADD CONSTRAINT `configuracion_reporte_depto_vigencias_linea_id_fkey`
    FOREIGN KEY (`linea_id`) REFERENCES `lineas`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 4. Backfill seguro de `inspecciones_cabecera.linea_id` (registros históricos/web BOTA con NULL -> @bota_linea_id)
-- Preserva intacto `linea_texto` (L1, L2, L3, BOTA, NULL) y `fecha_inspeccion`.
UPDATE `inspecciones_cabecera`
  SET `linea_id` = COALESCE(@bota_linea_id, 1)
  WHERE `linea_id` IS NULL;
