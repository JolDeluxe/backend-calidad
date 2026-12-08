/**
 * Script seguro e idempotente para importar el histórico SIGMA (`sigma_datos_limpio-v3.csv`)
 * como registros `LEGACY` en `inspecciones_cabecera` + `inspecciones_detalle`.
 *
 * Reglas de seguridad:
 * - Sin argumentos o `--dry-run`: SOLO simulación (cero escrituras).
 * - `--apply`: inserta ÚNICAMENTE registros cuyo `hashOrigen` no exista aún en BD.
 * - Si DATABASE_URL no es local (`localhost`/`127.0.0.1`/`::1`), exige `--confirm-production`.
 *
 * Uso:
 *   cd backend
 *   bun run scripts/seed-historico-sigma-csv.ts --dry-run
 *   bun run scripts/seed-historico-sigma-csv.ts --apply
 *   bun run scripts/seed-historico-sigma-csv.ts --apply --confirm-production --file "ruta\sigma_datos_limpio-v3.csv"
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { createHash } from "node:crypto";
import { prisma } from "../src/config/database";

const DEFAULT_CSV = path.join(
  process.cwd(),
  "prisma",
  "data",
  "exportaciones-sigma",
  "sigma_datos_limpio-v3.csv"
);

const FLAGS_PERMITIDOS = new Set(["--dry-run", "--apply", "--confirm-production"]);

function parseArgs(argv: string[]): {
  apply: boolean;
  dryRun: boolean;
  confirmProduction: boolean;
  filePath: string;
} {
  let filePath = DEFAULT_CSV;
  let hasDryRun = false;
  let hasApply = false;
  let confirmProduction = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--file") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Falta la ruta después de --file.");
      }
      filePath = next;
      i += 1;
      continue;
    }
    if (!FLAGS_PERMITIDOS.has(arg)) {
      throw new Error(
        `Argumento desconocido: "${arg}". Válidos: --dry-run, --apply, --confirm-production, --file <ruta>`
      );
    }
    if (arg === "--dry-run") hasDryRun = true;
    if (arg === "--apply") hasApply = true;
    if (arg === "--confirm-production") confirmProduction = true;
  }

  if (hasDryRun && hasApply) {
    throw new Error("No se pueden combinar --dry-run y --apply.");
  }

  return {
    apply: hasApply,
    dryRun: !hasApply,
    confirmProduction,
    filePath,
  };
}

function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

function parseFechaDDMMYYYY(raw: string): Date | null {
  const m = raw.trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const rawYear = Number(m[3]);
  // Corregir errores tipográficos de año en captura (ej. 2006 -> 2026)
  const year = rawYear < 2020 ? 2026 : rawYear;
  // 12:00 hora local México (18:00 UTC) para quedar dentro del día operativo sin cruces
  const d = new Date(Date.UTC(year, month - 1, day, 18, 0, 0));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function esBaseDatosLocal(databaseUrl: string): boolean {
  return (
    databaseUrl.includes("localhost") ||
    databaseUrl.includes("127.0.0.1") ||
    databaseUrl.includes("::1")
  );
}

async function main() {
  const { apply, dryRun, confirmProduction, filePath } = parseArgs(process.argv.slice(2));
  const dbUrl = process.env.DATABASE_URL || "";
  const dbNombre = (dbUrl.split("?")[0] || "").split("/").pop() || "(desconocida)";
  const esLocal = esBaseDatosLocal(dbUrl);

  console.log(
    `[seed-sigma-csv] Modo: ${dryRun ? "SIMULACIÓN (cero escrituras)" : "APLICAR (--apply)"}`
  );
  console.log(`[seed-sigma-csv] BD destino: ${dbNombre} (${esLocal ? "LOCAL" : "REMOTA"})`);
  console.log(`[seed-sigma-csv] Archivo: ${filePath}`);

  if (apply && !esLocal && !confirmProduction) {
    throw new Error(
      "Protección de producción: DATABASE_URL no es local. Usa --apply --confirm-production."
    );
  }

  if (!fs.existsSync(filePath)) {
    throw new Error(`No existe el archivo CSV: ${filePath}`);
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length <= 1) {
    throw new Error("El archivo CSV no contiene filas de datos.");
  }

  const [defectos, departamentos, usuarios, lineaBota] = await Promise.all([
    prisma.defecto.findMany({
      select: { id: true, clave: true, defecto: true, departamentoId: true },
    }),
    prisma.departamento.findMany({
      where: { eliminadoEn: null },
      select: { id: true, codigo: true, nombre: true },
    }),
    prisma.usuario.findMany({
      where: { estado: "ACTIVO" },
      orderBy: { id: "asc" },
      select: { id: true, nombre: true },
    }),
    prisma.linea.findFirst({
      where: { codigo: "BOTA" },
      select: { id: true, codigo: true },
    }),
  ]);

  if (usuarios.length === 0) {
    throw new Error("No hay usuarios activos en la base de datos.");
  }

  const fallbackUsuario = usuarios[0]!;
  const defPorClave = new Map(defectos.map((d) => [d.clave, d]));
  const deptoPorNombre = new Map(departamentos.map((d) => [normalizar(d.nombre), d.id]));
  const usuarioPorNombre = new Map(usuarios.map((u) => [normalizar(u.nombre), u.id]));

  const deptoPrelimId = deptoPorNombre.get("PRELIMINARES");
  const deptoBordadoId = deptoPorNombre.get("BORDADO Y LASER");

  interface FilaPreparada {
    rowNum: number;
    hashOrigen: string;
    fechaInspeccion: Date;
    defectoId: number;
    defDeptoId: number;
    departamentoAuditoriaId: number;
    paresDefectuosos: number;
    inspectorId: number;
    loteCodigo: string;
    listaLoteRaw: string;
    listaRaw: string;
    modelo: string;
    descripcion: string;
    cliente: string;
    horma: string;
    cantidad: number;
    dCapturado: string;
  }

  const preparadas: FilaPreparada[] = [];
  let rechazadas = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i]!.split(",");
    const rowNum = Number((cols[0] || "").trim()) || i;
    const claveDef = Number((cols[1] || "").trim());
    const pares = Number((cols[2] || "").trim());
    const fechaStr = (cols[3] || "").trim();
    const inspectorStr = (cols[5] || "").trim();
    const dCapturado = normalizar(cols[6] || "") || "SIGMA";
    const loteCodigo = (cols[7] || "").trim();
    const modelo = (cols[8] || "").trim() || "SIN_MODELO";
    const listaLoteRaw = (cols[9] || "").trim();
    const listaRaw = (cols[10] || "").trim();
    const cantidad = Number((cols[12] || "").trim()) || 0;
    const descripcion = (cols[13] || "").trim();
    const cliente = (cols[14] || "").trim();
    const horma = (cols[15] || "").trim();

    const fecha = parseFechaDDMMYYYY(fechaStr);
    const defecto = defPorClave.get(claveDef);

    if (!fecha || !defecto || !Number.isInteger(pares) || pares <= 0 || !loteCodigo) {
      rechazadas += 1;
      continue;
    }

    let deptoAuditoriaId = defecto.departamentoId;
    if (dCapturado === "PRELIMINARES" && deptoPrelimId) {
      deptoAuditoriaId = deptoPrelimId;
    } else if (dCapturado === "BORDADO Y LASER" && deptoBordadoId) {
      deptoAuditoriaId = deptoBordadoId;
    }

    const inspectorId = usuarioPorNombre.get(normalizar(inspectorStr)) ?? fallbackUsuario.id;
    const hashOrigen = sha256(
      `SIGMA_V3|${rowNum}|${claveDef}|${pares}|${fechaStr}|${loteCodigo}|${modelo}`
    );

    preparadas.push({
      rowNum,
      hashOrigen,
      fechaInspeccion: fecha,
      defectoId: defecto.id,
      defDeptoId: defecto.departamentoId,
      departamentoAuditoriaId: deptoAuditoriaId,
      paresDefectuosos: pares,
      inspectorId,
      loteCodigo,
      listaLoteRaw,
      listaRaw,
      modelo,
      descripcion,
      cliente,
      horma,
      cantidad,
      dCapturado,
    });
  }

  const hashes = preparadas.map((p) => p.hashOrigen);
  const existentes = await prisma.inspeccionCabecera.findMany({
    where: { claveIdempotencia: { in: hashes } },
    select: { claveIdempotencia: true },
  });
  const existentesSet = new Set(existentes.map((e) => e.claveIdempotencia));
  const porInsertar = preparadas.filter((p) => !existentesSet.has(p.hashOrigen));

  console.log(
    `[seed-sigma-csv] Válidas: ${preparadas.length} | Rechazadas: ${rechazadas} | Ya existentes (omitidas): ${existentesSet.size} | Por insertar: ${porInsertar.length}`
  );

  if (dryRun || porInsertar.length === 0) {
    console.log("[seed-sigma-csv] Fin sin escrituras.");
    return;
  }

  // Pre-cargar lotes existentes por lote o listaLote
  const lotesExistentes = await prisma.produccionLote.findMany({
    select: { id: true, lote: true, listaLote: true },
  });
  const lotePorListaLote = new Map<string, number>();
  const lotePorCodigo = new Map<string, number>();
  for (const l of lotesExistentes) {
    lotePorListaLote.set(l.listaLote, l.id);
    lotePorCodigo.set(l.lote, l.id);
  }

  let insertados = 0;
  const BATCH_SIZE = 100;
  for (let start = 0; start < porInsertar.length; start += BATCH_SIZE) {
    const loteBatch = porInsertar.slice(start, start + BATCH_SIZE);
    await prisma.$transaction(
      async (tx) => {
        for (const item of loteBatch) {
          let loteId =
            (item.listaLoteRaw ? lotePorListaLote.get(item.listaLoteRaw) : undefined) ??
            lotePorCodigo.get(item.loteCodigo);

          if (!loteId) {
            const claveListaLote =
              item.listaLoteRaw || `SIGMA-${item.loteCodigo}-${item.modelo}`.slice(0, 50);
            const nuevoLote = await tx.produccionLote.create({
              data: {
                listaLote: claveListaLote,
                lista: item.listaRaw || "",
                lote: item.loteCodigo,
                idProducto: item.modelo,
                modelo: item.modelo,
                cantidad: item.cantidad,
                descripcion: item.descripcion || null,
                cliente: item.cliente || "SIGMA",
                horma: item.horma || null,
              },
              select: { id: true },
            });
            loteId = nuevoLote.id;
            lotePorListaLote.set(claveListaLote, loteId);
            lotePorCodigo.set(item.loteCodigo, loteId);
          }

          const folio = `SIGMA-${item.rowNum}-${item.hashOrigen.slice(0, 8)}`.slice(0, 30);

          const lugarDeteccion =
            item.departamentoAuditoriaId === deptoPrelimId
              ? "PRELIMINARES"
              : item.departamentoAuditoriaId === deptoBordadoId
                ? "BORDADO Y LASER"
                : item.dCapturado;

          const cab = await tx.inspeccionCabecera.create({
            data: {
              folio,
              loteId,
              inspectorId: item.inspectorId,
              departamentoAuditoriaId: item.departamentoAuditoriaId,
              lineaId: lineaBota?.id ?? null,
              lineaTexto: lineaBota?.codigo ?? "BOTA",
              horma: item.horma || null,
              terminalTexto: "SIGMA",
              lugarDeteccionTexto: lugarDeteccion,
              procedencia: "LEGACY",
              claveIdempotencia: item.hashOrigen,
              estado: "APROBADO",
              fechaInspeccion: item.fechaInspeccion,
              notas: `Importado de SIGMA (fila ${item.rowNum})`,
            },
            select: { id: true },
          });

          await tx.inspeccionDetalle.create({
            data: {
              inspeccionId: cab.id,
              defectoId: item.defectoId,
              defDeptoId: item.defDeptoId,
              paresDefectuosos: item.paresDefectuosos,
            },
          });

          insertados += 1;
        }
      },
      { timeout: 60000 }
    );
  }

  console.log(`[seed-sigma-csv] Listo: ${insertados} inspecciones LEGACY importadas.`);
}

if (import.meta.main) {
  main()
    .catch((err) => {
      console.error("[seed-sigma-csv] Error:", err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
