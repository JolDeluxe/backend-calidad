-- CreateTable
CREATE TABLE `calidad_csc_semanal` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `anio_iso` INTEGER NOT NULL,
    `semana_iso` INTEGER NOT NULL,
    `year_week` INTEGER NOT NULL,
    `total_rechazos` INTEGER NOT NULL,
    `pares_sin_incidencia` INTEGER NOT NULL,
    `creado_por` INTEGER NOT NULL,
    `fecha_creacion` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actualizado_por` INTEGER NULL,
    `fecha_actualizacion` DATETIME(3) NOT NULL,

    UNIQUE INDEX `calidad_csc_semanal_year_week_key`(`year_week`),
    INDEX `calidad_csc_semanal_creado_por_idx`(`creado_por`),
    INDEX `calidad_csc_semanal_actualizado_por_idx`(`actualizado_por`),
    UNIQUE INDEX `calidad_csc_semanal_anio_iso_semana_iso_key`(`anio_iso`, `semana_iso`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `calidad_csc_semanal` ADD CONSTRAINT `calidad_csc_semanal_creado_por_fkey` FOREIGN KEY (`creado_por`) REFERENCES `usuarios`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `calidad_csc_semanal` ADD CONSTRAINT `calidad_csc_semanal_actualizado_por_fkey` FOREIGN KEY (`actualizado_por`) REFERENCES `usuarios`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
