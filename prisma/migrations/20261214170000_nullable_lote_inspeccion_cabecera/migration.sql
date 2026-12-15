-- AlterTable: permitir inspecciones históricas sin lote/lista asociados sin inventar N/A ni LOTE-*
ALTER TABLE `inspecciones_cabecera`
  MODIFY COLUMN `lote_id` INTEGER NULL,
  ADD COLUMN `modelo_texto` VARCHAR(30) NULL;

-- CreateIndex
CREATE INDEX `inspecciones_cabecera_modelo_texto_idx` ON `inspecciones_cabecera`(`modelo_texto`);
