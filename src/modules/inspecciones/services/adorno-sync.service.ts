import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../config/database';
import { legacySyncLockService } from './legacy-sync-lock.service';
import { parseFechaLegacy } from './legacy-incremental-sync.service';
import {
  EQUIVALENCIAS_EXPLICITAS_ADORNO,
  buscarEquivalenciaExplicitaAdorno,
  construirIndiceEquivalenciasAdorno,
  debeOmitirseFilaAdorno,
  type EquivalenciaAdornoRule,
} from './adorno-equivalencias';

export const ARCHIVO_ADORNO_TXT = 'Df_Ado.txt';
/** Clave ficticia heredada de Access que nunca debe asignarse ni importarse como defecto real. */
export const CLAVE_PROHIBIDA_HISTORICA_ADORNO = 9999;

export interface CatalogoDefectoAdorno {
  id: number;
  clave: number;
  defecto: string;
  departamentoId: number;
  lineaExclusiva: string | null;
  activo?: boolean;
  eliminadoEn?: Date | null;
}

export interface AdornoSyncOptions {
  filePath?: string;
  baseDir?: string;
  dryRun?: boolean;
  stabilityDelayMs?: number;
  lockTtlMs?: number;
  /** Lista opcional de equivalencias explícitas (por defecto EQUIVALENCIAS_EXPLICITAS_ADORNO). */
  equivalencias?: EquivalenciaAdornoRule[];
  /** Callback de cancelación segura evaluado antes de escrituras en MySQL (rollback limpio si retorna truthy). */
  shouldAbort?: () => boolean | string | null | Promise<boolean | string | null>;
}

export interface AdornoPendienteItem {
  lineNumber: number;
  motivo:
    | 'AMBIGUO'
    | 'NO_IDENTIFICADO'
    | 'DEPTO_NO_IDENTIFICADO'
    | 'FILA_INCOMPLETA'
    | 'ERROR_FORMATO';
  defDeptoTexto: string;
  defectoTexto: string;
  modelo: string;
  fechaTexto: string;
  pares: number;
  candidatosClaves?: number[];
  detalleFormato?: string;
}

export interface TsvParsedRecord {
  lineNumber: number;
  fields: string[];
  errorFormato?: string;
}

export interface DecodedAdornoContent {
  contenido: string;
  encoding: 'utf8-bom' | 'utf8' | 'utf16le' | 'utf16be' | 'windows-1252';
  hadBom: boolean;
}

/**
 * Decodifica el archivo binario detectando BOM (UTF-8 / UTF-16) o UTF-8 válido,
 * con fallback oficial a Windows-1252 (ANSI usado por Access/Excel en México).
 */
export function decodificarContenidoAdorno(buffer: Buffer): DecodedAdornoContent {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return {
      contenido: buffer.subarray(3).toString('utf8'),
      encoding: 'utf8-bom',
      hadBom: true,
    };
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return {
      contenido: new TextDecoder('utf-16le').decode(buffer.subarray(2)),
      encoding: 'utf16le',
      hadBom: true,
    };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return {
      contenido: new TextDecoder('utf-16be').decode(buffer.subarray(2)),
      encoding: 'utf16be',
      hadBom: true,
    };
  }

  let hasHighBytes = false;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i]! >= 0x80) {
      hasHighBytes = true;
      break;
    }
  }

  if (hasHighBytes) {
    try {
      const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      return {
        contenido: utf8Text.replace(/^\uFEFF/, ''),
        encoding: 'utf8',
        hadBom: false,
      };
    } catch {
      // Secuencias ANSI/CP1252 (ej. 0xF1 'ñ', 0xF3 'ó', 0xCD 'Í'): no es UTF-8
    }
  }

  return {
    contenido: new TextDecoder('windows-1252').decode(buffer).replace(/^\uFEFF/, ''),
    encoding: 'windows-1252',
    hadBom: false,
  };
}

/**
 * Parser TSV compatible con RFC-4180: soporta campos entrecomillados con `"..."`,
 * comillas dobles escapadas (`""` -> `"`), comas, acentos, `ñ`, tabulaciones y saltos
 * de línea embebidos dentro de comillas, detectando errores de formato estructural.
 */
export function parsearTsvAdorno(contenido: string): TsvParsedRecord[] {
  const records: TsvParsedRecord[] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let atFieldStart = true;
  let afterClosingQuote = false;
  let unescapedQuoteInUnquoted = false;
  let trailingCharsError = false;
  let currentLine = 1;
  let recordStartLine = 1;

  const pushRecord = (forceFormatError?: string) => {
    row.push(field);
    const hasContent = row.some((c) => c.trim().length > 0);
    if (hasContent || forceFormatError) {
      let errorFormato = forceFormatError;
      if (!errorFormato && trailingCharsError) {
        errorFormato = 'Texto inesperado después de comilla de cierre';
      } else if (!errorFormato && unescapedQuoteInUnquoted) {
        errorFormato = 'Comilla doble sin escapar dentro de campo sin comillas';
      }
      records.push({
        lineNumber: recordStartLine,
        fields: row,
        ...(errorFormato ? { errorFormato } : {}),
      });
    }
    row = [];
    field = '';
    atFieldStart = true;
    afterClosingQuote = false;
    unescapedQuoteInUnquoted = false;
    trailingCharsError = false;
    recordStartLine = currentLine + 1;
  };

  for (let i = 0; i < contenido.length; i++) {
    const ch = contenido[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (contenido[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else {
        if (ch === '\r') {
          field += '\n';
          if (contenido[i + 1] === '\n') i++;
          currentLine++;
        } else if (ch === '\n') {
          field += '\n';
          currentLine++;
        } else {
          field += ch;
        }
      }
      continue;
    }

    if ((atFieldStart || (!inQuotes && !afterClosingQuote && field.length > 0 && /^[ \u00A0]+$/.test(field))) && ch === '"') {
      field = '';
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (afterClosingQuote) {
      if (ch === '\t') {
        row.push(field);
        field = '';
        atFieldStart = true;
        afterClosingQuote = false;
        continue;
      }
      if (ch === '\r') {
        if (contenido[i + 1] === '\n') i++;
        pushRecord();
        currentLine++;
        recordStartLine = currentLine;
        continue;
      }
      if (ch === '\n') {
        pushRecord();
        currentLine++;
        recordStartLine = currentLine;
        continue;
      }
      if (ch === ' ') {
        // Tolerar espacio trailing tras comilla de cierre antes del tabulador
        continue;
      }
      trailingCharsError = true;
      field += ch;
      afterClosingQuote = false;
      continue;
    }

    if (ch === '\t') {
      row.push(field);
      field = '';
      atFieldStart = true;
      afterClosingQuote = false;
      continue;
    }
    if (ch === '\r') {
      if (contenido[i + 1] === '\n') i++;
      pushRecord();
      currentLine++;
      recordStartLine = currentLine;
      continue;
    }
    if (ch === '\n') {
      pushRecord();
      currentLine++;
      recordStartLine = currentLine;
      continue;
    }
    if (ch === '"' && !atFieldStart) {
      unescapedQuoteInUnquoted = true;
    }
    field += ch;
    atFieldStart = false;
  }

  if (inQuotes) {
    pushRecord('Comilla de cierre faltante al final del registro');
  } else if (field.length > 0 || row.length > 0) {
    pushRecord();
  }

  return records;
}

export interface AdornoParsedRow {
  dataRowIndex: number;
  lineNumber: number;
  fechaTexto: string;
  fechaParseada: Date;
  fechaIso: string;
  listaTxt: string;
  loteTxt: string;
  lineaTxt: 'L1' | 'L2' | null;
  /** Línea real de captura en ADORNO derivada de Usuario (MBC Adorno 1/2/3). */
  lineaCapturaAdorno: 'L1' | 'L2' | 'L3' | null;
  /** Línea responsable del defecto (exclusivamente para ADORNO -> ACABADO). */
  lineaResponsableTexto: 'L1' | 'L2' | null;
  modelo: string;
  defDeptoTexto: string;
  defDeptoId: number;
  defectoId: number;
  defectoClave: number;
  defectoNombreTxt: string;
  defectoNombreCatalogo: string;
  origenResolucion: 'EXACTA' | 'EQUIVALENCIA';
  pares: number;
  usuarioTexto: string;
  occurrenceKey: string;
  identityKey: string;
  noOriginal: string;
  hashFila: string;
}

export interface AdornoSyncResult {
  archivo: string;
  dryRun: boolean;
  estado: 'EXITOSO' | 'SIMULADO' | 'BLOQUEADO' | 'FALLIDO';
  sincronizacionId?: number;
  ejecucionUuid?: string;
  totalLineasLeidas: number;
  coincidenciasExactas: number;
  resueltosPorEquivalencia: number;
  omitidosPorRegla: number;
  ambiguos: number;
  noIdentificados: number;
  filasIncompletas: number;
  filasConErrorFormato: number;
  nuevosPorInsertar: number;
  yaExistentesOmitidos: number;
  actualizadosPorCambio: number;
  pendientes: AdornoPendienteItem[];
  resumenPendientesAgrupado: Array<{
    motivo: string;
    defDeptoTexto: string;
    defectoTexto: string;
    ocurrencias: number;
    totalPares: number;
    candidatosClaves?: number[];
  }>;
  mensajeError?: string;
}

/**
 * Normalización canónica exclusiva para comparación contra el catálogo (nunca muta el texto original).
 * Repara daños conocidos de exportación ASCII/ANSI (acentos perdidos o `ñ` omitida) sin aproximar conceptos.
 */
export function normalizarTextoAdorno(str: string): string {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/DAADA/g, 'DANADA')
    .replace(/DAADO/g, 'DANADO')
    .replace(/TAMAO/g, 'TAMANO')
    .replace(/BORDADO Y LSER/g, 'BORDADO Y LASER')
    .replace(/BORDADO LSER/g, 'BORDADO Y LASER')
    .replace(/PESPUENTE/g, 'PESPUNTE')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizarUsuarioAdorno(raw: string): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toLocaleUpperCase('es-MX');
}

export function normalizarDeptoCodigoAdorno(raw: string): string {
  const n = normalizarTextoAdorno(raw);
  if (!n) return '';
  if (n === 'BORDADO' || n === 'BORDADO Y LASER' || n === 'BORDADO LSER') return 'BORDADO_Y_LASER';
  if (n === 'PREMONTADO' || n === 'PRELIMINARES') return 'PRELIMINARES';
  if (n === 'PESPUNTE' || n === 'PESPUENTE' || n === 'PESPUNTE OPERATIVO') return 'PESPUNTE';
  if (n === 'AVIOS' || n === 'AVIO') return 'AVIOS';
  return n.replace(/\s+/g, '_');
}

export function parseLineaAdorno(raw: string): 'L1' | 'L2' | null {
  const v = (raw || '').trim().toUpperCase();
  if (!v) return null;
  if (v === 'L1' || v === '1' || v === 'LINEA 1') return 'L1';
  if (v === 'L2' || v === '2' || v === 'LINEA 2') return 'L2';
  return null;
}

/**
 * Deriva la línea real de captura dentro de ADORNO únicamente a partir del usuario del TXT.
 * Fernando Mendoza u otros usuarios históricos no identifican línea de ADORNO -> null.
 */
export function parseLineaCapturaAdorno(usuarioTexto: string): 'L1' | 'L2' | 'L3' | null {
  const norm = normalizarTextoAdorno(usuarioTexto);
  if (norm === 'MBC ADORNO 1') return 'L1';
  if (norm === 'MBC ADORNO 2') return 'L2';
  if (norm === 'MBC ADORNO 3') return 'L3';
  return null;
}

export function parseFechaAdorno(fechaRaw: string): Date | null {
  return parseFechaLegacy(fechaRaw);
}

/**
 * Resuelve el defecto del catálogo oficial únicamente por coincidencia exacta normalizada.
 * Si el texto normalizado coincide con más de un defecto incluso tras filtrar por departamento,
 * lo reporta como AMBIGUO para evitar asignaciones erróneas.
 */
export function resolverDefectoAdorno(params: {
  defectoTexto: string;
  defDeptoId: number | null;
  indicePorNombre: Map<string, CatalogoDefectoAdorno[]>;
}):
  | { estado: 'EXACTA'; defecto: CatalogoDefectoAdorno }
  | { estado: 'AMBIGUO'; candidatosClaves: number[] }
  | { estado: 'NO_IDENTIFICADO' } {
  const norm = normalizarTextoAdorno(params.defectoTexto);
  if (!norm) return { estado: 'NO_IDENTIFICADO' };

  const candidatosAll = (params.indicePorNombre.get(norm) ?? []).filter(
    (c) => c.clave !== CLAVE_PROHIBIDA_HISTORICA_ADORNO,
  );
  if (candidatosAll.length === 0) return { estado: 'NO_IDENTIFICADO' };

  const activos = candidatosAll.filter((c) => c.activo !== false && !c.eliminadoEn);
  const candidatos = activos.length > 0 ? activos : candidatosAll;

  if (candidatos.length === 1) {
    return { estado: 'EXACTA', defecto: candidatos[0]! };
  }

  if (candidatos.length > 1) {
    if (params.defDeptoId !== null) {
      const filtrados = candidatos.filter((c) => c.departamentoId === params.defDeptoId);
      if (filtrados.length === 1) {
        return { estado: 'EXACTA', defecto: filtrados[0]! };
      }
      if (filtrados.length > 1) {
        return { estado: 'AMBIGUO', candidatosClaves: filtrados.map((c) => c.clave) };
      }
    }
    return { estado: 'AMBIGUO', candidatosClaves: candidatos.map((c) => c.clave) };
  }

  return { estado: 'NO_IDENTIFICADO' };
}

export function construirIndiceDefectosAdorno(
  catalogo: CatalogoDefectoAdorno[],
): Map<string, CatalogoDefectoAdorno[]> {
  const mapa = new Map<string, CatalogoDefectoAdorno[]>();
  for (const item of catalogo) {
    if (item.clave === CLAVE_PROHIBIDA_HISTORICA_ADORNO) continue;
    const key = normalizarTextoAdorno(item.defecto);
    if (!key) continue;
    const arr = mapa.get(key);
    if (arr) {
      arr.push(item);
    } else {
      mapa.set(key, [item]);
    }
  }
  return mapa;
}

export function calcularHashFilaAdorno(params: {
  fechaIso: string;
  lineaTxt: string;
  lineaCapturaAdorno: string;
  lineaResponsable: string;
  modelo: string;
  defDeptoNorm: string;
  defectoClave: number;
  pares: number;
  usuarioNorm: string;
  occIndex: number;
}): string {
  const payload = [
    ARCHIVO_ADORNO_TXT,
    params.fechaIso,
    params.lineaTxt || 'NONE',
    params.lineaCapturaAdorno || 'NONE',
    params.lineaResponsable || 'NONE',
    params.modelo,
    params.defDeptoNorm,
    String(params.defectoClave),
    String(params.pares),
    params.usuarioNorm,
    String(params.occIndex),
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function construirContentKeyAdorno(params: {
  fechaIso: string;
  modelo: string;
  defDeptoTexto: string;
  defectoNombre: string;
  pares: number;
  usuarioTexto: string;
}): string {
  return [
    params.fechaIso,
    normalizarTextoAdorno(params.modelo),
    normalizarDeptoCodigoAdorno(params.defDeptoTexto),
    normalizarTextoAdorno(params.defectoNombre),
    String(params.pares),
    normalizarTextoAdorno(params.usuarioTexto),
  ].join('|');
}

/**
 * Clave de identidad estable de fila TXT (excluye pares y línea editables),
 * permitiendo detectar cambios en cantidad de pares o línea sin duplicar registros.
 */
export function construirIdentityKeyAdorno(params: {
  fechaIso: string;
  modelo: string;
  defDeptoTexto: string;
  defectoNombre: string;
  usuarioTexto: string;
}): string {
  return [
    params.fechaIso,
    normalizarTextoAdorno(params.modelo),
    normalizarDeptoCodigoAdorno(params.defDeptoTexto),
    normalizarTextoAdorno(params.defectoNombre),
    normalizarTextoAdorno(params.usuarioTexto),
  ].join('|');
}

export class AdornoSyncService {
  resolveAdornoFilePath(options: AdornoSyncOptions = {}): string {
    if (options.filePath) return options.filePath;
    const customDir = options.baseDir || process.env.HISTORICO_DEFECTOS_DIR;
    const candidates = [
      customDir ? path.join(customDir, ARCHIVO_ADORNO_TXT) : null,
      `H:\\CALIDAD\\App\\Quality System\\DataBase\\${ARCHIVO_ADORNO_TXT}`,
      `\\\\200.1.1.58\\usuariosmbc\\CALIDAD\\App\\Quality System\\DataBase\\${ARCHIVO_ADORNO_TXT}`,
      `\\\\GC-SRV-ARCHI-01.gc.com\\USUARIOSMBC\\CALIDAD\\App\\Quality System\\DataBase\\${ARCHIVO_ADORNO_TXT}`,
      `C:\\Servidor\\Aplicaciones\\Calidad-MBC\\Documentacion\\DtaosBse\\${ARCHIVO_ADORNO_TXT}`,
    ].filter((p): p is string => Boolean(p));

    for (const p of candidates) {
      try {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          return p;
        }
      } catch {
        // continuar con siguiente ruta candidata
      }
    }

    throw new Error(
      `ARCHIVO_ADORNO_NO_DISPONIBLE: No se encontró ${ARCHIVO_ADORNO_TXT} en las rutas configuradas.`,
    );
  }

  parseContent(params: {
    contentLatin1: string;
    deptoMap: Map<string, number>;
    indicePorNombre: Map<string, CatalogoDefectoAdorno[]>;
    indicePorClave?: Map<number, CatalogoDefectoAdorno>;
    indiceEquivalencias?: Map<string, EquivalenciaAdornoRule>;
    equivalencias?: EquivalenciaAdornoRule[];
    adornoDeptoId: number;
    acabadoDeptoId?: number;
  }): {
    totalLineasLeidas: number;
    validRows: AdornoParsedRow[];
    pendientes: AdornoPendienteItem[];
    coincidenciasExactas: number;
    resueltosPorEquivalencia: number;
    omitidosPorRegla: number;
    ambiguos: number;
    noIdentificados: number;
    filasIncompletas: number;
    filasConErrorFormato: number;
  } {
    const parsedRecords = parsearTsvAdorno(params.contentLatin1.replace(/^\uFEFF/, ''));
    if (parsedRecords.length === 0) {
      throw new Error(`ESTRUCTURA_INVALIDA: El archivo ${ARCHIVO_ADORNO_TXT} está vacío.`);
    }

    const header = parsedRecords[0]!.fields.map((h) => normalizarTextoAdorno(h.trim()));
    if (!header.includes('FECHA') || !header.includes('DEFECTO') || !header.includes('PRS')) {
      throw new Error(
        `ESTRUCTURA_INVALIDA: El encabezado de ${ARCHIVO_ADORNO_TXT} no contiene las columnas esperadas.`,
      );
    }

    const indicePorClave =
      params.indicePorClave ??
      new Map<number, CatalogoDefectoAdorno>(
        Array.from(params.indicePorNombre.values())
          .flat()
          .filter((d) => d.clave !== CLAVE_PROHIBIDA_HISTORICA_ADORNO)
          .map((d) => [d.clave, d]),
      );
    const indiceEquivalencias =
      params.indiceEquivalencias ??
      construirIndiceEquivalenciasAdorno(params.equivalencias ?? EQUIVALENCIAS_EXPLICITAS_ADORNO);

    const validRows: AdornoParsedRow[] = [];
    const pendientes: AdornoPendienteItem[] = [];
    const identityCounters = new Map<string, number>();

    let totalLineasLeidas = 0;
    let coincidenciasExactas = 0;
    let resueltosPorEquivalencia = 0;
    let omitidosPorRegla = 0;
    let ambiguos = 0;
    let noIdentificados = 0;
    let filasIncompletas = 0;
    let filasConErrorFormato = 0;

    for (let i = 1; i < parsedRecords.length; i++) {
      const rec = parsedRecords[i]!;
      const parts = rec.fields.map((p) => p.trim());
      if (normalizarTextoAdorno(parts[1] || '') === 'DEPARTAMENTO') continue;

      totalLineasLeidas++;
      const dataRowIndex = totalLineasLeidas;
      const lineNumber = rec.lineNumber;

      if (rec.errorFormato || parts.length < 12) {
        filasConErrorFormato++;
        const detalle =
          rec.errorFormato ??
          `Número de columnas inválido (${parts.length}); se esperaban columnas separadas por tabulador`;
        pendientes.push({
          lineNumber,
          motivo: 'ERROR_FORMATO',
          defDeptoTexto: parts[8] || '',
          defectoTexto: parts[10] || parts[0] || '',
          modelo: (parts[6] || '').toUpperCase(),
          fechaTexto: parts[2] || '',
          pares: 0,
          detalleFormato: detalle,
        });
        continue;
      }

      const fechaTexto = parts[2] || '';
      const fechaParseada = parseFechaAdorno(fechaTexto);
      const listaTxt = (parts[3] || '').trim();
      const loteTxt = (parts[4] || '').trim();
      const lineaTxt = parseLineaAdorno(parts[5] || '');
      const modelo = (parts[6] || '').trim().toUpperCase();
      const defDeptoTexto = (parts[8] || '').trim();
      const defectoTextoRaw = (parts[10] || '').trim();
      const pares = parseInt(parts[11] || '', 10);
      const usuarioTextoRaw = (parts[13] || '').trim();
      const usuarioTexto = normalizarUsuarioAdorno(usuarioTextoRaw);

      if (!fechaParseada || !modelo || !defectoTextoRaw || !Number.isInteger(pares) || pares <= 0) {
        filasIncompletas++;
        pendientes.push({
          lineNumber,
          motivo: 'FILA_INCOMPLETA',
          defDeptoTexto,
          defectoTexto: defectoTextoRaw,
          modelo,
          fechaTexto,
          pares: Number.isNaN(pares) ? 0 : pares,
        });
        continue;
      }

      if (debeOmitirseFilaAdorno({ defDeptoTexto, defectoTexto: defectoTextoRaw, indiceEquivalencias })) {
        omitidosPorRegla++;
        continue;
      }

      const defDeptoCode = normalizarDeptoCodigoAdorno(defDeptoTexto);
      const defDeptoId = defDeptoCode ? params.deptoMap.get(defDeptoCode) ?? null : null;

      // Primero intentar coincidencia exacta en catálogo cuando el departamento es válido
      let defResuelto: CatalogoDefectoAdorno | null = null;
      let origenResolucion: 'EXACTA' | 'EQUIVALENCIA' = 'EXACTA';

      if (!defDeptoTexto || defDeptoId !== null) {
        const resolucion = resolverDefectoAdorno({
          defectoTexto: defectoTextoRaw,
          defDeptoId,
          indicePorNombre: params.indicePorNombre,
        });

        if (resolucion.estado === 'EXACTA') {
          defResuelto = resolucion.defecto;
        } else if (resolucion.estado === 'AMBIGUO') {
          ambiguos++;
          pendientes.push({
            lineNumber,
            motivo: 'AMBIGUO',
            defDeptoTexto,
            defectoTexto: defectoTextoRaw,
            modelo,
            fechaTexto,
            pares,
            candidatosClaves: resolucion.candidatosClaves,
          });
          continue;
        }
      }

      // Si no hubo match exacto (o el depto TXT requiere regla explícita), revisar únicamente equivalencias aprobadas
      if (!defResuelto) {
        const reglaEq = buscarEquivalenciaExplicitaAdorno({
          defDeptoTexto,
          defectoTexto: defectoTextoRaw,
          indiceEquivalencias,
        });
        if (reglaEq && reglaEq.claveCatalogo !== CLAVE_PROHIBIDA_HISTORICA_ADORNO) {
          const defCat = indicePorClave.get(reglaEq.claveCatalogo) ?? null;
          if (defCat && defCat.clave !== CLAVE_PROHIBIDA_HISTORICA_ADORNO) {
            defResuelto = defCat;
            origenResolucion = 'EQUIVALENCIA';
          }
        }
      }

      if (!defResuelto) {
        if (defDeptoTexto && defDeptoId === null) {
          noIdentificados++;
          pendientes.push({
            lineNumber,
            motivo: 'DEPTO_NO_IDENTIFICADO',
            defDeptoTexto,
            defectoTexto: defectoTextoRaw,
            modelo,
            fechaTexto,
            pares,
          });
        } else {
          noIdentificados++;
          pendientes.push({
            lineNumber,
            motivo: 'NO_IDENTIFICADO',
            defDeptoTexto,
            defectoTexto: defectoTextoRaw,
            modelo,
            fechaTexto,
            pares,
          });
        }
        continue;
      }

      if (origenResolucion === 'EQUIVALENCIA') {
        resueltosPorEquivalencia++;
      } else {
        coincidenciasExactas++;
      }

      const def = defResuelto;
      const acabadoDeptoId = params.acabadoDeptoId ?? params.deptoMap.get('ACABADO') ?? -1;
      const resolvedDefDeptoId = defDeptoId ?? def.departamentoId ?? params.adornoDeptoId;
      const esFlujoAdornoAcabado = resolvedDefDeptoId === acabadoDeptoId;
      const mismoDeptoPropietario = def.departamentoId === acabadoDeptoId;
      const lineaExclusivaAcabado =
        esFlujoAdornoAcabado &&
        mismoDeptoPropietario &&
        (def.lineaExclusiva === 'L1' || def.lineaExclusiva === 'L2')
          ? def.lineaExclusiva
          : null;

      // Regla de negocio:
      // - inspecciones_cabecera.linea_texto = línea real de captura en ADORNO (MBC Adorno 1/2/3)
      // - inspecciones_detalle.linea_responsable_texto = solo ADORNO -> ACABADO (TXT o lineaExclusiva de ACABADO)
      const lineaCapturaAdorno = parseLineaCapturaAdorno(usuarioTexto);
      const lineaResponsableTexto = esFlujoAdornoAcabado
        ? (lineaTxt ?? lineaExclusivaAcabado ?? null)
        : null;

      const fechaIso = fechaParseada.toISOString().split('T')[0]!;
      const occKey = construirContentKeyAdorno({
        fechaIso,
        modelo,
        defDeptoTexto: defDeptoTexto || 'ADORNO',
        defectoNombre: defectoTextoRaw,
        pares,
        usuarioTexto,
      });
      const identityKey = construirIdentityKeyAdorno({
        fechaIso,
        modelo,
        defDeptoTexto: defDeptoTexto || 'ADORNO',
        defectoNombre: defectoTextoRaw,
        usuarioTexto: usuarioTextoRaw,
      });
      const occIndex = (identityCounters.get(identityKey) ?? 0) + 1;
      identityCounters.set(identityKey, occIndex);

      const stableIdHash = crypto
        .createHash('sha256')
        .update(`${ARCHIVO_ADORNO_TXT}|${identityKey}|${occIndex}`)
        .digest('hex');
      const noOriginal = `ADO-H-${stableIdHash.slice(0, 16)}`;

      const hashFila = calcularHashFilaAdorno({
        fechaIso,
        lineaTxt: lineaTxt ?? '',
        lineaCapturaAdorno: lineaCapturaAdorno ?? '',
        lineaResponsable: lineaResponsableTexto ?? '',
        modelo,
        defDeptoNorm: defDeptoCode || 'ADORNO',
        defectoClave: def.clave,
        pares,
        usuarioNorm: normalizarTextoAdorno(usuarioTexto),
        occIndex,
      });

      validRows.push({
        dataRowIndex,
        lineNumber,
        fechaTexto,
        fechaParseada,
        fechaIso,
        listaTxt,
        loteTxt,
        lineaTxt,
        lineaCapturaAdorno,
        lineaResponsableTexto,
        modelo,
        defDeptoTexto: defDeptoTexto || 'ADORNO',
        defDeptoId: resolvedDefDeptoId,
        defectoId: def.id,
        defectoClave: def.clave,
        defectoNombreTxt: defectoTextoRaw,
        defectoNombreCatalogo: def.defecto,
        origenResolucion,
        pares,
        usuarioTexto,
        occurrenceKey: occKey,
        identityKey,
        noOriginal,
        hashFila,
      });
    }

    return {
      totalLineasLeidas,
      validRows,
      pendientes,
      coincidenciasExactas,
      resueltosPorEquivalencia,
      omitidosPorRegla,
      ambiguos,
      noIdentificados,
      filasIncompletas,
      filasConErrorFormato,
    };
  }

  private agruparPendientes(pendientes: AdornoPendienteItem[]) {
    const mapa = new Map<
      string,
      {
        motivo: string;
        defDeptoTexto: string;
        defectoTexto: string;
        ocurrencias: number;
        totalPares: number;
        candidatosClaves?: number[];
      }
    >();

    for (const p of pendientes) {
      const k = `${p.motivo}|${normalizarDeptoCodigoAdorno(p.defDeptoTexto)}|${normalizarTextoAdorno(p.defectoTexto)}`;
      const prev = mapa.get(k);
      if (prev) {
        prev.ocurrencias += 1;
        prev.totalPares += p.pares;
      } else {
        mapa.set(k, {
          motivo: p.motivo,
          defDeptoTexto: p.defDeptoTexto || '(vacío)',
          defectoTexto: p.defectoTexto || '(vacío)',
          ocurrencias: 1,
          totalPares: p.pares,
          candidatosClaves: p.candidatosClaves,
        });
      }
    }

    return Array.from(mapa.values()).sort((a, b) => b.totalPares - a.totalPares);
  }

  async sync(options: AdornoSyncOptions = {}): Promise<AdornoSyncResult> {
    const dryRun = Boolean(options.dryRun);
    const lockTtlMs = options.lockTtlMs ?? 120_000;
    const ownerUuid = legacySyncLockService.generateOwnerUuid();

    const checkShouldAbort = async (stage: string): Promise<void> => {
      if (!options.shouldAbort) return;
      const reason = await options.shouldAbort();
      if (reason) {
        const msg =
          typeof reason === 'string' && reason.trim().length > 0
            ? reason
            : `Sincronización ADORNO cancelada de forma segura en etapa ${stage}.`;
        throw new Error(`CANCELACION_SEGURA_ADORNO: ${msg}`);
      }
    };

    await checkShouldAbort('BEFORE_ACQUIRE_LOCK');

    if (!dryRun) {
      const acquired = await legacySyncLockService.acquireLock(
        ARCHIVO_ADORNO_TXT,
        ownerUuid,
        lockTtlMs,
      );
      if (!acquired) {
        return {
          archivo: ARCHIVO_ADORNO_TXT,
          dryRun,
          estado: 'BLOQUEADO',
          totalLineasLeidas: 0,
          coincidenciasExactas: 0,
          resueltosPorEquivalencia: 0,
          omitidosPorRegla: 0,
          ambiguos: 0,
          noIdentificados: 0,
          filasIncompletas: 0,
          filasConErrorFormato: 0,
          nuevosPorInsertar: 0,
          yaExistentesOmitidos: 0,
          actualizadosPorCambio: 0,
          pendientes: [],
          resumenPendientesAgrupado: [],
          mensajeError: `El archivo ${ARCHIVO_ADORNO_TXT} está bloqueado por otro proceso en ejecución.`,
        };
      }
    }

    let executionRecordId: number | null = null;
    let executionUuid: string | undefined = undefined;

    try {
      const filePath = this.resolveAdornoFilePath(options);
      const stat = fs.statSync(filePath);
      const fileBuffer = fs.readFileSync(filePath);
      const decoded = decodificarContenidoAdorno(fileBuffer);
      const contentLatin1 = decoded.contenido;
      const fileHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

      if (!dryRun) {
        await checkShouldAbort('BEFORE_START_EXECUTION');
        const execInit = await legacySyncLockService.startExecution({
          archivo: ARCHIVO_ADORNO_TXT,
          departamento: 'ADORNO',
          hashSha256Archivo: fileHash,
          tamanoBytes: BigInt(stat.size),
          fechaModificacionTxt: stat.mtime,
        });
        executionRecordId = execInit.id;
        executionUuid = execInit.ejecucionUuid;
      }

      const [departamentosDb, defectosDb, usuariosDb, existingOrigens] = await Promise.all([
        prisma.departamento.findMany({
          where: { eliminadoEn: null },
          select: { id: true, codigo: true, nombre: true, estado: true },
        }),
        prisma.defecto
          .findMany({
            select: {
              id: true,
              clave: true,
              defecto: true,
              departamentoId: true,
              lineaExclusiva: true,
              activo: true,
              eliminadoEn: true,
            },
          })
          .catch(async () => {
            const base = await prisma.defecto.findMany({
              select: {
                id: true,
                clave: true,
                defecto: true,
                departamentoId: true,
                activo: true,
                eliminadoEn: true,
              },
            });
            return base.map((b) => ({ ...b, lineaExclusiva: null as string | null }));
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
                    eliminadoEn: true,
                    inspectorId: true,
                    inspectorTexto: true,
                    lineaTexto: true,
                  },
                },
              },
            },
          },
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
      const indicePorClave = new Map<number, CatalogoDefectoAdorno>(
        defectosDb
          .filter((d) => d.clave !== CLAVE_PROHIBIDA_HISTORICA_ADORNO)
          .map((d) => [d.clave, d]),
      );
      const indiceEquivalencias = construirIndiceEquivalenciasAdorno(
        options.equivalencias ?? EQUIVALENCIAS_EXPLICITAS_ADORNO,
      );

      const userMap = new Map<string, number>();
      for (const u of usuariosDb) {
        userMap.set(normalizarTextoAdorno(u.nombre), u.id);
        userMap.set(normalizarTextoAdorno(u.usuario), u.id);
      }
      const superAdminId =
        usuariosDb.find((u) => u.usuario === 'super.admin' || u.usuario === 'admin')?.id ??
        usuariosDb[0]?.id ??
        1;

      const parsed = this.parseContent({
        contentLatin1,
        deptoMap,
        indicePorNombre,
        indicePorClave,
        indiceEquivalencias,
        adornoDeptoId,
        acabadoDeptoId,
      });

      // Reconciliar contra existentes:
      // 1) Por noOriginal directo (ADO-H-... de corridas nuevas o ADO-N posicional con mismo modelo+fecha)
      // 2) Por cola de contenido exacto (occKey)
      // 3) Por cola de identidad estable (sin pares/línea) para detectar ediciones en TXT sin duplicar
      const existingByNoOriginal = new Map<string, (typeof existingOrigens)[number]>();
      const existingByOccQueue = new Map<string, Array<(typeof existingOrigens)[number]>>();
      const existingByIdentityQueue = new Map<string, Array<(typeof existingOrigens)[number]>>();
      const matchedExistingIds = new Set<number>();

      const takeUnmatched = (
        queue?: Array<(typeof existingOrigens)[number]>,
      ): (typeof existingOrigens)[number] | undefined => {
        if (!queue) return undefined;
        while (queue.length > 0) {
          const item = queue.shift()!;
          if (!matchedExistingIds.has(item.id)) return item;
        }
        return undefined;
      };

      for (const ex of existingOrigens) {
        if (ex.noOriginal) {
          existingByNoOriginal.set(`${ex.anioOrigen}|${ex.noOriginal}`, ex);
        }
        const fechaIsoEx = ex.fechaParseada
          ? ex.fechaParseada.toISOString().split('T')[0]!
          : '';
        const occKeyEx = construirContentKeyAdorno({
          fechaIso: fechaIsoEx,
          modelo: ex.modelo || '',
          defDeptoTexto: ex.defDepto || 'ADORNO',
          defectoNombre: ex.defectoNombre || '',
          pares: ex.pares ?? 0,
          usuarioTexto: ex.usuarioTexto || '',
        });
        const idKeyEx = construirIdentityKeyAdorno({
          fechaIso: fechaIsoEx,
          modelo: ex.modelo || '',
          defDeptoTexto: ex.defDepto || 'ADORNO',
          defectoNombre: ex.defectoNombre || '',
          usuarioTexto: ex.usuarioTexto || '',
        });

        const occQ = existingByOccQueue.get(occKeyEx);
        if (occQ) occQ.push(ex);
        else existingByOccQueue.set(occKeyEx, [ex]);

        const idQ = existingByIdentityQueue.get(idKeyEx);
        if (idQ) idQ.push(ex);
        else existingByIdentityQueue.set(idKeyEx, [ex]);
      }

      const toInsert: AdornoParsedRow[] = [];
      const toUpdate: Array<{
        row: AdornoParsedRow;
        existing: (typeof existingOrigens)[number];
        esLegacyPreexistente: boolean;
      }> = [];
      let yaExistentesOmitidos = 0;

      for (const row of parsed.validRows) {
        const anio = row.fechaParseada.getUTCFullYear();
        let existing: (typeof existingOrigens)[number] | undefined = undefined;

        const directMatch = existingByNoOriginal.get(`${anio}|${row.noOriginal}`);
        if (directMatch && !matchedExistingIds.has(directMatch.id)) {
          existing = directMatch;
        }

        if (!existing) {
          const legacyPosMatch = existingByNoOriginal.get(`${anio}|ADO-${row.dataRowIndex}`);
          const fechaPosEx = legacyPosMatch?.fechaParseada
            ? legacyPosMatch.fechaParseada.toISOString().split('T')[0]!
            : '';
          if (
            legacyPosMatch &&
            !matchedExistingIds.has(legacyPosMatch.id) &&
            (legacyPosMatch.modelo || '').trim().toUpperCase() === row.modelo &&
            fechaPosEx === row.fechaIso &&
            normalizarTextoAdorno(legacyPosMatch.defectoNombre || '') ===
              normalizarTextoAdorno(row.defectoNombreTxt)
          ) {
            existing = legacyPosMatch;
          }
        }

        if (!existing) {
          existing = takeUnmatched(existingByOccQueue.get(row.occurrenceKey));
        }
        if (!existing) {
          existing = takeUnmatched(existingByIdentityQueue.get(row.identityKey));
        }

        if (!existing) {
          toInsert.push(row);
          continue;
        }

        matchedExistingIds.add(existing.id);

        if (existing.detalle?.eliminadoEn || existing.detalle?.inspeccion?.eliminadoEn) {
          yaExistentesOmitidos++;
          continue;
        }

        const esLegacyPreexistente = /^ADO-\d+$/.test(existing.noOriginal || '');
        const fechaIsoEx = existing.fechaParseada
          ? existing.fechaParseada.toISOString().split('T')[0]!
          : '';
        const mismoTxtLegacy =
          fechaIsoEx === row.fechaIso &&
          (existing.modelo || '').trim().toUpperCase() === row.modelo &&
          normalizarDeptoCodigoAdorno(existing.defDepto || 'ADORNO') ===
            normalizarDeptoCodigoAdorno(row.defDeptoTexto) &&
          normalizarTextoAdorno(existing.defectoNombre || '') ===
            normalizarTextoAdorno(row.defectoNombreTxt) &&
          (existing.pares ?? 0) === row.pares &&
          (row.lineaTxt === null || existing.linea === row.lineaTxt);

        const mismoUsuarioExacto = (existing.usuarioTexto || '').trim() === row.usuarioTexto;
        const mismoInspectorCabeceraExacto =
          !existing.detalle?.inspeccion ||
          esLegacyPreexistente ||
          (existing.detalle.inspeccion.inspectorTexto || '').trim() === row.usuarioTexto;

        if (existing.hashFila === row.hashFila && mismoUsuarioExacto && mismoInspectorCabeceraExacto) {
          yaExistentesOmitidos++;
        } else if (esLegacyPreexistente && existing.defectoClave !== 9999 && mismoTxtLegacy) {
          // Registros históricos ADO-1..N ya identificados en catálogo no se alteran si el TXT no cambió
          yaExistentesOmitidos++;
        } else {
          toUpdate.push({ row, existing, esLegacyPreexistente });
        }
      }

      const resumenPendientesAgrupado = this.agruparPendientes(parsed.pendientes);

      if (dryRun) {
        return {
          archivo: ARCHIVO_ADORNO_TXT,
          dryRun: true,
          estado: 'SIMULADO',
          totalLineasLeidas: parsed.totalLineasLeidas,
          coincidenciasExactas: parsed.coincidenciasExactas,
          resueltosPorEquivalencia: parsed.resueltosPorEquivalencia,
          omitidosPorRegla: parsed.omitidosPorRegla,
          ambiguos: parsed.ambiguos,
          noIdentificados: parsed.noIdentificados,
          filasIncompletas: parsed.filasIncompletas,
          filasConErrorFormato: parsed.filasConErrorFormato,
          nuevosPorInsertar: toInsert.length,
          yaExistentesOmitidos,
          actualizadosPorCambio: toUpdate.length,
          pendientes: parsed.pendientes,
          resumenPendientesAgrupado,
        };
      }

      if (toInsert.length > 0 || toUpdate.length > 0) {
        await checkShouldAbort('BEFORE_TRANSACTION');
        await prisma.$transaction(
          async (tx) => {
            await checkShouldAbort('TX_START');
            // Solo buscar lotes reales existentes si el TXT trajo un código de lote real;
            // nunca fabricar lotes ficticios LOTE-* ni lista 'N/A'.
            const lotesRealesTxt = Array.from(
              new Set(
                [...toInsert, ...toUpdate.map((u) => u.row)]
                  .map((r) => r.loteTxt)
                  .filter((l) => l.length > 0),
              ),
            );

            const loteIdMap = new Map<string, number>();
            if (lotesRealesTxt.length > 0) {
              const lotesDb = await tx.produccionLote.findMany({
                where: { lote: { in: lotesRealesTxt }, eliminadoEn: null },
                select: { id: true, lote: true },
              });
              for (const l of lotesDb) loteIdMap.set(l.lote, l.id);
            }

            const headerCache = new Map<string, number>();

            const getOrCreateHeader = async (row: AdornoParsedRow, loteId: number | null): Promise<number> => {
              const inspectorId =
                userMap.get(normalizarTextoAdorno(row.usuarioTexto)) ?? superAdminId;
              const inspectorTextoVal = row.usuarioTexto ? row.usuarioTexto.substring(0, 150) : null;
              const inspectorNorm = normalizarTextoAdorno(row.usuarioTexto);
              const sessionKey = `${loteId ?? 'SIN_LOTE'}|${row.modelo}|${inspectorId}|${inspectorNorm}|${adornoDeptoId}|${row.fechaIso}|${row.lineaCapturaAdorno ?? ''}`;
              if (headerCache.has(sessionKey)) return headerCache.get(sessionKey)!;

              const dayStart = new Date(`${row.fechaIso}T00:00:00.000Z`);
              const dayEnd = new Date(`${row.fechaIso}T23:59:59.999Z`);

              const existingHeader = await tx.inspeccionCabecera.findFirst({
                where: {
                  procedencia: 'LEGACY',
                  loteId,
                  ...(loteId === null ? { modeloTexto: row.modelo } : {}),
                  inspectorId,
                  inspectorTexto: inspectorTextoVal,
                  departamentoAuditoriaId: adornoDeptoId,
                  lineaTexto: row.lineaCapturaAdorno,
                  eliminadoEn: null,
                  fechaInspeccion: { gte: dayStart, lte: dayEnd },
                },
                select: { id: true, inspectorTexto: true },
              });
              if (existingHeader) {
                if ((existingHeader.inspectorTexto ?? null) !== inspectorTextoVal) {
                  await checkShouldAbort('BEFORE_UPDATE_HEADER_CASE');
                  await tx.inspeccionCabecera.update({
                    where: { id: existingHeader.id },
                    data: { inspectorTexto: inspectorTextoVal, actualizadoPor: superAdminId },
                  });
                }
                headerCache.set(sessionKey, existingHeader.id);
                return existingHeader.id;
              }

              await checkShouldAbort('BEFORE_CREATE_HEADER');
              const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
              const folio = `ADO-${row.fechaIso.replace(/-/g, '')}-${rand}`.substring(0, 30);

              const created = await tx.inspeccionCabecera.create({
                data: {
                  folio,
                  loteId,
                  modeloTexto: row.modelo.substring(0, 30),
                  inspectorId,
                  inspectorTexto: inspectorTextoVal,
                  departamentoAuditoriaId: adornoDeptoId,
                  lineaId: null,
                  lineaTexto: row.lineaCapturaAdorno,
                  horma: null,
                  fechaInspeccion: row.fechaParseada,
                  estado: 'RECHAZADO',
                  procedencia: 'LEGACY',
                  notas: 'Sincronización Adorno (Df_Ado.txt)',
                  creadoPor: superAdminId,
                },
                select: { id: true },
              });
              headerCache.set(sessionKey, created.id);
              return created.id;
            };

            for (const row of toInsert) {
              await checkShouldAbort('BEFORE_INSERT_ROW');
              const loteId = row.loteTxt ? (loteIdMap.get(row.loteTxt) ?? null) : null;

              const anioOrigen = row.fechaParseada.getUTCFullYear();
              const origen = await tx.inspeccionHistoricaOrigen.create({
                data: {
                  archivoOrigen: ARCHIVO_ADORNO_TXT,
                  anioOrigen,
                  noOriginal: row.noOriginal,
                  hashFila: row.hashFila,
                  departamento: 'ADORNO',
                  fechaTexto: row.fechaTexto,
                  fechaParseada: row.fechaParseada,
                  lista: row.listaTxt ? row.listaTxt.substring(0, 30) : null,
                  lote: row.loteTxt ? row.loteTxt.substring(0, 30) : null,
                  linea: row.lineaTxt,
                  modelo: row.modelo,
                  descripcion: null,
                  defDepto: row.defDeptoTexto,
                  defectoClave: row.defectoClave,
                  defectoNombre: row.defectoNombreTxt,
                  pares: row.pares,
                  horma: null,
                  usuarioTexto: row.usuarioTexto || null,
                },
              });

              const cabeceraId = await getOrCreateHeader(row, loteId);
              await tx.inspeccionDetalle.create({
                data: {
                  inspeccionId: cabeceraId,
                  defectoId: row.defectoId,
                  defDeptoId: row.defDeptoId,
                  paresDefectuosos: row.pares,
                  lineaResponsableTexto: row.lineaResponsableTexto,
                  esDeptoExterno: row.defDeptoId !== adornoDeptoId,
                  historicoOrigenId: origen.id,
                  notas: null,
                  creadoPor: superAdminId,
                },
              });
            }

            for (const { row, existing, esLegacyPreexistente } of toUpdate) {
              await checkShouldAbort('BEFORE_UPDATE_ROW');
              const nuevaLineaOrigen =
                esLegacyPreexistente && existing.linea !== null && row.lineaTxt === null
                  ? existing.linea
                  : row.lineaTxt;

              await tx.historicoModificacionLegacy.create({
                data: {
                  historicoOrigenId: existing.id,
                  sincronizacionId: executionRecordId!,
                  hashAnterior: existing.hashFila,
                  hashNuevo: row.hashFila,
                  valoresAnteriores: {
                    defectoClave: existing.defectoClave,
                    linea: existing.linea,
                    pares: existing.pares,
                    usuarioTexto: existing.usuarioTexto,
                  },
                  valoresNuevos: {
                    defectoClave: row.defectoClave,
                    linea: nuevaLineaOrigen,
                    pares: row.pares,
                    usuarioTexto: row.usuarioTexto || null,
                  },
                },
              });

              await tx.inspeccionHistoricaOrigen.update({
                where: { id: existing.id },
                data: {
                  hashFila: row.hashFila,
                  linea: nuevaLineaOrigen,
                  defDepto: row.defDeptoTexto,
                  defectoClave: row.defectoClave,
                  defectoNombre: row.defectoNombreTxt,
                  pares: row.pares,
                  usuarioTexto: row.usuarioTexto || null,
                },
              });

              let detalleDestinoId = existing.detalle && !existing.detalle.eliminadoEn
                ? existing.detalle.id
                : null;
              let cabeceraDestinoId = existing.detalle && !existing.detalle.eliminadoEn
                ? existing.detalle.inspeccionId
                : null;

              // Para históricos ADO-1..N cuyo detalle previo tenía historicoOrigenId = NULL,
              // localizar el detalle legacy exacto y vincularlo sin alterar campos ajenos al TXT.
              if (detalleDestinoId === null && esLegacyPreexistente && existing.fechaParseada) {
                const dayStart = new Date(`${row.fechaIso}T00:00:00.000Z`);
                const dayEnd = new Date(`${row.fechaIso}T23:59:59.999Z`);
                const candidatoDetalle = await tx.inspeccionDetalle.findFirst({
                  where: {
                    eliminadoEn: null,
                    historicoOrigenId: null,
                    paresDefectuosos: existing.pares ?? row.pares,
                    notas: existing.defectoNombre ?? row.defectoNombreTxt,
                    inspeccion: {
                      procedencia: 'LEGACY',
                      departamentoAuditoriaId: adornoDeptoId,
                      eliminadoEn: null,
                      fechaInspeccion: { gte: dayStart, lte: dayEnd },
                      OR: [
                        { lote: { modelo: existing.modelo ?? row.modelo } },
                        { modeloTexto: existing.modelo ?? row.modelo },
                      ],
                    },
                  },
                  select: { id: true, inspeccionId: true },
                });
                if (candidatoDetalle) {
                  detalleDestinoId = candidatoDetalle.id;
                  cabeceraDestinoId = candidatoDetalle.inspeccionId;
                }
              }

              if (detalleDestinoId !== null) {
                let targetCabeceraId = cabeceraDestinoId;
                const oldCabeceraId = cabeceraDestinoId;

                if (!esLegacyPreexistente && cabeceraDestinoId !== null && existing.detalle?.inspeccion) {
                  const inspActual = existing.detalle.inspeccion;
                  const targetInspectorId =
                    userMap.get(normalizarTextoAdorno(row.usuarioTexto)) ?? superAdminId;
                  const targetInspectorTexto = row.usuarioTexto ? row.usuarioTexto.substring(0, 150) : null;
                  const cambioCabecera =
                    inspActual.inspectorId !== targetInspectorId ||
                    (inspActual.inspectorTexto ?? null) !== targetInspectorTexto ||
                    (inspActual.lineaTexto ?? null) !== row.lineaCapturaAdorno;

                  if (cambioCabecera) {
                    const loteIdRow = row.loteTxt ? (loteIdMap.get(row.loteTxt) ?? null) : null;
                    targetCabeceraId = await getOrCreateHeader(row, loteIdRow);
                  }
                }

                await tx.inspeccionDetalle.update({
                  where: { id: detalleDestinoId },
                  data: {
                    ...(targetCabeceraId !== null && targetCabeceraId !== oldCabeceraId
                      ? { inspeccionId: targetCabeceraId }
                      : {}),
                    defectoId: row.defectoId,
                    defDeptoId: row.defDeptoId,
                    paresDefectuosos: row.pares,
                    lineaResponsableTexto: row.lineaResponsableTexto,
                    esDeptoExterno: row.defDeptoId !== adornoDeptoId,
                    historicoOrigenId: existing.id,
                    actualizadoPor: superAdminId,
                  },
                });

                if (oldCabeceraId !== null && targetCabeceraId !== oldCabeceraId) {
                  const restantes = await tx.inspeccionDetalle.count({
                    where: { inspeccionId: oldCabeceraId, eliminadoEn: null },
                  });
                  if (restantes === 0) {
                    await tx.inspeccionCabecera.update({
                      where: { id: oldCabeceraId },
                      data: { eliminadoEn: new Date(), actualizadoPor: superAdminId },
                    });
                  }
                }
              }
            }
          },
          { maxWait: 30_000, timeout: 120_000 },
        );
      }

      await checkShouldAbort('BEFORE_COMPLETE_EXECUTION');

      if (executionRecordId) {
        await legacySyncLockService.completeExecution(executionRecordId, {
          registrosDetectados: parsed.totalLineasLeidas,
          registrosInsertados: toInsert.length,
          registrosActualizados: toUpdate.length,
          registrosOmitidos: yaExistentesOmitidos,
          registrosRechazados: parsed.pendientes.length,
          erroresCount: parsed.pendientes.length,
          detalleErrores:
            resumenPendientesAgrupado.length > 0
              ? { pendientesAgrupados: resumenPendientesAgrupado.slice(0, 100) }
              : undefined,
        });
      }

      return {
        archivo: ARCHIVO_ADORNO_TXT,
        dryRun: false,
        estado: 'EXITOSO',
        sincronizacionId: executionRecordId ?? undefined,
        ejecucionUuid: executionUuid,
        totalLineasLeidas: parsed.totalLineasLeidas,
        coincidenciasExactas: parsed.coincidenciasExactas,
        resueltosPorEquivalencia: parsed.resueltosPorEquivalencia,
        omitidosPorRegla: parsed.omitidosPorRegla,
        ambiguos: parsed.ambiguos,
        noIdentificados: parsed.noIdentificados,
        filasIncompletas: parsed.filasIncompletas,
        filasConErrorFormato: parsed.filasConErrorFormato,
        nuevosPorInsertar: toInsert.length,
        yaExistentesOmitidos,
        actualizadosPorCambio: toUpdate.length,
        pendientes: parsed.pendientes,
        resumenPendientesAgrupado,
      };
    } catch (err: any) {
      const errorMsg = err?.message || String(err);

      if (executionRecordId) {
        await legacySyncLockService.failExecution(executionRecordId, {
          mensaje: errorMsg,
          timestamp: new Date().toISOString(),
        });
      }
      return {
        archivo: ARCHIVO_ADORNO_TXT,
        dryRun,
        estado: 'FALLIDO',
        sincronizacionId: executionRecordId ?? undefined,
        ejecucionUuid: executionUuid,
        totalLineasLeidas: 0,
        coincidenciasExactas: 0,
        resueltosPorEquivalencia: 0,
        omitidosPorRegla: 0,
        ambiguos: 0,
        noIdentificados: 0,
        filasIncompletas: 0,
        filasConErrorFormato: 0,
        nuevosPorInsertar: 0,
        yaExistentesOmitidos: 0,
        actualizadosPorCambio: 0,
        pendientes: [],
        resumenPendientesAgrupado: [],
        mensajeError: errorMsg,
      };
    } finally {
      if (!dryRun) {
        await legacySyncLockService.releaseLock(ARCHIVO_ADORNO_TXT, ownerUuid);
      }
    }
  }
}

export const adornoSyncService = new AdornoSyncService();
