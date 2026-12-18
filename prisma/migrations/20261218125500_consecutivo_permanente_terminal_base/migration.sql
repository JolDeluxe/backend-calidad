-- ============================================================================
-- Migración aditiva — Fase 2: Consecutivo permanente por serie de terminal
-- ============================================================================
-- 100% aditiva y compatible con datos y consultas existentes (WEB y LEGACY).
-- No elimina, renombra ni altera columnas, relaciones o restricciones previas.
-- ============================================================================

-- 1. Crear tabla de contadores por serie lógica de terminal
CREATE TABLE `consecutivos_series` (
    `codigo` VARCHAR(40) NOT NULL,
    `nombre` VARCHAR(100) NOT NULL,
    `ultimo_consecutivo` INT UNSIGNED NOT NULL DEFAULT 0,
    `fecha_creacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `fecha_actualizacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`codigo`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 2. Agregar referencia explícita de serie lógica en terminales (nullable en transición)
ALTER TABLE `terminales`
    ADD COLUMN `serie_consecutivo` VARCHAR(40) NULL AFTER `departamento_id`,
    ADD INDEX `terminales_serie_consecutivo_idx`(`serie_consecutivo`),
    ADD CONSTRAINT `terminales_serie_consecutivo_fkey`
        FOREIGN KEY (`serie_consecutivo`) REFERENCES `consecutivos_series`(`codigo`)
        ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3. Agregar codigo_publico (UUID), serie_consecutivo y consecutivo_terminal en inspecciones_detalle
ALTER TABLE `inspecciones_detalle`
    ADD COLUMN `codigo_publico` VARCHAR(36) NULL AFTER `id`,
    ADD COLUMN `serie_consecutivo` VARCHAR(40) NULL AFTER `inspeccion_id`,
    ADD COLUMN `consecutivo_terminal` INT UNSIGNED NULL AFTER `serie_consecutivo`;

-- 4. Poblar codigo_publico único para el 100% de registros existentes (WEB y LEGACY)
UPDATE `inspecciones_detalle`
SET `codigo_publico` = UUID()
WHERE `codigo_publico` IS NULL;

-- 5. Endurecer NOT NULL, índices únicos y clave foránea sobre inspecciones_detalle
ALTER TABLE `inspecciones_detalle`
    MODIFY COLUMN `codigo_publico` VARCHAR(36) NOT NULL,
    ADD UNIQUE INDEX `inspecciones_detalle_codigo_publico_key`(`codigo_publico`),
    ADD UNIQUE INDEX `unique_serie_consecutivo_terminal`(`serie_consecutivo`, `consecutivo_terminal`),
    ADD INDEX `inspecciones_detalle_consecutivo_terminal_idx`(`consecutivo_terminal`),
    ADD CONSTRAINT `inspecciones_detalle_serie_consecutivo_fkey`
        FOREIGN KEY (`serie_consecutivo`) REFERENCES `consecutivos_series`(`codigo`)
        ON DELETE RESTRICT ON UPDATE CASCADE;
