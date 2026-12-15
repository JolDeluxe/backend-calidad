-- AlterTable
ALTER TABLE `defectos` ADD COLUMN `linea_exclusiva` VARCHAR(10) NULL;

-- CreateIndex
CREATE INDEX `defectos_linea_exclusiva_idx` ON `defectos`(`linea_exclusiva`);
