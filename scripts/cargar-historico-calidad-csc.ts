/**
 * Script operativo para cargar el histórico semanal de Calidad Total / CSC (2026, semanas 2..43)
 * en la tabla `calidad_csc_semanal`.
 *
 * Uso:
 *   bun scripts/cargar-historico-calidad-csc.ts --dry-run   # Simulación sin escritura
 *   bun scripts/cargar-historico-calidad-csc.ts             # Inserta / actualiza en BD
 */
import { prisma } from "../src/config/database";

interface FilaHistoricaCsc {
  anioIso: number;
  semanaIso: number;
  produccionTotal: number;
  totalRechazos: number;
}

const HISTORICO_CSC_2026: FilaHistoricaCsc[] = [
  { anioIso: 2026, semanaIso: 2, produccionTotal: 6007, totalRechazos: 653 },
  { anioIso: 2026, semanaIso: 3, produccionTotal: 6002, totalRechazos: 579 },
  { anioIso: 2026, semanaIso: 4, produccionTotal: 6046, totalRechazos: 726 },
  { anioIso: 2026, semanaIso: 5, produccionTotal: 4805, totalRechazos: 574 },
  { anioIso: 2026, semanaIso: 6, produccionTotal: 6010, totalRechazos: 808 },
  { anioIso: 2026, semanaIso: 7, produccionTotal: 6001, totalRechazos: 789 },
  { anioIso: 2026, semanaIso: 8, produccionTotal: 5712, totalRechazos: 1044 },
  { anioIso: 2026, semanaIso: 9, produccionTotal: 5804, totalRechazos: 821 },
  { anioIso: 2026, semanaIso: 10, produccionTotal: 6261, totalRechazos: 878 },
  { anioIso: 2026, semanaIso: 11, produccionTotal: 5033, totalRechazos: 748 },
  { anioIso: 2026, semanaIso: 12, produccionTotal: 5815, totalRechazos: 821 },
  { anioIso: 2026, semanaIso: 13, produccionTotal: 4259, totalRechazos: 605 },
  { anioIso: 2026, semanaIso: 14, produccionTotal: 2427, totalRechazos: 452 },
  { anioIso: 2026, semanaIso: 15, produccionTotal: 6218, totalRechazos: 1259 },
  { anioIso: 2026, semanaIso: 16, produccionTotal: 6105, totalRechazos: 1360 },
  { anioIso: 2026, semanaIso: 17, produccionTotal: 6500, totalRechazos: 1385 },
  { anioIso: 2026, semanaIso: 18, produccionTotal: 4141, totalRechazos: 1345 },
  { anioIso: 2026, semanaIso: 19, produccionTotal: 5802, totalRechazos: 1593 },
  { anioIso: 2026, semanaIso: 20, produccionTotal: 6046, totalRechazos: 1594 },
  { anioIso: 2026, semanaIso: 21, produccionTotal: 5195, totalRechazos: 1170 },
  { anioIso: 2026, semanaIso: 22, produccionTotal: 5442, totalRechazos: 1020 },
  { anioIso: 2026, semanaIso: 23, produccionTotal: 5597, totalRechazos: 755 },
  { anioIso: 2026, semanaIso: 24, produccionTotal: 5088, totalRechazos: 823 },
  { anioIso: 2026, semanaIso: 25, produccionTotal: 4853, totalRechazos: 949 },
  { anioIso: 2026, semanaIso: 26, produccionTotal: 4949, totalRechazos: 1032 },
  { anioIso: 2026, semanaIso: 27, produccionTotal: 6584, totalRechazos: 1042 },
  { anioIso: 2026, semanaIso: 28, produccionTotal: 6435, totalRechazos: 895 },
  { anioIso: 2026, semanaIso: 29, produccionTotal: 6171, totalRechazos: 969 },
  { anioIso: 2026, semanaIso: 30, produccionTotal: 6294, totalRechazos: 1142 },
  { anioIso: 2026, semanaIso: 31, produccionTotal: 5361, totalRechazos: 876 },
  { anioIso: 2026, semanaIso: 32, produccionTotal: 6111, totalRechazos: 801 },
  { anioIso: 2026, semanaIso: 33, produccionTotal: 5873, totalRechazos: 666 },
  { anioIso: 2026, semanaIso: 34, produccionTotal: 5263, totalRechazos: 665 },
  { anioIso: 2026, semanaIso: 35, produccionTotal: 5801, totalRechazos: 568 },
  { anioIso: 2026, semanaIso: 36, produccionTotal: 5263, totalRechazos: 577 },
  { anioIso: 2026, semanaIso: 37, produccionTotal: 5936, totalRechazos: 506 },
  { anioIso: 2026, semanaIso: 38, produccionTotal: 5343, totalRechazos: 407 },
  { anioIso: 2026, semanaIso: 39, produccionTotal: 6599, totalRechazos: 545 },
  { anioIso: 2026, semanaIso: 40, produccionTotal: 5826, totalRechazos: 540 },
  { anioIso: 2026, semanaIso: 41, produccionTotal: 6024, totalRechazos: 519 },
  { anioIso: 2026, semanaIso: 42, produccionTotal: 6004, totalRechazos: 517 },
  { anioIso: 2026, semanaIso: 43, produccionTotal: 6126, totalRechazos: 864 },
];

async function main() {
  const dryRun = process.argv.includes("--dry-run");

  const usuario = await prisma.usuario.findFirst({
    where: {
      estado: "ACTIVO",
      rol: { codigo: "SUPER_ADMIN" },
    },
    orderBy: { id: "asc" },
    select: { id: true, usuario: true, nombre: true },
  });

  if (!usuario) {
    throw new Error("No se encontró un usuario SUPER_ADMIN activo para registrar la carga.");
  }

  let insertados = 0;
  let actualizados = 0;

  for (const fila of HISTORICO_CSC_2026) {
    const paresSinIncidencia = fila.produccionTotal - fila.totalRechazos;
    if (paresSinIncidencia < 0) {
      throw new Error(
        `Semana ${fila.semanaIso}/${fila.anioIso}: totalRechazos (${fila.totalRechazos}) supera produccionTotal (${fila.produccionTotal}).`
      );
    }

    const yearWeek = fila.anioIso * 100 + fila.semanaIso;
    const existente = await prisma.calidadCscSemanal.findUnique({
      where: { yearWeek },
      select: { id: true },
    });

    if (existente) {
      actualizados++;
    } else {
      insertados++;
    }

    if (!dryRun) {
      await prisma.calidadCscSemanal.upsert({
        where: { yearWeek },
        create: {
          anioIso: fila.anioIso,
          semanaIso: fila.semanaIso,
          yearWeek,
          totalRechazos: fila.totalRechazos,
          paresSinIncidencia,
          creadoPor: usuario.id,
        },
        update: {
          totalRechazos: fila.totalRechazos,
          paresSinIncidencia,
          actualizadoPor: usuario.id,
        },
      });
    }
  }

  console.log(
    JSON.stringify(
      {
        modo: dryRun ? "DRY_RUN" : "APLICADO",
        usuario: `${usuario.usuario} (id=${usuario.id})`,
        totalFilas: HISTORICO_CSC_2026.length,
        insertados,
        actualizados,
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error("Error en carga histórica CSC:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
