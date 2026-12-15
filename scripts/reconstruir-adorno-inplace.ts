import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { prisma } from '../src/config/database';
import {
  ARCHIVO_ADORNO_TXT,
  CLAVE_PROHIBIDA_HISTORICA_ADORNO,
  adornoSyncService,
  construirIndiceDefectosAdorno,
  decodificarContenidoAdorno,
  normalizarDeptoCodigoAdorno,
  normalizarTextoAdorno,
  type AdornoParsedRow,
} from '../src/modules/inspecciones/services/adorno-sync.service';
import {
  EQUIVALENCIAS_EXPLICITAS_ADORNO,
  construirIndiceEquivalenciasAdorno,
} from '../src/modules/inspecciones/services/adorno-equivalencias';

interface BackupSnapshot {
  creadoEn: string;
  db: string;
  cabeceras: Array<{
    id: number;
    inspectorId: number;
    inspectorTexto: string | null;
    lineaTexto: string | null;
    eliminadoEn: string | null;
  }>;
  detalles: Array<{
    id: number;
    inspeccionId: number;
    lineaResponsableTexto: string | null;
  }>;
  historicasOrigen: Array<{
    id: number;
    linea: string | null;
    hashFila: string;
    usuarioTexto: string | null;
  }>;
  cabecerasCreadas?: number[];
}

function parseArgs(argv: string[]) {
  const apply = argv.includes('--apply');
  const rollbackIdx = argv.indexOf('--rollback');
  const rollbackPath = rollbackIdx >= 0 ? argv[rollbackIdx + 1] : undefined;
  const backupIdx = argv.indexOf('--backup');
  const backupPath = backupIdx >= 0 ? argv[backupIdx + 1] : undefined;
  const fileIdx = argv.indexOf('--file');
  const filePath = fileIdx >= 0 ? argv[fileIdx + 1] : undefined;
  return { apply, rollbackPath, backupPath, filePath };
}

async function ejecutarRollback(backupPath: string) {
  const raw = fs.readFileSync(backupPath, 'utf8');
  const snap = JSON.parse(raw) as BackupSnapshot;

  await prisma.$transaction(
    async (tx) => {
      for (const c of snap.cabeceras) {
        await tx.inspeccionCabecera.update({
          where: { id: c.id },
          data: {
            inspectorId: c.inspectorId,
            inspectorTexto: c.inspectorTexto,
            lineaTexto: c.lineaTexto,
            eliminadoEn: c.eliminadoEn ? new Date(c.eliminadoEn) : null,
          },
        });
      }
      for (const d of snap.detalles) {
        await tx.inspeccionDetalle.update({
          where: { id: d.id },
          data: {
            inspeccionId: d.inspeccionId,
            lineaResponsableTexto: d.lineaResponsableTexto,
          },
        });
      }
      for (const o of snap.historicasOrigen) {
        await tx.inspeccionHistoricaOrigen.update({
          where: { id: o.id },
          data: {
            linea: o.linea,
            hashFila: o.hashFila,
            usuarioTexto: o.usuarioTexto,
          },
        });
      }
      if (snap.cabecerasCreadas && snap.cabecerasCreadas.length > 0) {
        await tx.inspeccionCabecera.updateMany({
          where: { id: { in: snap.cabecerasCreadas } },
          data: { eliminadoEn: new Date() },
        });
      }
    },
    { maxWait: 30_000, timeout: 120_000 },
  );

  console.log(
    JSON.stringify(
      {
        accion: 'ROLLBACK_COMPLETADO',
        cabecerasRestauradas: snap.cabeceras.length,
        detallesRestaurados: snap.detalles.length,
        historicosRestaurados: snap.historicasOrigen.length,
        cabecerasDesdobladasArchivadas: snap.cabecerasCreadas?.length ?? 0,
      },
      null,
      2,
    ),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.rollbackPath) {
    await ejecutarRollback(args.rollbackPath);
    await prisma.$disconnect();
    return;
  }

  const dbRow = await prisma.$queryRaw<Array<{ db: string }>>`SELECT DATABASE() AS db`;
  const dbName = dbRow[0]?.db ?? '';

  const resolvedFile = args.filePath
    ? path.resolve(args.filePath)
    : adornoSyncService.resolveAdornoFilePath();
  const decoded = decodificarContenidoAdorno(fs.readFileSync(resolvedFile));

  const [departamentosDb, defectosDb, usuariosDb, existingOrigens] = await Promise.all([
    prisma.departamento.findMany({
      where: { eliminadoEn: null },
      select: { id: true, codigo: true, nombre: true, estado: true },
    }),
    prisma.defecto.findMany({
      select: {
        id: true,
        clave: true,
        defecto: true,
        departamentoId: true,
        lineaExclusiva: true,
        activo: true,
        eliminadoEn: true,
      },
    }),
    prisma.usuario.findMany({
      select: { id: true, usuario: true, nombre: true },
    }),
    prisma.inspeccionHistoricaOrigen.findMany({
      where: { archivoOrigen: ARCHIVO_ADORNO_TXT },
      include: {
        detalle: {
          include: {
            inspeccion: {
              select: {
                id: true,
                loteId: true,
                modeloTexto: true,
                inspectorId: true,
                inspectorTexto: true,
                lineaTexto: true,
                fechaInspeccion: true,
                eliminadoEn: true,
              },
            },
          },
        },
      },
      orderBy: { id: 'asc' },
    }),
  ]);

  const deptoMap = new Map<string, number>();
  const deptosOrdenados = [...departamentosDb].sort((a, b) =>
    a.estado === b.estado ? a.id - b.id : a.estado === 'ACTIVO' ? 1 : -1,
  );
  for (const d of deptosOrdenados) {
    deptoMap.set(normalizarDeptoCodigoAdorno(d.codigo), d.id);
    deptoMap.set(normalizarDeptoCodigoAdorno(d.nombre), d.id);
  }
  const adornoDeptoId = deptoMap.get('ADORNO') ?? 11;
  const acabadoDeptoId = deptoMap.get('ACABADO') ?? -1;

  const indicePorNombre = construirIndiceDefectosAdorno(defectosDb);
  const indicePorClave = new Map(
    defectosDb
      .filter((d) => d.clave !== CLAVE_PROHIBIDA_HISTORICA_ADORNO)
      .map((d) => [d.clave, d]),
  );
  const indiceEquivalencias = construirIndiceEquivalenciasAdorno(EQUIVALENCIAS_EXPLICITAS_ADORNO);

  const parsed = adornoSyncService.parseContent({
    contentLatin1: decoded.contenido,
    deptoMap,
    indicePorNombre,
    indicePorClave,
    indiceEquivalencias,
    adornoDeptoId,
    acabadoDeptoId,
  });

  if (parsed.pendientes.length > 0) {
    throw new Error(`Existen ${parsed.pendientes.length} filas pendientes en TXT; abortando.`);
  }

  const userMap = new Map<string, number>();
  for (const u of usuariosDb) {
    userMap.set(normalizarTextoAdorno(u.nombre), u.id);
    userMap.set(normalizarTextoAdorno(u.usuario), u.id);
  }
  const superAdminId =
    usuariosDb.find((u) => u.usuario === 'super.admin' || u.usuario === 'admin')?.id ??
    usuariosDb[0]?.id ??
    1;

  const origByKey = new Map<string, (typeof existingOrigens)[number]>();
  for (const o of existingOrigens) {
    if (o.noOriginal) origByKey.set(`${o.anioOrigen}|${o.noOriginal}`, o);
  }

  type MatchedItem = {
    row: AdornoParsedRow;
    orig: (typeof existingOrigens)[number];
    det: NonNullable<(typeof existingOrigens)[number]['detalle']>;
    cab: NonNullable<NonNullable<(typeof existingOrigens)[number]['detalle']>['inspeccion']>;
    groupKey: string;
    targetInspectorId: number;
    targetInspectorTexto: string | null;
  };

  const matched: MatchedItem[] = [];
  const sinMatch: string[] = [];

  for (const row of parsed.validRows) {
    const anio = row.fechaParseada.getUTCFullYear();
    const orig = origByKey.get(`${anio}|${row.noOriginal}`);
    if (!orig || !orig.detalle || !orig.detalle.inspeccion) {
      sinMatch.push(row.noOriginal);
      continue;
    }
    const targetInspectorId = userMap.get(normalizarTextoAdorno(row.usuarioTexto)) ?? superAdminId;
    const targetInspectorTexto = row.usuarioTexto ? row.usuarioTexto.substring(0, 150) : null;
    const normUsr = normalizarTextoAdorno(row.usuarioTexto);
    const loteKey = orig.detalle.inspeccion.loteId ?? 'SIN_LOTE';
    const groupKey = `${loteKey}|${row.modelo}|${targetInspectorId}|${normUsr}|${adornoDeptoId}|${row.fechaIso}|${row.lineaCapturaAdorno ?? ''}`;
    matched.push({
      row,
      orig,
      det: orig.detalle,
      cab: orig.detalle.inspeccion,
      groupKey,
      targetInspectorId,
      targetInspectorTexto,
    });
  }

  if (sinMatch.length > 0 || matched.length !== existingOrigens.length) {
    throw new Error(
      `Desfase de conteo: matched=${matched.length}, existingOrigens=${existingOrigens.length}, sinMatch=${sinMatch.length}`,
    );
  }

  // Planificar asignación de cabeceras sin borrar detalles ni históricos
  const groups = new Map<string, MatchedItem[]>();
  for (const item of matched) {
    const arr = groups.get(item.groupKey);
    if (arr) arr.push(item);
    else groups.set(item.groupKey, [item]);
  }

  const allCabsMap = new Map<number, MatchedItem['cab']>();
  for (const m of matched) {
    allCabsMap.set(m.cab.id, m.cab);
  }

  const claimedCabIds = new Set<number>();
  const groupCabPlan = new Map<
    string,
    {
      reuseCabId: number | null;
      items: MatchedItem[];
    }
  >();

  // Primera pasada: asignar a cada grupo una cabecera existente aún libre que pertenezca a sus propios detalles
  for (const [gKey, items] of groups.entries()) {
    const candidateIds = Array.from(new Set(items.map((i) => i.cab.id))).sort((a, b) => a - b);
    const freeId = candidateIds.find((id) => !claimedCabIds.has(id)) ?? null;
    if (freeId !== null) claimedCabIds.add(freeId);
    groupCabPlan.set(gKey, { reuseCabId: freeId, items });
  }

  const reusableCount = Array.from(groupCabPlan.values()).filter((g) => g.reuseCabId !== null).length;
  const newHeadersNeeded = groups.size - reusableCount;
  const emptyHeadersToSoftArchive = allCabsMap.size - reusableCount;
  const detailsReassigned = matched.filter(
    (m) => groupCabPlan.get(m.groupKey)?.reuseCabId !== m.cab.id,
  ).length;

  console.log(
    JSON.stringify(
      {
        modo: args.apply ? 'APPLY' : 'DRY_RUN',
        db: dbName,
        detallesTotales: matched.length,
        cabecerasActuales: allCabsMap.size,
        gruposDestino: groups.size,
        cabecerasReutilizadas: reusableCount,
        cabecerasNuevasPorDesdoble: newHeadersNeeded,
        cabecerasVaciasASoftArchive: emptyHeadersToSoftArchive,
        detallesReenlazadosSinBorrar: detailsReassigned,
        borradosFisicosDetalles: 0,
        borradosFisicosHistoricos: 0,
      },
      null,
      2,
    ),
  );

  if (!args.apply) {
    await prisma.$disconnect();
    return;
  }

  const snap: BackupSnapshot = {
    creadoEn: new Date().toISOString(),
    db: dbName,
    cabeceras: Array.from(allCabsMap.values()).map((c) => ({
      id: c.id,
      inspectorId: c.inspectorId,
      inspectorTexto: c.inspectorTexto,
      lineaTexto: c.lineaTexto,
      eliminadoEn: c.eliminadoEn ? c.eliminadoEn.toISOString() : null,
    })),
    detalles: matched.map((m) => ({
      id: m.det.id,
      inspeccionId: m.det.inspeccionId,
      lineaResponsableTexto: m.det.lineaResponsableTexto,
    })),
    historicasOrigen: matched.map((m) => ({
      id: m.orig.id,
      linea: m.orig.linea,
      hashFila: m.orig.hashFila,
      usuarioTexto: m.orig.usuarioTexto,
    })),
    cabecerasCreadas: [],
  };

  if (args.backupPath) {
    fs.mkdirSync(path.dirname(args.backupPath), { recursive: true });
    fs.writeFileSync(args.backupPath, JSON.stringify(snap, null, 2), 'utf8');
  }

  const createdHeaderIds: number[] = [];

  await prisma.$transaction(
    async (tx) => {
      for (const [, plan] of groupCabPlan.entries()) {
        const rep = plan.items[0]!;
        let targetCabId = plan.reuseCabId;

        if (targetCabId !== null) {
          await tx.inspeccionCabecera.update({
            where: { id: targetCabId },
            data: {
              inspectorId: rep.targetInspectorId,
              inspectorTexto: rep.targetInspectorTexto,
              lineaTexto: rep.row.lineaCapturaAdorno,
              eliminadoEn: null,
              actualizadoPor: superAdminId,
            },
          });
        } else {
          const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
          const folio = `ADO-${rep.row.fechaIso.replace(/-/g, '')}-${rand}`.substring(0, 30);
          const created = await tx.inspeccionCabecera.create({
            data: {
              folio,
              loteId: rep.cab.loteId,
              modeloTexto: rep.row.modelo.substring(0, 30),
              inspectorId: rep.targetInspectorId,
              inspectorTexto: rep.targetInspectorTexto,
              departamentoAuditoriaId: adornoDeptoId,
              lineaId: null,
              lineaTexto: rep.row.lineaCapturaAdorno,
              horma: null,
              fechaInspeccion: rep.row.fechaParseada,
              estado: 'RECHAZADO',
              procedencia: 'LEGACY',
              notas: 'Sincronización Adorno (Df_Ado.txt)',
              creadoPor: superAdminId,
            },
            select: { id: true },
          });
          targetCabId = created.id;
          createdHeaderIds.push(targetCabId);
        }

        for (const item of plan.items) {
          await tx.inspeccionHistoricaOrigen.update({
            where: { id: item.orig.id },
            data: {
              linea: item.row.lineaTxt,
              hashFila: item.row.hashFila,
              usuarioTexto: item.row.usuarioTexto || null,
            },
          });

          await tx.inspeccionDetalle.update({
            where: { id: item.det.id },
            data: {
              ...(item.det.inspeccionId !== targetCabId ? { inspeccionId: targetCabId } : {}),
              lineaResponsableTexto: item.row.lineaResponsableTexto,
              actualizadoPor: superAdminId,
            },
          });
        }
      }

      const orphanIds = Array.from(allCabsMap.keys()).filter((id) => !claimedCabIds.has(id));
      if (orphanIds.length > 0) {
        // Soft-delete reversible únicamente para cabeceras sin ningún detalle restante
        for (const oldId of orphanIds) {
          const remaining = await tx.inspeccionDetalle.count({
            where: { inspeccionId: oldId, eliminadoEn: null },
          });
          if (remaining === 0) {
            await tx.inspeccionCabecera.update({
              where: { id: oldId },
              data: { eliminadoEn: new Date(), actualizadoPor: superAdminId },
            });
          }
        }
      }
    },
    { maxWait: 30_000, timeout: 120_000 },
  );

  if (args.backupPath) {
    snap.cabecerasCreadas = createdHeaderIds;
    fs.writeFileSync(args.backupPath, JSON.stringify(snap, null, 2), 'utf8');
  }

  console.log('Reconstrucción in-place completada exitosamente. Cabeceras desdobladas creadas:', createdHeaderIds.length);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error('Error en reconstrucción in-place:', err);
  await prisma.$disconnect();
  process.exit(1);
});
