import { normalizarDeptoCodigoAdorno, normalizarTextoAdorno } from './adorno-sync.service';

export type CertezaEquivalencia = 'ALTA' | 'MEDIA' | 'BAJA';

export interface EquivalenciaAdornoRule {
  /** Departamento de origen reportado en Df_Ado.txt (normalizado, ej. 'ADORNO', 'ACABADO'). */
  defDeptoOrigen: string;
  /** Texto original tal como aparece en Df_Ado.txt. */
  defectoTextoOrigen: string;
  /** Código numérico candidato en el catálogo oficial de defectos. */
  claveCatalogo: number;
  /** Nivel de certeza documental/técnica de la equivalencia. */
  certeza: CertezaEquivalencia;
  /** Solo las equivalencias con `aprobada: true` se aplican automáticamente. */
  aprobada: boolean;
  /** Si es true, las filas coincidentes se omiten deliberadamente sin importar ni reportar pendiente. */
  omitir?: boolean;
  /** Justificación o observación de auditoría. */
  nota: string;
}

/**
 * Registro explícito y auditable de equivalencias históricas para Df_Ado.txt.
 * REGLA DE EXACTITUD: Nunca usa fuzzy matching. Solo se aplican reglas marcadas con
 * `aprobada: true` tras revisión y autorización explícita del usuario/calidad.
 */
export const EQUIVALENCIAS_EXPLICITAS_ADORNO: EquivalenciaAdornoRule[] = [
  // =========================================================================
  // BLOQUE 1 — Equivalencias directas aprobadas por el usuario (#1 al #35)
  // =========================================================================
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Resanado mal o sin',
    claveCatalogo: 1818,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Texto truncado de "Piel mal resanada o sin resanar" en ADORNO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Piel Sucia',
    claveCatalogo: 1832,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto de piel sucia en ADORNO: "Piel sucia de anilina".',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Herrajes manchados',
    claveCatalogo: 1812,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Herrajes despintados , oxidados , manchados" en ADORNO.',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Chapazo',
    claveCatalogo: 1747,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde exactamente a "Sobrecardado / chapazo" en ACABADO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Forro sucio',
    claveCatalogo: 1831,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto de forro sucio en ADORNO: "Forro sucio de anilina".',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Brochuelo mal aplicado',
    claveCatalogo: 1804,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Brochuelo mal aplicado / sin brochuelo" en ADORNO.',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Bordos en talon',
    claveCatalogo: 1545,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'En catálogo de MONTADO figura como "Bordos en talos / pliegues" (errata tipográfica).',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Pespunte safado',
    claveCatalogo: 1433,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único concepto de pespunte safado en PESPUNTE: "Sin presillas, sin pespuntes, mal rematadas, safado".',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Pliegue en chinela',
    claveCatalogo: 1547,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Pliegue en chinela (forro)" en MONTADO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Suela sucia',
    claveCatalogo: 1830,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto de suela sucia en ADORNO: "Suela / Tacon sucio de anilina".',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Costura sucia',
    claveCatalogo: 1731,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto de costura sucia en ACABADO: "Costura landis - stitcher sucia".',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Corte dañado (golpeado)',
    claveCatalogo: 1716,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Equivalente directo a "Corte dañado-golpeado (acabado)" en ACABADO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Diferente concepto',
    claveCatalogo: 1807,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Diferente tono / concepto" en ADORNO.',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Suela dañada',
    claveCatalogo: 1751,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Equivalente directo a "Suela dañada / Suala con falla" en ACABADO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Papel mal colocado',
    claveCatalogo: 1823,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Soporte / papel  mal colocado" en ADORNO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'aplicaciones mal colocadas',
    claveCatalogo: 1802,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Agujetas / motas / aplicaciones mal colocadas" en ADORNO.',
  },
  {
    defDeptoOrigen: 'PRELIMINARES',
    defectoTextoOrigen: 'Arrugas por domado',
    claveCatalogo: 1223,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto de arrugas por domado en PRELIMINARES: "Domado marcado (costilla / arrugas)".',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Pliegues en forro',
    claveCatalogo: 1540,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Equivalente directo a "Pliegues en forro (montado)" en MONTADO.',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Arrugas en chinela',
    claveCatalogo: 1544,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Equivalente directo a "Chinela con arrugas" en MONTADO.',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Sin pespunte',
    claveCatalogo: 1433,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Sin presillas, sin pespuntes, mal rematadas, safado" en PESPUNTE.',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Diferencia de alturas en talones',
    claveCatalogo: 1507,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Plural exacto de "Diferencia de altura en talones" en MONTADO.',
  },
  {
    defDeptoOrigen: 'BORDADO_Y_LASER',
    defectoTextoOrigen: 'Bordado caído',
    claveCatalogo: 1320,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Bordado caido / picado" en BORDADO Y LASER.',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Pespunte caido',
    claveCatalogo: 1425,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Pespunte caído / tranqueado / picado" en PESPUNTE.',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Forro roto',
    claveCatalogo: 1412,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde directamente a "Forro descosido / roto" en PESPUNTE.',
  },
  {
    defDeptoOrigen: 'BORDADO_Y_LASER',
    defectoTextoOrigen: 'Laser mal centrado/borroso',
    claveCatalogo: 1309,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Laser mal centrado" en BORDADO Y LASER.',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Grapa de clavar herradura visible',
    claveCatalogo: 1727,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde directamente a "Grapa de clavar herradura" en ACABADO.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Soporte Sucio',
    claveCatalogo: 1824,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Forma abreviada de "Soporte / papel sucio" en ADORNO.',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Cierre dañado',
    claveCatalogo: 1447,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Cierre quemado o dañado" en PESPUNTE.',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Placa dañada',
    claveCatalogo: 1467,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto activo de placa en ACABADO: "Placa metálica mal colocada, dañada o quebrada".',
  },
  {
    defDeptoOrigen: 'PRELIMINARES',
    defectoTextoOrigen: 'Mal tejido',
    claveCatalogo: 1214,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Único defecto de mal tejido en PRELIMINARES: "Mal tejido zafado en piel o sintético".',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Estaquillas por fuera',
    claveCatalogo: 1726,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Estaquilla por fuera de la planta" en ACABADO.',
  },
  {
    defDeptoOrigen: 'PRELIMINARES',
    defectoTextoOrigen: 'Remache dañados',
    claveCatalogo: 1244,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Remache / herraje dañados" en PRELIMINARES.',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Suela mal fijada',
    claveCatalogo: 1754,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Suela mal fijada / diferente punto de suela" en ACABADO.',
  },
  {
    defDeptoOrigen: 'PRELIMINARES',
    defectoTextoOrigen: 'Estoperol mal colocado',
    claveCatalogo: 1204,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Corresponde a "Piedra / estoperol /  cristales mal colocados" en PRELIMINARES.',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Forro arugado',
    claveCatalogo: 1809,
    certeza: 'ALTA',
    aprobada: true,
    nota: 'Errata ortográfica de "Forro arrugado" en ADORNO.',
  },

  // =========================================================================
  // BLOQUE 2 — Reglas revisadas con el usuario (#36..#40, #52..#55 aprobadas)
  // =========================================================================
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Mal conformado',
    claveCatalogo: 1836,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #37: en ADORNO corresponde a 1836 ("Sin conformar / sin conformar").',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Arrugas en chinela',
    claveCatalogo: 1544,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #40: aunque TXT reporta ADORNO, el defecto oficial es 1544 ("Chinela con arrugas", MONTADO).',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Mal armado',
    claveCatalogo: 1441,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #38: asignar 1441 ("Accesorio mal armado", PESPUNTE).',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Rayador visible',
    claveCatalogo: 1429,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #39: asignar clave histórica 1429 ("Rayador visible...", PESPUNTE).',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Bordos en punta',
    claveCatalogo: 1542,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #42: asignar 1542 ("Pliegue en punta", MONTADO).',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Suela mal pintada',
    claveCatalogo: 1620,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #43: asignar 1620 ("Suela mal pintada / sin pintar", AVIOS).',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Remate chueco',
    claveCatalogo: 1443,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #44: asignar clave histórica 1443 ("Pespunte ( remate chueco )", PESPUNTE INACT).',
  },
  {
    defDeptoOrigen: 'PRELIMINARES',
    defectoTextoOrigen: 'Mal deshebrados - Hebras de bordado',
    claveCatalogo: 1318,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #47: asignar 1318 ("Hebras de bordado", BORDADO Y LASER).',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Casco y contrafuerte mal activado',
    claveCatalogo: 1501,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #45: asignar clave histórica 1501 ("Casco mal activado", MONTADO INACT).',
  },
  {
    defDeptoOrigen: 'MONTADO',
    defectoTextoOrigen: 'Vivo viboreado',
    claveCatalogo: 1439,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #46: asignar clave histórica 1439 ("Vivo mal colocado ( viboreado, comido, volado)", PESPUNTE INACT).',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Hebra de landis',
    claveCatalogo: 1811,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #49: asignar 1811 ("Hebra de landis- stitcher", ADORNO).',
  },
  {
    defDeptoOrigen: 'PRELIMINARES',
    defectoTextoOrigen: 'Sin piedra / estoperol / cristales',
    claveCatalogo: 1233,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #51: asignar 1233 ("Sin piedra / cristales", PRELIMINARES).',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Filos mal pintados',
    claveCatalogo: 1255,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #53: asignar 1255 ("Filos sin pintar / Mal pintado", PRELIMINARES).',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Rayador visible',
    claveCatalogo: 1429,
    certeza: 'MEDIA',
    aprobada: true,
    nota: 'Confirmado #54: asignar clave histórica 1429 ("Rayador visible...", PESPUNTE).',
  },
  {
    defDeptoOrigen: 'ADORNO',
    defectoTextoOrigen: 'Arrugas',
    claveCatalogo: 1817,
    certeza: 'BAJA',
    aprobada: true,
    nota: 'Confirmado #36: asignar 1817 ("Tubos con arrugas", ADORNO).',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Sin tiro',
    claveCatalogo: 1753,
    certeza: 'BAJA',
    aprobada: false,
    omitir: true,
    nota: 'Omitida explícitamente por calidad (#41): no existe definición; no se asigna ni se importa.',
  },
  {
    defDeptoOrigen: 'AVIOS',
    defectoTextoOrigen: 'Injerto dañado',
    claveCatalogo: 1606,
    certeza: 'BAJA',
    aprobada: true,
    nota: 'Confirmado #52: asignar 1606 ("Injerto despegado", AVIOS).',
  },
  {
    defDeptoOrigen: 'KIT_DE_COMPLEMENTOS',
    defectoTextoOrigen: 'Filos sin pintar',
    claveCatalogo: 1255,
    certeza: 'BAJA',
    aprobada: true,
    nota: 'Confirmado #50: asignar 1255 ("Filos sin pintar / Mal pintado", PRELIMINARES) para KIT DE COMPLEMENTOS.',
  },
  {
    defDeptoOrigen: 'ACABADO',
    defectoTextoOrigen: 'Forro dañado',
    claveCatalogo: 1107,
    certeza: 'BAJA',
    aprobada: true,
    nota: 'Confirmado #48: asignar clave histórica 1107 ("Forro dañado...", CORTE INACT).',
  },
  {
    defDeptoOrigen: 'PESPUNTE',
    defectoTextoOrigen: 'Forro dañado',
    claveCatalogo: 1412,
    certeza: 'BAJA',
    aprobada: true,
    nota: 'Confirmado #55: asignar clave histórica 1412 ("Forro descosido / roto", PESPUNTE).',
  },
];

export function construirIndiceEquivalenciasAdorno(
  reglas: EquivalenciaAdornoRule[] = EQUIVALENCIAS_EXPLICITAS_ADORNO,
): Map<string, EquivalenciaAdornoRule> {
  const mapa = new Map<string, EquivalenciaAdornoRule>();
  const textoUnicoAprobado = new Map<string, EquivalenciaAdornoRule | 'CONFLICTO'>();

  for (const r of reglas) {
    if (r.claveCatalogo === 9999) continue; // Nunca asignar clave ficticia 9999
    const deptoNorm = normalizarDeptoCodigoAdorno(r.defDeptoOrigen);
    const textNorm = normalizarTextoAdorno(r.defectoTextoOrigen);
    if (!textNorm) continue;

    // Guardar incluso reglas pendientes (aprobada: false) por clave exacta depto|texto
    // para impedir que un fallback genérico sobrescriba un caso aún pendiente de revisión.
    mapa.set(`${deptoNorm}|${textNorm}`, r);

    if (r.aprobada) {
      const prev = textoUnicoAprobado.get(textNorm);
      if (!prev) {
        textoUnicoAprobado.set(textNorm, r);
      } else if (prev !== 'CONFLICTO' && prev.claveCatalogo !== r.claveCatalogo) {
        textoUnicoAprobado.set(textNorm, 'CONFLICTO');
      }
    }
  }

  for (const [textNorm, rule] of textoUnicoAprobado.entries()) {
    if (rule !== 'CONFLICTO') {
      mapa.set(`*|${textNorm}`, rule);
    }
  }

  return mapa;
}

/**
 * Consulta si una regla está configurada explícitamente para omitirse sin importar ni quedar como pendiente.
 */
export function debeOmitirseFilaAdorno(params: {
  defDeptoTexto: string;
  defectoTexto: string;
  indiceEquivalencias: Map<string, EquivalenciaAdornoRule>;
}): boolean {
  const deptoNorm = normalizarDeptoCodigoAdorno(params.defDeptoTexto || 'ADORNO');
  const textNorm = normalizarTextoAdorno(params.defectoTexto);
  if (!textNorm) return false;

  const exacta = params.indiceEquivalencias.get(`${deptoNorm}|${textNorm}`);
  if (exacta?.omitir) return true;
  if (exacta) return false;

  const fallback = params.indiceEquivalencias.get(`*|${textNorm}`);
  return Boolean(fallback?.omitir);
}

export function buscarEquivalenciaExplicitaAdorno(params: {
  defDeptoTexto: string;
  defectoTexto: string;
  indiceEquivalencias: Map<string, EquivalenciaAdornoRule>;
}): EquivalenciaAdornoRule | null {
  const deptoNorm = normalizarDeptoCodigoAdorno(params.defDeptoTexto || 'ADORNO');
  const textNorm = normalizarTextoAdorno(params.defectoTexto);
  if (!textNorm) return null;

  const exacta = params.indiceEquivalencias.get(`${deptoNorm}|${textNorm}`);
  if (exacta) {
    return exacta.aprobada && !exacta.omitir ? exacta : null;
  }

  // Fallback futuro por texto aprobado inequívoco cuando llegue bajo otro departamento
  const fallback = params.indiceEquivalencias.get(`*|${textNorm}`);
  return fallback && fallback.aprobada && !fallback.omitir ? fallback : null;
}
