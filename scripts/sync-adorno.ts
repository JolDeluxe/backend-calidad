import { prisma } from '../src/config/database';
import { adornoSyncService } from '../src/modules/inspecciones/services/adorno-sync.service';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || args.includes('--simular');
  const fileArg = args.find((a) => a.startsWith('--archivo='));
  const filePath = fileArg ? fileArg.split('=')[1]?.trim() : undefined;

  console.log('========================================================================');
  console.log(
    dryRun
      ? 'SIMULACIÓN (DRY-RUN) — SINCRONIZADOR ADORNO (Df_Ado.txt)'
      : 'EJECUCIÓN MANUAL — SINCRONIZADOR ADORNO (Df_Ado.txt)',
  );
  console.log('========================================================================\n');

  const res = await adornoSyncService.sync({ dryRun, filePath });

  console.log(`Estado:                   ${res.estado}`);
  console.log(`Total líneas leídas:      ${res.totalLineasLeidas}`);
  console.log(`Coincidencias exactas:    ${res.coincidenciasExactas}`);
  console.log(`Resueltos por equiv.:     ${res.resueltosPorEquivalencia}`);
  console.log(`Omitidos por regla:       ${res.omitidosPorRegla}`);
  console.log(`Nuevos por insertar:      ${res.nuevosPorInsertar}`);
  console.log(`Ya existentes omitidos:   ${res.yaExistentesOmitidos}`);
  console.log(`Actualizados por cambio:  ${res.actualizadosPorCambio}`);
  console.log(`Ambiguos (pendientes):    ${res.ambiguos}`);
  console.log(`No identificados:         ${res.noIdentificados}`);
  console.log(`Filas incompletas:        ${res.filasIncompletas}`);
  console.log(`Filas error formato:      ${res.filasConErrorFormato}`);

  if (res.mensajeError) {
    console.error(`\nError: ${res.mensajeError}`);
  }

  if (res.resumenPendientesAgrupado.length > 0) {
    console.log('\n--- PENDIENTES / NO IDENTIFICADOS (AGRUPADOS POR TEXTO) ---');
    for (const p of res.resumenPendientesAgrupado.slice(0, 60)) {
      const cand = p.candidatosClaves ? ` [Claves: ${p.candidatosClaves.join(', ')}]` : '';
      console.log(
        `  [${p.motivo}] ${p.defDeptoTexto} | "${p.defectoTexto}" -> ${p.ocurrencias} reg (${p.totalPares} prs)${cand}`,
      );
    }
    if (res.resumenPendientesAgrupado.length > 60) {
      console.log(`  ... y ${res.resumenPendientesAgrupado.length - 60} grupos más.`);
    }
  }
}

main()
  .catch((err) => {
    console.error('Error fatal en sync-adorno:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
