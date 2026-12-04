/**
 * Script seguro e idempotente para cargar la producción semanal histórica de 2026 (Semanas 2..44)
 * en `produccion_semanal_departamentos`.
 *
 * Reglas de seguridad:
 * - Sin argumentos o `--dry-run`: SOLO simulación (cero escrituras).
 * - `--apply`: inserta ÚNICAMENTE los registros faltantes (NUNCA elimina ni sobrescribe existentes).
 * - Si DATABASE_URL no es local (`localhost`/`127.0.0.1`), exige además `--confirm-production`.
 * - Cualquier argumento desconocido detiene la ejecución con error.
 *
 * Uso:
 *   cd backend
 *   bun run scripts/seed-produccion-2026.ts                         # Simulación (default)
 *   bun run scripts/seed-produccion-2026.ts --dry-run               # Simulación explícita
 *   bun run scripts/seed-produccion-2026.ts --apply                 # Aplicar en BD local
 *   bun run scripts/seed-produccion-2026.ts --apply --confirm-production  # Aplicar en BD remota
 */

import process from "node:process";
import { prisma } from "../src/config/database";

const ANIO_ISO = 2026;

// [semanaIso, nombreDepto, produccionPares]
const PRODUCCION_2026: ReadonlyArray<readonly [number, string, number]> = [
  // Semana 2
  [2, "CORTE", 6171],
  [2, "PRELIMINARES", 4858],
  [2, "BORDADO Y LASER", 9656],
  [2, "PESPUNTE", 5538],
  [2, "MONTADO", 5825],
  [2, "ACABADO", 6009],
  [2, "ADORNO", 6007],
  // Semana 3
  [3, "CORTE", 6087],
  [3, "PRELIMINARES", 6088],
  [3, "BORDADO Y LASER", 8996],
  [3, "PESPUNTE", 6001],
  [3, "MONTADO", 6054],
  [3, "ACABADO", 5964],
  [3, "ADORNO", 6002],
  // Semana 4
  [4, "CORTE", 5745],
  [4, "PRELIMINARES", 4965],
  [4, "BORDADO Y LASER", 8483],
  [4, "PESPUNTE", 6274],
  [4, "MONTADO", 6202],
  [4, "ACABADO", 6062],
  [4, "ADORNO", 6046],
  // Semana 5
  [5, "CORTE", 4645],
  [5, "PRELIMINARES", 5669],
  [5, "BORDADO Y LASER", 8745],
  [5, "PESPUNTE", 4176],
  [5, "MONTADO", 4670],
  [5, "ACABADO", 4823],
  [5, "ADORNO", 4805],
  // Semana 6
  [6, "CORTE", 5959],
  [6, "PRELIMINARES", 5511],
  [6, "BORDADO Y LASER", 8440],
  [6, "PESPUNTE", 6101],
  [6, "MONTADO", 6007],
  [6, "ACABADO", 6055],
  [6, "ADORNO", 6010],
  // Semana 7
  [7, "CORTE", 5645],
  [7, "PRELIMINARES", 5772],
  [7, "BORDADO Y LASER", 6630],
  [7, "PESPUNTE", 5945],
  [7, "MONTADO", 6108],
  [7, "ACABADO", 5934],
  [7, "ADORNO", 6001],
  // Semana 8
  [8, "CORTE", 6595],
  [8, "PRELIMINARES", 6191],
  [8, "BORDADO Y LASER", 7739],
  [8, "PESPUNTE", 5712],
  [8, "MONTADO", 5520],
  [8, "ACABADO", 5647],
  [8, "ADORNO", 5712],
  // Semana 9
  [9, "CORTE", 6160],
  [9, "PRELIMINARES", 6080],
  [9, "BORDADO Y LASER", 7878],
  [9, "PESPUNTE", 6528],
  [9, "MONTADO", 6056],
  [9, "ACABADO", 5865],
  [9, "ADORNO", 5804],
  // Semana 10
  [10, "CORTE", 5977],
  [10, "PRELIMINARES", 6408],
  [10, "BORDADO Y LASER", 8590],
  [10, "PESPUNTE", 6195],
  [10, "MONTADO", 6205],
  [10, "ACABADO", 6228],
  [10, "ADORNO", 6261],
  // Semana 11
  [11, "CORTE", 4813],
  [11, "PRELIMINARES", 5727],
  [11, "BORDADO Y LASER", 6402],
  [11, "PESPUNTE", 5397],
  [11, "MONTADO", 5116],
  [11, "ACABADO", 5115],
  [11, "ADORNO", 5033],
  // Semana 12
  [12, "CORTE", 6072],
  [12, "PRELIMINARES", 6278],
  [12, "BORDADO Y LASER", 7710],
  [12, "PESPUNTE", 6554],
  [12, "MONTADO", 6102],
  [12, "ACABADO", 5854],
  [12, "ADORNO", 5815],
  // Semana 13
  [13, "CORTE", 3564],
  [13, "PRELIMINARES", 5036],
  [13, "BORDADO Y LASER", 5371],
  [13, "PESPUNTE", 4111],
  [13, "MONTADO", 4151],
  [13, "ACABADO", 4300],
  [13, "ADORNO", 4259],
  // Semana 14
  [14, "CORTE", 2306],
  [14, "PRELIMINARES", 2691],
  [14, "BORDADO Y LASER", 5172],
  [14, "PESPUNTE", 2450],
  [14, "MONTADO", 2221],
  [14, "ACABADO", 2269],
  [14, "ADORNO", 2427],
  // Semana 15
  [15, "CORTE", 6019],
  [15, "PRELIMINARES", 6196],
  [15, "BORDADO Y LASER", 7553],
  [15, "PESPUNTE", 6499],
  [15, "MONTADO", 6504],
  [15, "ACABADO", 6254],
  [15, "ADORNO", 6218],
  // Semana 16
  [16, "CORTE", 5909],
  [16, "PRELIMINARES", 6119],
  [16, "BORDADO Y LASER", 9904],
  [16, "PESPUNTE", 6486],
  [16, "MONTADO", 6174],
  [16, "ACABADO", 6008],
  [16, "ADORNO", 6105],
  // Semana 17
  [17, "CORTE", 6060],
  [17, "PRELIMINARES", 6084],
  [17, "BORDADO Y LASER", 9938],
  [17, "PESPUNTE", 6391],
  [17, "MONTADO", 6603],
  [17, "ACABADO", 6767],
  [17, "ADORNO", 6500],
  // Semana 18
  [18, "CORTE", 4911],
  [18, "PRELIMINARES", 4816],
  [18, "BORDADO Y LASER", 6832],
  [18, "PESPUNTE", 4632],
  [18, "MONTADO", 4352],
  [18, "ACABADO", 4389],
  [18, "ADORNO", 4141],
  // Semana 19
  [19, "CORTE", 6002],
  [19, "PRELIMINARES", 6318],
  [19, "BORDADO Y LASER", 10137],
  [19, "PESPUNTE", 6469],
  [19, "MONTADO", 6112],
  [19, "ACABADO", 5740],
  [19, "ADORNO", 5802],
  // Semana 20
  [20, "CORTE", 5859],
  [20, "PRELIMINARES", 5646],
  [20, "BORDADO Y LASER", 8842],
  [20, "PESPUNTE", 6166],
  [20, "MONTADO", 5850],
  [20, "ACABADO", 6149],
  [20, "ADORNO", 6046],
  // Semana 21
  [21, "CORTE", 5687],
  [21, "PRELIMINARES", 6123],
  [21, "BORDADO Y LASER", 7658],
  [21, "PESPUNTE", 5547],
  [21, "MONTADO", 5114],
  [21, "ACABADO", 5255],
  [21, "ADORNO", 5195],
  // Semana 22
  [22, "CORTE", 6318],
  [22, "PRELIMINARES", 6024],
  [22, "BORDADO Y LASER", 9606],
  [22, "PESPUNTE", 6004],
  [22, "MONTADO", 5743],
  [22, "ACABADO", 5298],
  [22, "ADORNO", 5442],
  // Semana 23
  [23, "CORTE", 5747],
  [23, "PRELIMINARES", 6009],
  [23, "BORDADO Y LASER", 9813],
  [23, "PESPUNTE", 5800],
  [23, "MONTADO", 5727],
  [23, "ACABADO", 5487],
  [23, "ADORNO", 5597],
  // Semana 24
  [24, "CORTE", 5002],
  [24, "PRELIMINARES", 5688],
  [24, "BORDADO Y LASER", 8615],
  [24, "PESPUNTE", 5888],
  [24, "MONTADO", 4838],
  [24, "ACABADO", 4997],
  [24, "ADORNO", 5088],
  // Semana 25
  [25, "CORTE", 4718],
  [25, "PRELIMINARES", 5572],
  [25, "BORDADO Y LASER", 6729],
  [25, "PESPUNTE", 5494],
  [25, "MONTADO", 5004],
  [25, "ACABADO", 5359],
  [25, "ADORNO", 4853],
  // Semana 26
  [26, "CORTE", 4525],
  [26, "PRELIMINARES", 4503],
  [26, "BORDADO Y LASER", 6743],
  [26, "PESPUNTE", 4787],
  [26, "MONTADO", 4943],
  [26, "ACABADO", 5091],
  [26, "ADORNO", 4949],
  // Semana 27
  [27, "CORTE", 4813],
  [27, "PRELIMINARES", 5008],
  [27, "BORDADO Y LASER", 6932],
  [27, "PESPUNTE", 5517],
  [27, "MONTADO", 6322],
  [27, "ACABADO", 6239],
  [27, "ADORNO", 6584],
  // Semana 28
  [28, "CORTE", 5363],
  [28, "PRELIMINARES", 4855],
  [28, "BORDADO Y LASER", 6563],
  [28, "PESPUNTE", 4783],
  [28, "MONTADO", 6287],
  [28, "ACABADO", 6323],
  [28, "ADORNO", 6435],
  // Semana 29
  [29, "CORTE", 5842],
  [29, "PRELIMINARES", 5430],
  [29, "BORDADO Y LASER", 10458],
  [29, "PESPUNTE", 5837],
  [29, "MONTADO", 6008],
  [29, "ACABADO", 6104],
  [29, "ADORNO", 6171],
  // Semana 30
  [30, "CORTE", 5890],
  [30, "PRELIMINARES", 6022],
  [30, "BORDADO Y LASER", 6477],
  [30, "PESPUNTE", 5080],
  [30, "MONTADO", 6343],
  [30, "ACABADO", 6307],
  [30, "ADORNO", 6294],
  // Semana 31
  [31, "CORTE", 6189],
  [31, "PRELIMINARES", 5622],
  [31, "BORDADO Y LASER", 9801],
  [31, "PESPUNTE", 5572],
  [31, "MONTADO", 5575],
  [31, "ACABADO", 5510],
  [31, "ADORNO", 5361],
  // Semana 32
  [32, "CORTE", 5336],
  [32, "PRELIMINARES", 5394],
  [32, "BORDADO Y LASER", 8564],
  [32, "PESPUNTE", 5902],
  [32, "MONTADO", 6127],
  [32, "ACABADO", 6265],
  [32, "ADORNO", 6111],
  // Semana 33
  [33, "CORTE", 6011],
  [33, "PRELIMINARES", 4661],
  [33, "BORDADO Y LASER", 7956],
  [33, "PESPUNTE", 4453],
  [33, "MONTADO", 5523],
  [33, "ACABADO", 5529],
  [33, "ADORNO", 5873],
  // Semana 34
  [34, "CORTE", 5957],
  [34, "PRELIMINARES", 5839],
  [34, "BORDADO Y LASER", 7460],
  [34, "PESPUNTE", 5526],
  [34, "MONTADO", 5007],
  [34, "ACABADO", 5040],
  [34, "ADORNO", 5263],
  // Semana 35
  [35, "CORTE", 5505],
  [35, "PRELIMINARES", 5482],
  [35, "BORDADO Y LASER", 8844],
  [35, "PESPUNTE", 5304],
  [35, "MONTADO", 5736],
  [35, "ACABADO", 5793],
  [35, "ADORNO", 5801],
  // Semana 36
  [36, "CORTE", 5556],
  [36, "PRELIMINARES", 5655],
  [36, "BORDADO Y LASER", 6288],
  [36, "PESPUNTE", 5636],
  [36, "MONTADO", 5165],
  [36, "ACABADO", 5141],
  [36, "ADORNO", 5263],
  // Semana 37
  [37, "CORTE", 6894],
  [37, "PRELIMINARES", 5386],
  [37, "BORDADO Y LASER", 10893],
  [37, "PESPUNTE", 5462],
  [37, "MONTADO", 6073],
  [37, "ACABADO", 5824],
  [37, "ADORNO", 5936],
  // Semana 38
  [38, "CORTE", 4517],
  [38, "PRELIMINARES", 6015],
  [38, "BORDADO Y LASER", 8837],
  [38, "PESPUNTE", 5056],
  [38, "MONTADO", 5226],
  [38, "ACABADO", 5514],
  [38, "ADORNO", 5343],
  // Semana 39
  [39, "CORTE", 5689],
  [39, "PRELIMINARES", 6170],
  [39, "BORDADO Y LASER", 8510],
  [39, "PESPUNTE", 6603],
  [39, "MONTADO", 6313],
  [39, "ACABADO", 6488],
  [39, "ADORNO", 6599],
  // Semana 40
  [40, "CORTE", 6545],
  [40, "PRELIMINARES", 5902],
  [40, "BORDADO Y LASER", 10452],
  [40, "PESPUNTE", 5826],
  [40, "MONTADO", 5825],
  [40, "ACABADO", 5904],
  [40, "ADORNO", 5826],
  // Semana 41
  [41, "CORTE", 5905],
  [41, "PRELIMINARES", 6099],
  [41, "BORDADO Y LASER", 8753],
  [41, "PESPUNTE", 6138],
  [41, "MONTADO", 6155],
  [41, "ACABADO", 5779],
  [41, "ADORNO", 6024],
  // Semana 42
  [42, "CORTE", 5816],
  [42, "PRELIMINARES", 6199],
  [42, "BORDADO Y LASER", 9940],
  [42, "PESPUNTE", 6268],
  [42, "MONTADO", 5890],
  [42, "ACABADO", 5808],
  [42, "ADORNO", 6004],
  // Semana 43
  [43, "CORTE", 6077],
  [43, "PRELIMINARES", 6186],
  [43, "BORDADO Y LASER", 9857],
  [43, "PESPUNTE", 6373],
  [43, "MONTADO", 6443],
  [43, "ACABADO", 6230],
  [43, "ADORNO", 6126],
  // Semana 44
  [44, "CORTE", 6370],
  [44, "PRELIMINARES", 6584],
  [44, "BORDADO Y LASER", 10077],
  [44, "PESPUNTE", 6119],
  [44, "MONTADO", 5415],
  [44, "ACABADO", 5532],
  [44, "ADORNO", 5580],
];

function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

const FLAGS_PERMITIDOS = new Set(["--dry-run", "--apply", "--confirm-production"]);

export function parseSeedArgs(args: string[]): {
  apply: boolean;
  dryRun: boolean;
  confirmProduction: boolean;
} {
  for (const arg of args) {
    if (!FLAGS_PERMITIDOS.has(arg)) {
      throw new Error(
        `Argumento desconocido: "${arg}". Flags válidos: --dry-run, --apply, --confirm-production`
      );
    }
  }
  const hasDryRun = args.includes("--dry-run");
  const hasApply = args.includes("--apply");
  if (hasDryRun && hasApply) {
    throw new Error("No se pueden combinar --dry-run y --apply al mismo tiempo.");
  }
  return {
    apply: hasApply,
    dryRun: !hasApply,
    confirmProduction: args.includes("--confirm-production"),
  };
}

function extraerNombreBd(databaseUrl: string): string {
  const sinQuery = databaseUrl.split("?")[0] || "";
  const partes = sinQuery.split("/");
  return partes[partes.length - 1] || "(desconocida)";
}

function esBaseDatosLocal(databaseUrl: string): boolean {
  return (
    databaseUrl.includes("localhost") ||
    databaseUrl.includes("127.0.0.1") ||
    databaseUrl.includes("::1")
  );
}

async function main() {
  const cliArgs = process.argv.slice(2);
  const { apply, dryRun, confirmProduction } = parseSeedArgs(cliArgs);
  const dbUrl = process.env.DATABASE_URL || "";
  const dbNombre = extraerNombreBd(dbUrl);
  const esLocal = esBaseDatosLocal(dbUrl);

  console.log(
    `[seed-produccion-2026] Modo: ${dryRun ? "SIMULACIÓN (cero escrituras)" : "APLICAR (--apply)"}`
  );
  console.log(
    `[seed-produccion-2026] BD destino: ${dbNombre} (${esLocal ? "LOCAL" : "NO LOCAL / REMOTA"})`
  );
  console.log(
    `[seed-produccion-2026] Alcance: Año ${ANIO_ISO}, Semanas 2..44 (${PRODUCCION_2026.length} registros candidatos)`
  );

  if (apply && !esLocal && !confirmProduction) {
    throw new Error(
      "Protección de producción: DATABASE_URL no apunta a localhost. Para aplicar en una base remota debes pasar explícitamente --apply --confirm-production."
    );
  }

  const [departamentos, usuarioAdmin] = await Promise.all([
    prisma.departamento.findMany({
      where: { eliminadoEn: null },
      select: { id: true, codigo: true, nombre: true },
    }),
    prisma.usuario.findFirst({
      where: { estado: "ACTIVO" },
      orderBy: { id: "asc" },
      select: { id: true, nombre: true },
    }),
  ]);

  if (!usuarioAdmin) {
    throw new Error("No se encontró ningún usuario activo en la base de datos.");
  }

  const deptoPorNombre = new Map<string, { id: number; nombre: string }>();
  for (const d of departamentos) {
    deptoPorNombre.set(normalizar(d.nombre), { id: d.id, nombre: d.nombre });
    deptoPorNombre.set(normalizar(d.codigo), { id: d.id, nombre: d.nombre });
  }

  // Verificar que todos los departamentos del seed existan antes de escribir
  const faltantes = new Set<string>();
  const deptosUnicos = new Set<string>();
  for (const [, nombre] of PRODUCCION_2026) {
    deptosUnicos.add(nombre);
    if (!deptoPorNombre.has(normalizar(nombre))) {
      faltantes.add(nombre);
    }
  }
  if (faltantes.size > 0) {
    throw new Error(
      `Departamentos no encontrados en BD: ${Array.from(faltantes).join(", ")}`
    );
  }

  // Consultar registros existentes para NO sobrescribir ni eliminar capturas previas
  const existentesDb = await prisma.produccionSemanalDepartamento.findMany({
    where: {
      anioIso: ANIO_ISO,
      semanaIso: { gte: 2, lte: 44 },
    },
    select: {
      semanaIso: true,
      claveDeptoReporte: true,
    },
  });

  const existentesSet = new Set(
    existentesDb.map((e) => `${e.semanaIso}|${e.claveDeptoReporte}`)
  );

  const porCrear: Array<{
    semanaIso: number;
    yearWeek: number;
    claveDeptoReporte: string;
    departamentoId: number;
    produccionPares: number;
  }> = [];
  let omitidosCount = 0;

  for (const [semanaIso, nombreDepto, produccionPares] of PRODUCCION_2026) {
    const depto = deptoPorNombre.get(normalizar(nombreDepto))!;
    const claveDeptoReporte = `ID:${depto.id}`;
    if (existentesSet.has(`${semanaIso}|${claveDeptoReporte}`)) {
      omitidosCount += 1;
      continue;
    }
    porCrear.push({
      semanaIso,
      yearWeek: ANIO_ISO * 100 + semanaIso,
      claveDeptoReporte,
      departamentoId: depto.id,
      produccionPares,
    });
  }

  console.log(
    `[seed-produccion-2026] Departamentos (${deptosUnicos.size}): ${Array.from(deptosUnicos).join(", ")}`
  );
  console.log(
    `[seed-produccion-2026] Resumen: ${porCrear.length} registros a crear | ${omitidosCount} existentes conservados sin modificar.`
  );

  if (dryRun) {
    console.log(
      `[DRY-RUN] Simulación finalizada. No se realizó ninguna escritura. Usa --apply para crear los ${porCrear.length} registros faltantes.`
    );
    return;
  }

  if (porCrear.length === 0) {
    console.log(
      `[seed-produccion-2026] Todos los registros ya existen. Cero escrituras realizadas.`
    );
    return;
  }

  let creados = 0;
  await prisma.$transaction(async (tx) => {
    for (const item of porCrear) {
      await tx.produccionSemanalDepartamento.create({
        data: {
          anioIso: ANIO_ISO,
          semanaIso: item.semanaIso,
          yearWeek: item.yearWeek,
          claveDeptoReporte: item.claveDeptoReporte,
          departamentoId: item.departamentoId,
          produccionPares: item.produccionPares,
          notas: "Carga inicial producción 2026",
          creadoPor: usuarioAdmin.id,
        },
      });
      creados += 1;
    }
  });

  console.log(
    `[seed-produccion-2026] Listo: ${creados} registros creados, ${omitidosCount} existentes conservados intactos.`
  );
}

if (import.meta.main) {
  main()
    .catch((err) => {
      console.error("[seed-produccion-2026] Error:", err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
