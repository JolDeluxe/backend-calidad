/**
 * Script de diagnóstico (--dry-run) y backfill controlado (--apply) de consecutivos
 * permanentes por serie lógica de terminal para registros WEB existentes.
 *
 * Reglas obligatorias:
 * - Solo procesa registros con inspeccion.procedencia = 'WEB' y consecutivoTerminal IS NULL.
 * - NUNCA modifica registros LEGACY ni inventa números históricos.
 * - NUNCA infiere series por nombre de terminal o departamento.
 * - NUNCA excluye registros silenciosamente (incluye activos, eliminados y de prueba).
 * - El ordenamiento determinista es: fecha_inspeccion ASC, inspeccion_id ASC, detalle_id ASC.
 *
 * Uso:
 *   bun run scripts/backfill-consecutivos-terminales.ts --dry-run
 *   bun run scripts/backfill-consecutivos-terminales.ts --dry-run --mapping-file ./ruta/mapeo.json
 *   bun run scripts/backfill-consecutivos-terminales.ts --apply --mapping-file ./ruta/mapeo.json
 */

import fs from "fs";
import { prisma } from "../src/config/database";

export interface MappingDecisionFile {
  /** Catálogo de series a crear/asegurar en consecutivos_series: { codigo -> nombre } */
  seriesCatalogo?: Record<string, string>;
  /** Mapeo explícito por terminalId -> codigo de serie (o null + justificacion en excluidos) */
  porTerminalId?: Record<string, string>;
  /**
   * Decisiones explícitas para grupos sin terminalId (clave: "NULL|<terminal_texto o NULL>|<depto_codigo>")
   * Valor: codigo de serie o "EXCLUIR_DOCUMENTADO"
   */
  porGrupoSinTerminal?: Record<string, string>;
  /**
   * Decisiones explícitas para excluir terminales de prueba documentadas (terminalId -> motivo)
   */
  terminalesExcluidasDocumentadas?: Record<string, string>;
}

interface DetalleWebRow {
  detalleId: number;
  inspeccionId: number;
  folio: string;
  fechaInspeccion: Date;
  terminalId: number | null;
  terminalNombre: string | null;
  terminalEstado: string | null;
  terminalSerieActual: string | null;
  terminalTexto: string | null;
  deptoAuditoriaCodigo: string;
  eliminado: boolean;
  consecutivoTerminal: number | null;
  serieConsecutivo: string | null;
}

function parseArgs(argv: string[]) {
  const apply = argv.includes("--apply");
  const dryRun = argv.includes("--dry-run") || !apply;
  const mapIdx = argv.indexOf("--mapping-file");
  const mappingFilePath = mapIdx >= 0 ? argv[mapIdx + 1] : undefined;
  return { apply, dryRun, mappingFilePath };
}

function esTerminalDePruebaProbable(nombre: string | null, texto: string | null, estado: string | null): boolean {
  const s = `${nombre ?? ""} ${texto ?? ""}`.toUpperCase();
  if (s.includes("TEST") || s.includes("PC-F45") || s.includes("PHASE2") || s.includes("MATRIZ")) {
    return true;
  }
  return estado === "INACTIVO";
}

function resolverDecisionFila(
  row: DetalleWebRow,
  mapping: MappingDecisionFile | null
): {
  estado: "SERIE_ASIGNADA" | "EXCLUIDO_DOCUMENTADO" | "PENDIENTE_DECISION";
  serieCodigo: string | null;
  motivo: string;
} {
  // 1. Si la terminal ya tiene serie configurada en BD
  if (row.terminalSerieActual) {
    return {
      estado: "SERIE_ASIGNADA",
      serieCodigo: row.terminalSerieActual,
      motivo: "Serie configurada en terminales.serie_consecutivo",
    };
  }

  // 2. Si hay archivo de mapeo aprobado explícitamente
  if (mapping) {
    if (row.terminalId !== null) {
      const tidKey = String(row.terminalId);
      if (mapping.terminalesExcluidasDocumentadas?.[tidKey]) {
        return {
          estado: "EXCLUIDO_DOCUMENTADO",
          serieCodigo: null,
          motivo: mapping.terminalesExcluidasDocumentadas[tidKey],
        };
      }
      if (mapping.porTerminalId?.[tidKey]) {
        return {
          estado: "SERIE_ASIGNADA",
          serieCodigo: mapping.porTerminalId[tidKey],
          motivo: "Mapeo explícito por terminalId",
        };
      }
    } else {
      const grupoKey = `NULL|${row.terminalTexto ?? "NULL"}|${row.deptoAuditoriaCodigo}`;
      const decision = mapping.porGrupoSinTerminal?.[grupoKey];
      if (decision === "EXCLUIR_DOCUMENTADO") {
        return {
          estado: "EXCLUIDO_DOCUMENTADO",
          serieCodigo: null,
          motivo: "Excluido explícitamente en porGrupoSinTerminal",
        };
      }
      if (decision) {
        return {
          estado: "SERIE_ASIGNADA",
          serieCodigo: decision,
          motivo: "Mapeo explícito en porGrupoSinTerminal",
        };
      }
    }
  }

  // 3. Sin inferencia: se reporta como pendiente de decisión explícita
  if (row.terminalId === null) {
    return {
      estado: "PENDIENTE_DECISION",
      serieCodigo: null,
      motivo: "Sin terminal_id: requiere mapeo o exclusión explícita",
    };
  }
  return {
    estado: "PENDIENTE_DECISION",
    serieCodigo: null,
    motivo: `Terminal #${row.terminalId} (${row.terminalNombre ?? "sin nombre"}) sin serie_consecutivo configurada`,
  };
}

async function main() {
  const { apply, dryRun, mappingFilePath } = parseArgs(process.argv.slice(2));
  const mapping: MappingDecisionFile | null = mappingFilePath
    ? (JSON.parse(fs.readFileSync(mappingFilePath, "utf8")) as MappingDecisionFile)
    : null;

  const dbInfo = await prisma.$queryRawUnsafe<Array<{ db: string; host: string }>>(
    "SELECT DATABASE() AS db, @@hostname AS host"
  );
  console.log(`\n====================================================================`);
  console.log(`BACKFILL CONSECUTIVOS TERMINALES (${apply ? "MODO APPLY" : "MODO DRY-RUN (SOLO LECTURA)"})`);
  console.log(`Base de datos: ${dbInfo[0]?.db} @ ${dbInfo[0]?.host}`);
  console.log(`====================================================================\n`);

  // 1. Verificar totales generales WEB vs LEGACY
  const resumenGeneral = await prisma.$queryRawUnsafe<
    Array<{
      procedencia: string;
      total_detalles: bigint;
      ya_numerados: bigint;
      pendientes: bigint;
      eliminados: bigint;
    }>
  >(`
    SELECT
      ic.procedencia,
      COUNT(d.id) AS total_detalles,
      SUM(CASE WHEN d.consecutivo_terminal IS NOT NULL THEN 1 ELSE 0 END) AS ya_numerados,
      SUM(CASE WHEN d.consecutivo_terminal IS NULL THEN 1 ELSE 0 END) AS pendientes,
      SUM(CASE WHEN d.eliminado_en IS NOT NULL OR ic.eliminado_en IS NOT NULL THEN 1 ELSE 0 END) AS eliminados
    FROM inspecciones_detalle d
    INNER JOIN inspecciones_cabecera ic ON ic.id = d.inspeccion_id
    GROUP BY ic.procedencia
    ORDER BY ic.procedencia
  `);

  console.log("1. RESUMEN GENERAL EN BD (LEGACY nunca será modificado):");
  console.table(
    resumenGeneral.map((r) => ({
      procedencia: r.procedencia,
      total_detalles: Number(r.total_detalles),
      ya_numerados: Number(r.ya_numerados),
      pendientes: Number(r.pendientes),
      eliminados: Number(r.eliminados),
    }))
  );

  // 2. Cargar TODOS los registros WEB ordenados deterministamente
  const webRaw = await prisma.inspeccionDetalle.findMany({
    where: {
      inspeccion: { procedencia: "WEB" },
    },
    orderBy: [
      { inspeccion: { fechaInspeccion: "asc" } },
      { inspeccionId: "asc" },
      { id: "asc" },
    ],
    select: {
      id: true,
      inspeccionId: true,
      eliminadoEn: true,
      consecutivoTerminal: true,
      serieConsecutivo: true,
      inspeccion: {
        select: {
          folio: true,
          fechaInspeccion: true,
          eliminadoEn: true,
          terminalId: true,
          terminalTexto: true,
          terminal: {
            select: {
              nombre: true,
              estado: true,
              serieConsecutivo: true,
            },
          },
          departamentoAuditoria: {
            select: {
              codigo: true,
            },
          },
        },
      },
    },
  });

  const webRows: DetalleWebRow[] = webRaw.map((r) => ({
    detalleId: r.id,
    inspeccionId: r.inspeccionId,
    folio: r.inspeccion.folio,
    fechaInspeccion: r.inspeccion.fechaInspeccion,
    terminalId: r.inspeccion.terminalId,
    terminalNombre: r.inspeccion.terminal?.nombre ?? null,
    terminalEstado: r.inspeccion.terminal?.estado ?? null,
    terminalSerieActual: r.inspeccion.terminal?.serieConsecutivo ?? null,
    terminalTexto: r.inspeccion.terminalTexto,
    deptoAuditoriaCodigo: r.inspeccion.departamentoAuditoria.codigo,
    eliminado: Boolean(r.eliminadoEn || r.inspeccion.eliminadoEn),
    consecutivoTerminal: r.consecutivoTerminal,
    serieConsecutivo: r.serieConsecutivo,
  }));

  const pendientesWeb = webRows.filter((r) => r.consecutivoTerminal === null);

  // 3. Agrupar todos los registros WEB pendientes para diagnóstico completo
  const gruposMap = new Map<
    string,
    {
      claveGrupo: string;
      terminalId: number | null;
      terminalNombre: string | null;
      terminalEstado: string | null;
      terminalTexto: string | null;
      deptoAuditoria: string;
      probablePrueba: boolean;
      cabeceras: Set<number>;
      detalles: number;
      eliminados: number;
      primeraFecha: string;
      ultimaFecha: string;
      decisionEstado: string;
      serieResuelta: string | null;
      motivo: string;
    }
  >();

  const asignacionesPorSerie = new Map<string, DetalleWebRow[]>();
  const excluidosDocumentados: Array<{ row: DetalleWebRow; motivo: string }> = [];
  const pendientesDecision: Array<{ row: DetalleWebRow; motivo: string }> = [];

  for (const row of pendientesWeb) {
    const decision = resolverDecisionFila(row, mapping);
    const claveGrupo =
      row.terminalId !== null
        ? `TERM:${row.terminalId}|${row.deptoAuditoriaCodigo}`
        : `NULL|${row.terminalTexto ?? "NULL"}|${row.deptoAuditoriaCodigo}`;

    let grp = gruposMap.get(claveGrupo);
    const fechaIso = row.fechaInspeccion.toISOString();
    if (!grp) {
      grp = {
        claveGrupo,
        terminalId: row.terminalId,
        terminalNombre: row.terminalNombre,
        terminalEstado: row.terminalEstado,
        terminalTexto: row.terminalTexto,
        deptoAuditoria: row.deptoAuditoriaCodigo,
        probablePrueba: esTerminalDePruebaProbable(
          row.terminalNombre,
          row.terminalTexto,
          row.terminalEstado
        ),
        cabeceras: new Set<number>(),
        detalles: 0,
        eliminados: 0,
        primeraFecha: fechaIso,
        ultimaFecha: fechaIso,
        decisionEstado: decision.estado,
        serieResuelta: decision.serieCodigo,
        motivo: decision.motivo,
      };
      gruposMap.set(claveGrupo, grp);
    }

    grp.cabeceras.add(row.inspeccionId);
    grp.detalles += 1;
    if (row.eliminado) grp.eliminados += 1;
    if (fechaIso < grp.primeraFecha) grp.primeraFecha = fechaIso;
    if (fechaIso > grp.ultimaFecha) grp.ultimaFecha = fechaIso;

    if (decision.estado === "SERIE_ASIGNADA" && decision.serieCodigo) {
      const arr = asignacionesPorSerie.get(decision.serieCodigo) ?? [];
      arr.push(row);
      asignacionesPorSerie.set(decision.serieCodigo, arr);
    } else if (decision.estado === "EXCLUIDO_DOCUMENTADO") {
      excluidosDocumentados.push({ row, motivo: decision.motivo });
    } else {
      pendientesDecision.push({ row, motivo: decision.motivo });
    }
  }

  console.log("\n2. DIAGNÓSTICO DE TODOS LOS REGISTROS WEB PENDIENTES (100% incluidos):");
  console.table(
    Array.from(gruposMap.values()).map((g) => ({
      grupo: g.claveGrupo,
      terminalId: g.terminalId,
      terminal: g.terminalNombre ?? g.terminalTexto ?? "(SIN TERMINAL)",
      estadoTerm: g.terminalEstado ?? "N/A",
      depto: g.deptoAuditoria,
      probablePrueba: g.probablePrueba ? "SI" : "NO",
      cabeceras: g.cabeceras.size,
      detalles: g.detalles,
      eliminados: g.eliminados,
      decision: g.decisionEstado,
      serie: g.serieResuelta ?? "-",
    }))
  );

  // 4. Mostrar resultado esperado por serie (si hay series resueltas)
  console.log("\n3. RESUMEN DE ASIGNACIÓN ESPERADA POR SERIE (orden: fecha_inspeccion ASC, inspeccion_id ASC, detalle_id ASC):");
  if (asignacionesPorSerie.size === 0) {
    console.log("   (Ninguna serie resuelta todavía — configure terminales.serie_consecutivo o pase --mapping-file aprobado.)");
  } else {
    const seriesDb = await prisma.consecutivoSerie.findMany();
    const ultimoPorSerie = new Map(seriesDb.map((s) => [s.codigo, s.ultimoConsecutivo]));
    const tablaSeries = [];
    for (const [serie, lista] of asignacionesPorSerie.entries()) {
      const actual = ultimoPorSerie.get(serie) ?? 0;
      tablaSeries.push({
        serie,
        ultimoActual: actual,
        aAsignar: lista.length,
        rangoNuevo: `${actual + 1} .. ${actual + lista.length}`,
        ultimoFinal: actual + lista.length,
        incluyeEliminados: lista.filter((x) => x.eliminado).length,
        primerDetalleId: lista[0]?.detalleId,
        ultimoDetalleId: lista[lista.length - 1]?.detalleId,
      });
    }
    console.table(tablaSeries);
  }

  console.log(`\n4. REGISTROS QUE REQUIEREN DECISIÓN EXPLÍCITA: ${pendientesDecision.length} detalles`);
  console.log(`   REGISTROS EXCLUIDOS DOCUMENTADOS:          ${excluidosDocumentados.length} detalles`);
  console.log(`   REGISTROS LISTOS PARA ASIGNAR SERIE:       ${pendientesWeb.length - pendientesDecision.length - excluidosDocumentados.length} detalles`);

  if (dryRun) {
    console.log("\n[DRY-RUN COMPLETO] No se realizó ninguna escritura en la base de datos.");
    return;
  }

  // Modo --apply: detenerse estrictamente si hay un solo registro WEB sin decisión explícita
  if (pendientesDecision.length > 0) {
    throw new Error(
      `ABORTADO: Existen ${pendientesDecision.length} detalles WEB sin serie ni exclusión explícita aprobada. Ningún dato fue modificado.`
    );
  }

  await prisma.$transaction(async (tx) => {
    // Asegurar catálogo de series solicitado
    if (mapping?.seriesCatalogo) {
      for (const [codigo, nombre] of Object.entries(mapping.seriesCatalogo)) {
        await tx.consecutivoSerie.upsert({
          where: { codigo },
          create: { codigo, nombre, ultimoConsecutivo: 0 },
          update: { nombre },
        });
      }
    }

    // Asignar serie_consecutivo a las terminales explícitamente mapeadas
    if (mapping?.porTerminalId) {
      for (const [tidStr, serieCodigo] of Object.entries(mapping.porTerminalId)) {
        await tx.terminal.update({
          where: { id: Number(tidStr) },
          data: { serieConsecutivo: serieCodigo },
        });
      }
    }

    // Numerar por serie con bloqueo FOR UPDATE
    for (const [serieCodigo, lista] of asignacionesPorSerie.entries()) {
      const locked = await tx.$queryRawUnsafe<Array<{ ultimo_consecutivo: number }>>(
        "SELECT ultimo_consecutivo FROM consecutivos_series WHERE codigo = ? FOR UPDATE",
        serieCodigo
      );
      if (locked.length === 0) {
        throw new Error(`La serie '${serieCodigo}' no existe en consecutivos_series.`);
      }
      let cursor = Number(locked[0].ultimo_consecutivo);
      for (const item of lista) {
        cursor += 1;
        await tx.inspeccionDetalle.update({
          where: { id: item.detalleId },
          data: {
            serieConsecutivo: serieCodigo,
            consecutivoTerminal: cursor,
          },
        });
      }
      await tx.consecutivoSerie.update({
        where: { codigo: serieCodigo },
        data: { ultimoConsecutivo: cursor },
      });
    }
  });

  console.log("\n[APPLY COMPLETO] Backfill aplicado y contadores sincronizados exitosamente.");
}

main()
  .catch((err) => {
    console.error("\n❌ ERROR EN BACKFILL:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
