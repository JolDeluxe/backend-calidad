-- ============================================================================
-- MIGRACIÓN: 20261202130700_add_metricas_semanales_y_cierres
-- ESTRUCTURA PARA REPORTE DE ACUMULADO SEMANAL, CIERRES Y VIGENCIAS DE METAS
-- Compatible con MySQL 8.0 y MySQL 8.4 (InnoDB, utf8mb4_unicode_ci)
-- ============================================================================

-- 1. Entidad independiente de cierre semanal operativo de Calidad (Miércoles a Martes)
CREATE TABLE `cierres_semanales_calidad` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `anio_iso` INTEGER NOT NULL,
    `semana_iso` INTEGER NOT NULL,
    `year_week` INTEGER NOT NULL,
    `estado` ENUM('ABIERTA', 'CERRADA') NOT NULL DEFAULT 'ABIERTA',
    `cerrada_por` INTEGER NULL,
    `cerrada_en` DATETIME(3) NULL,
    `reabierta_por` INTEGER NULL,
    `reabierta_en` DATETIME(3) NULL,
    `motivo_ultimo_cambio` VARCHAR(255) NULL,
    `notas` VARCHAR(255) NULL,
    `creado_por` INTEGER NOT NULL,
    `fecha_creacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actualizado_por` INTEGER NULL,
    `fecha_actualizacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `cierres_semanales_calidad_year_week_key`(`year_week`),
    UNIQUE INDEX `cierres_semanales_calidad_anio_iso_semana_iso_key`(`anio_iso`, `semana_iso`),
    INDEX `cierres_semanales_calidad_estado_idx`(`estado`),
    INDEX `cierres_semanales_calidad_creado_por_idx`(`creado_por`),
    INDEX `cierres_semanales_calidad_actualizado_por_idx`(`actualizado_por`),
    INDEX `cierres_semanales_calidad_cerrada_por_idx`(`cerrada_por`),
    INDEX `cierres_semanales_calidad_reabierta_por_idx`(`reabierta_por`),
    CONSTRAINT `chk_cierre_semana_rango` CHECK (`semana_iso` >= 1 AND `semana_iso` <= 53),
    CONSTRAINT `chk_cierre_year_week_consistente` CHECK (`year_week` = (`anio_iso` * 100 + `semana_iso`)),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 2. Captura manual de producción semanal por departamento (catalogado o referencia externa histórica)
CREATE TABLE `produccion_semanal_departamentos` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `anio_iso` INTEGER NOT NULL,
    `semana_iso` INTEGER NOT NULL,
    `year_week` INTEGER NOT NULL,
    `clave_depto_reporte` VARCHAR(80) NOT NULL,
    `departamento_id` INTEGER NULL,
    `departamento_codigo_externo` VARCHAR(60) NULL,
    `departamento_nombre_externo` VARCHAR(100) NULL,
    `produccion_pares` INTEGER NOT NULL,
    `notas` VARCHAR(255) NULL,
    `creado_por` INTEGER NOT NULL,
    `fecha_creacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actualizado_por` INTEGER NULL,
    `fecha_actualizacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `produccion_semanal_departamentos_anio_iso_semana_iso_clave_d_key`(`anio_iso`, `semana_iso`, `clave_depto_reporte`),
    UNIQUE INDEX `produccion_semanal_departamentos_year_week_clave_depto_repor_key`(`year_week`, `clave_depto_reporte`),
    INDEX `produccion_semanal_departamentos_year_week_idx`(`year_week`),
    INDEX `produccion_semanal_departamentos_departamento_id_idx`(`departamento_id`),
    INDEX `produccion_semanal_departamentos_creado_por_idx`(`creado_por`),
    INDEX `produccion_semanal_departamentos_actualizado_por_idx`(`actualizado_por`),
    CONSTRAINT `chk_prod_semana_rango` CHECK (`semana_iso` >= 1 AND `semana_iso` <= 53),
    CONSTRAINT `chk_prod_year_week_consistente` CHECK (`year_week` = (`anio_iso` * 100 + `semana_iso`)),
    CONSTRAINT `chk_prod_pares_no_negativo` CHECK (`produccion_pares` >= 0),
    CONSTRAINT `chk_prod_clave_no_vacia` CHECK (CHAR_LENGTH(TRIM(`clave_depto_reporte`)) > 0),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 3. Configuración versionada por vigencia semanal (metas, visibilidad y orden del reporte)
CREATE TABLE `configuracion_reporte_depto_vigencias` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `clave_depto_reporte` VARCHAR(80) NOT NULL,
    `departamento_id` INTEGER NULL,
    `departamento_codigo_externo` VARCHAR(60) NULL,
    `departamento_nombre_externo` VARCHAR(100) NULL,
    `anio_iso_vigencia` INTEGER NOT NULL,
    `semana_iso_vigencia` INTEGER NOT NULL,
    `vigente_desde_year_week` INTEGER NOT NULL,
    `incluir_en_reporte` BOOLEAN NOT NULL DEFAULT true,
    `orden_reporte` INTEGER NOT NULL DEFAULT 0,
    `meta_defecto_pct` DECIMAL(5, 2) NULL,
    `motivo` VARCHAR(255) NOT NULL,
    `creado_por` INTEGER NOT NULL,
    `fecha_creacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actualizado_por` INTEGER NULL,
    `fecha_actualizacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `configuracion_reporte_depto_vigencias_clave_depto_reporte_vi_key`(`clave_depto_reporte`, `vigente_desde_year_week`),
    UNIQUE INDEX `configuracion_reporte_depto_vigencias_clave_depto_reporte_an_key`(`clave_depto_reporte`, `anio_iso_vigencia`, `semana_iso_vigencia`),
    INDEX `configuracion_reporte_depto_vigencias_vigente_desde_year_wee_idx`(`vigente_desde_year_week`),
    INDEX `configuracion_reporte_depto_vigencias_departamento_id_idx`(`departamento_id`),
    INDEX `configuracion_reporte_depto_vigencias_creado_por_idx`(`creado_por`),
    INDEX `configuracion_reporte_depto_vigencias_actualizado_por_idx`(`actualizado_por`),
    CONSTRAINT `chk_cfg_semana_rango` CHECK (`semana_iso_vigencia` >= 1 AND `semana_iso_vigencia` <= 53),
    CONSTRAINT `chk_cfg_year_week_consistente` CHECK (`vigente_desde_year_week` = (`anio_iso_vigencia` * 100 + `semana_iso_vigencia`)),
    CONSTRAINT `chk_cfg_meta_rango` CHECK (`meta_defecto_pct` IS NULL OR (`meta_defecto_pct` >= 0 AND `meta_defecto_pct` <= 100)),
    CONSTRAINT `chk_cfg_clave_no_vacia` CHECK (CHAR_LENGTH(TRIM(`clave_depto_reporte`)) > 0),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 4. Claves foráneas de cierres_semanales_calidad (ON DELETE RESTRICT preserva autoría histórica)
ALTER TABLE `cierres_semanales_calidad`
    ADD CONSTRAINT `cierres_semanales_calidad_creado_por_fkey`
    FOREIGN KEY (`creado_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `cierres_semanales_calidad`
    ADD CONSTRAINT `cierres_semanales_calidad_actualizado_por_fkey`
    FOREIGN KEY (`actualizado_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `cierres_semanales_calidad`
    ADD CONSTRAINT `cierres_semanales_calidad_cerrada_por_fkey`
    FOREIGN KEY (`cerrada_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `cierres_semanales_calidad`
    ADD CONSTRAINT `cierres_semanales_calidad_reabierta_por_fkey`
    FOREIGN KEY (`reabierta_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 5. Claves foráneas de produccion_semanal_departamentos (ON DELETE RESTRICT preserva histórico)
ALTER TABLE `produccion_semanal_departamentos`
    ADD CONSTRAINT `produccion_semanal_departamentos_departamento_id_fkey`
    FOREIGN KEY (`departamento_id`) REFERENCES `departamentos`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `produccion_semanal_departamentos`
    ADD CONSTRAINT `produccion_semanal_departamentos_creado_por_fkey`
    FOREIGN KEY (`creado_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `produccion_semanal_departamentos`
    ADD CONSTRAINT `produccion_semanal_departamentos_actualizado_por_fkey`
    FOREIGN KEY (`actualizado_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 6. Claves foráneas de configuracion_reporte_depto_vigencias (ON DELETE RESTRICT preserva histórico)
ALTER TABLE `configuracion_reporte_depto_vigencias`
    ADD CONSTRAINT `configuracion_reporte_depto_vigencias_departamento_id_fkey`
    FOREIGN KEY (`departamento_id`) REFERENCES `departamentos`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `configuracion_reporte_depto_vigencias`
    ADD CONSTRAINT `configuracion_reporte_depto_vigencias_creado_por_fkey`
    FOREIGN KEY (`creado_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `configuracion_reporte_depto_vigencias`
    ADD CONSTRAINT `configuracion_reporte_depto_vigencias_actualizado_por_fkey`
    FOREIGN KEY (`actualizado_por`) REFERENCES `usuarios`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;
