import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/database";
import { BadRequestError } from "../../../utils/errors";

export const MAX_CONSECUTIVO_UINT32 = 4_294_967_295;

const SERIE_CODIGO_REGEX = /^[A-Z0-9_]{2,40}$/;

export interface ReservaConsecutivosResult {
  serieCodigo: string;
  serieNombre: string;
  inicio: number;
  fin: number;
}

export class ConsecutivosSeriesService {
  normalizarCodigoSerie(raw: string): string {
    const norm = (raw || "").trim().toUpperCase();
    if (!SERIE_CODIGO_REGEX.test(norm)) {
      throw new BadRequestError(
        `Código de serie inválido ('${raw}'). Debe contener entre 2 y 40 caracteres alfanuméricos o guion bajo (A-Z, 0-9, _).`
      );
    }
    return norm;
  }

  async listarSeries() {
    const series = await prisma.consecutivoSerie.findMany({
      orderBy: { codigo: "asc" },
      include: {
        _count: {
          select: { terminales: true },
        },
      },
    });

    return series.map((s) => ({
      codigo: s.codigo,
      nombre: s.nombre,
      ultimoConsecutivo: s.ultimoConsecutivo,
      terminalesCount: s._count.terminales,
      fechaCreacion: s.fechaCreacion,
      fechaActualizacion: s.fechaActualizacion,
    }));
  }

  async crearOActualizarSerie(params: { codigo: string; nombre: string }) {
    const codigo = this.normalizarCodigoSerie(params.codigo);
    const nombre = params.nombre.trim();
    if (nombre.length < 2 || nombre.length > 100) {
      throw new BadRequestError("El nombre de la serie debe tener entre 2 y 100 caracteres.");
    }

    return prisma.consecutivoSerie.upsert({
      where: { codigo },
      create: {
        codigo,
        nombre,
        ultimoConsecutivo: 0,
      },
      update: {
        nombre,
      },
    });
  }

  /**
   * Verifica que la terminal física tenga una serie lógica explícitamente configurada y válida.
   * REGLA ESTRICTA: Nunca deduce una serie por nombre de terminal ni por departamento principal.
   */
  async validarSerieTerminalExplicita(
    tx: Prisma.TransactionClient,
    terminalId: number
  ): Promise<{ codigo: string; nombre: string }> {
    const terminal = await tx.terminal.findUnique({
      where: { id: terminalId },
      select: {
        id: true,
        nombre: true,
        serieConsecutivo: true,
        serie: {
          select: {
            codigo: true,
            nombre: true,
          },
        },
      },
    });

    if (!terminal) {
      throw new BadRequestError(`Terminal #${terminalId} no encontrada.`);
    }

    if (!terminal.serieConsecutivo || !terminal.serie) {
      throw new BadRequestError(
        `La terminal '${terminal.nombre}' no tiene configurada una serie de consecutivo válida. Solicite al administrador asignarla en el módulo de Terminales antes de capturar.`
      );
    }

    return {
      codigo: terminal.serie.codigo,
      nombre: terminal.serie.nombre,
    };
  }

  /**
   * Reserva atómicamente un bloque de `cantidad` consecutivos dentro de una transacción activa
   * mediante bloqueo pesimista a nivel de fila (`SELECT ... FOR UPDATE`) sobre `consecutivos_series`.
   *
   * Garantías:
   * - Serializa únicamente capturas que comparten la misma `serieCodigo`.
   * - Si la transacción hace rollback, el contador revierte automáticamente sin huecos.
   * - Nunca reutiliza números eliminados/cancelados.
   */
  async reservarBloqueConsecutivos(
    tx: Prisma.TransactionClient,
    serieCodigo: string,
    cantidad: number
  ): Promise<ReservaConsecutivosResult> {
    if (!Number.isInteger(cantidad) || cantidad < 1) {
      throw new BadRequestError("La cantidad de consecutivos a reservar debe ser un entero positivo.");
    }

    const locked = await tx.$queryRaw<
      Array<{ codigo: string; nombre: string; ultimo_consecutivo: number | bigint }>
    >`
      SELECT codigo, nombre, ultimo_consecutivo
      FROM consecutivos_series
      WHERE codigo = ${serieCodigo}
      FOR UPDATE
    `;

    if (!locked || locked.length === 0) {
      throw new BadRequestError(
        `La serie de consecutivo '${serieCodigo}' no existe en el catálogo de consecutivos.`
      );
    }

    const actual = Number(locked[0].ultimo_consecutivo);
    const inicio = actual + 1;
    const fin = actual + cantidad;

    if (fin > MAX_CONSECUTIVO_UINT32) {
      throw new BadRequestError(
        `La serie '${serieCodigo}' alcanzó el límite máximo permitido (${MAX_CONSECUTIVO_UINT32}).`
      );
    }

    await tx.$executeRaw`
      UPDATE consecutivos_series
      SET ultimo_consecutivo = ${fin},
          fecha_actualizacion = NOW(3)
      WHERE codigo = ${serieCodigo}
    `;

    return {
      serieCodigo: locked[0].codigo,
      serieNombre: locked[0].nombre,
      inicio,
      fin,
    };
  }
}

export const consecutivosSeriesService = new ConsecutivosSeriesService();
