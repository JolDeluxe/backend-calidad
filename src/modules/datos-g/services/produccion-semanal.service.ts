import { prisma } from "../../../config/database";
import { resolverLineaActiva } from "../../../utils/lineas.utils";
import {
  BadRequestError,
  ForbiddenError,
} from "../../../utils/errors";
import {
  auditService,
  type AuditContext,
} from "../../audit/services/audit.service";
import type {
  GuardarConfiguracionVigenciaBody,
  GuardarProduccionSemanalBody,
} from "../datos-g.schema";
import {
  resolverSemanaObjetivoJunta,
  validarYObtenerSemanaOperativa,
} from "./datos-g-calendario.utils";
import {
  CLAVE_META_GENERAL_REPORTE,
  obtenerCapacidadesDatosG,
  obtenerLineasActivasDatosG,
  resolverConfiguracionDepartamentosEnSemana,
  resolverLineaActivaDatosG,
  resolverMetaGeneralEnSemana,
} from "./datos-g-config.utils";

export class ProduccionSemanalService {
  async obtenerContextoInicial(usuarioId: number) {
    const { objetivo, enCursoPlanta } = resolverSemanaObjetivoJunta();
    const [capacidades, lineasDisponibles, aniosProd] = await Promise.all([
      obtenerCapacidadesDatosG(usuarioId),
      obtenerLineasActivasDatosG(),
      prisma.produccionSemanalDepartamento.findMany({
        select: { anioIso: true },
        distinct: ["anioIso"],
      }),
    ]);

    const aniosSet = new Set<number>([
      2024,
      2025,
      objetivo.anioIso,
      enCursoPlanta.anioIso,
    ]);

    for (const r of aniosProd) aniosSet.add(r.anioIso);

    const aniosDisponibles = Array.from(aniosSet).sort((a, b) => b - a);

    return {
      capacidades,
      lineasDisponibles,
      semanaObjetivoDefault: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        codigo: objetivo.codigo,
        fechaInicio: objetivo.fechaInicio,
        fechaFin: objetivo.fechaFin,
        label: objetivo.label,
      },
      semanaEnCursoPlanta: {
        anioIso: enCursoPlanta.anioIso,
        semanaIso: enCursoPlanta.semanaIso,
        yearWeek: enCursoPlanta.yearWeek,
        codigo: enCursoPlanta.codigo,
        fechaInicio: enCursoPlanta.fechaInicio,
        fechaFin: enCursoPlanta.fechaFin,
        label: enCursoPlanta.label,
      },
      aniosDisponibles,
    };
  }

  async consultarProduccionSemana(params: {
    anioIso?: number;
    semanaIso?: number;
    lineaId?: number;
  }) {
    const { objetivo } = resolverSemanaObjetivoJunta(params.anioIso, params.semanaIso);
    const { lineasDisponibles, lineaActiva } = await resolverLineaActivaDatosG(params.lineaId);

    const configs = await resolverConfiguracionDepartamentosEnSemana(
      objetivo.yearWeek,
      lineaActiva?.id
    );
    const deptoIdsLinea = configs
      .map((c) => c.departamentoId)
      .filter((id): id is number => id !== null);

    const [produccionesDb, defectosGroup] = await Promise.all([
      prisma.produccionSemanalDepartamento.findMany({
        where: {
          anioIso: objetivo.anioIso,
          semanaIso: objetivo.semanaIso,
        },
        include: {
          creador: { select: { nombre: true } },
          actualizador: { select: { nombre: true } },
        },
      }),
      deptoIdsLinea.length > 0
        ? prisma.inspeccionDetalle.groupBy({
            by: ["defDeptoId"],
            where: {
              eliminadoEn: null,
              defDeptoId: { in: deptoIdsLinea },
              inspeccion: {
                eliminadoEn: null,
                fechaInspeccion: {
                  gte: objetivo.inicioUtc,
                  lt: objetivo.finUtc,
                },
              },
            },
            _sum: { paresDefectuosos: true },
          })
        : Promise.resolve([]),
    ]);

    const prodMap = new Map(produccionesDb.map((p) => [p.claveDeptoReporte, p]));
    const defMap = new Map(
      defectosGroup.map((d) => [d.defDeptoId, d._sum.paresDefectuosos || 0])
    );

    const departamentos = configs.map((cfg) => {
      const reg = prodMap.get(cfg.claveDeptoReporte);
      const paresDefectuosos =
        cfg.departamentoId !== null ? defMap.get(cfg.departamentoId) || 0 : 0;

      const estadoProduccion = !reg
        ? "SIN_CAPTURA"
        : reg.produccionPares === 0
          ? "CAPTURADA_CERO"
          : "CAPTURADA_POSITIVA";

      return {
        claveDeptoReporte: cfg.claveDeptoReporte,
        departamentoId: cfg.departamentoId,
        codigo: cfg.codigo,
        nombre: cfg.nombre,
        esExternoSinCatalogo: cfg.esExternoSinCatalogo,
        incluirEnReporte: cfg.incluirEnReporte,
        ordenReporte: cfg.ordenReporte,
        estadoProduccion,
        produccionPares: reg ? reg.produccionPares : null,
        devolucionesPares: reg ? reg.devolucionesPares : null,
        notas: reg?.notas || null,
        paresDefectuososSemana: paresDefectuosos,
        actualizadoEn: reg ? reg.fechaActualizacion.toISOString() : null,
        actualizadoPorNombre:
          reg?.actualizador?.nombre || reg?.creador?.nombre || null,
      };
    });

    return {
      lineaActiva,
      lineasDisponibles,
      semana: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        codigo: objetivo.codigo,
        fechaInicio: objetivo.fechaInicio,
        fechaFin: objetivo.fechaFin,
        label: objetivo.label,
      },
      departamentos,
    };
  }

  async guardarProduccionSemanal(
    body: GuardarProduccionSemanalBody,
    usuarioId: number,
    contexto?: AuditContext
  ) {
    const semana = validarYObtenerSemanaOperativa(body.anioIso, body.semanaIso);
    const capacidades = await obtenerCapacidadesDatosG(usuarioId);

    // Verificar claves repetidas en el mismo payload
    const clavesPayload = new Set<string>();
    for (const item of body.registros) {
      if (clavesPayload.has(item.claveDeptoReporte)) {
        throw new BadRequestError(
          `Clave de departamento duplicada en la solicitud: ${item.claveDeptoReporte}`
        );
      }
      clavesPayload.add(item.claveDeptoReporte);
    }

    return prisma.$transaction(async (tx) => {
      if (!capacidades.puedeCapturarProduccion) {
        throw new ForbiddenError(
          "Acceso denegado: no cuenta con permiso para capturar producción semanal."
        );
      }

      // Validar existencia real en catálogo para claves ID:<id> (nunca crear departamentos automáticamente)
      const idsCatalogoSolicitados = body.registros
        .filter((r) => r.claveDeptoReporte.startsWith("ID:"))
        .map((r) => Number(r.claveDeptoReporte.slice(3)));

      if (idsCatalogoSolicitados.length > 0) {
        const deptosExistentes = await tx.departamento.findMany({
          where: { id: { in: idsCatalogoSolicitados }, eliminadoEn: null },
          select: { id: true },
        });
        const setIdsValidos = new Set(deptosExistentes.map((d) => d.id));
        for (const idReq of idsCatalogoSolicitados) {
          if (!setIdsValidos.has(idReq)) {
            throw new BadRequestError(
              `El departamento catalogado con ID ${idReq} no existe o está eliminado.`
            );
          }
        }
      }

      const existentes = await tx.produccionSemanalDepartamento.findMany({
        where: {
          anioIso: semana.anioIso,
          semanaIso: semana.semanaIso,
          claveDeptoReporte: { in: Array.from(clavesPayload) },
        },
      });
      const existentesMap = new Map(existentes.map((e) => [e.claveDeptoReporte, e]));

      const valoresAnteriores: Record<string, unknown> = {};
      const valoresPosteriores: Record<string, unknown> = {};

      for (const item of body.registros) {
        const previo = existentesMap.get(item.claveDeptoReporte);
        valoresAnteriores[item.claveDeptoReporte] = previo
          ? {
              produccionPares: previo.produccionPares,
              devolucionesPares: previo.devolucionesPares,
              notas: previo.notas,
            }
          : null;

        const esCatalogo = item.claveDeptoReporte.startsWith("ID:");
        const deptoId = esCatalogo ? Number(item.claveDeptoReporte.slice(3)) : null;
        const codigoExt = !esCatalogo
          ? item.departamentoCodigoExterno || item.claveDeptoReporte.replace(/^EXT:/, "")
          : null;
        const nombreExt = !esCatalogo
          ? item.departamentoNombreExterno ||
            (codigoExt ? codigoExt.replace(/_/g, " ") : null)
          : null;

        if (item.produccionPares === null) {
          if (previo) {
            await tx.produccionSemanalDepartamento.delete({
              where: { id: previo.id },
            });
          }
          valoresPosteriores[item.claveDeptoReporte] = null;
        } else {
          const guardado = await tx.produccionSemanalDepartamento.upsert({
            where: {
              unique_prod_anio_semana_clave: {
                anioIso: semana.anioIso,
                semanaIso: semana.semanaIso,
                claveDeptoReporte: item.claveDeptoReporte,
              },
            },
            create: {
              anioIso: semana.anioIso,
              semanaIso: semana.semanaIso,
              yearWeek: semana.yearWeek,
              claveDeptoReporte: item.claveDeptoReporte,
              departamentoId: deptoId,
              departamentoCodigoExterno: codigoExt,
              departamentoNombreExterno: nombreExt,
              produccionPares: item.produccionPares,
              devolucionesPares: item.devolucionesPares ?? null,
              notas: item.notas || null,
              creadoPor: usuarioId,
            },
            update: {
              produccionPares: item.produccionPares,
              devolucionesPares:
                item.devolucionesPares !== undefined
                  ? item.devolucionesPares
                  : previo?.devolucionesPares ?? null,
              notas: item.notas !== undefined ? item.notas : previo?.notas ?? null,
              actualizadoPor: usuarioId,
            },
          });

          valoresPosteriores[item.claveDeptoReporte] = {
            produccionPares: guardado.produccionPares,
            devolucionesPares: guardado.devolucionesPares,
            notas: guardado.notas,
          };
        }
      }

      await auditService.registrarEvento(
        {
          accion: "PRODUCCION_SEMANAL_GUARDADA",
          modulo: "DATOS_G",
          entidad: "produccion_semanal",
          entidadId: String(semana.yearWeek),
          descripcion: `Captura/actualización de producción manual para semana ${semana.codigo}`,
          valoresAnteriores,
          valoresPosteriores,
          metadatos: {
            anioIso: semana.anioIso,
            semanaIso: semana.semanaIso,
            yearWeek: semana.yearWeek,
          },
          contexto,
        },
        tx
      );

      return {
        anioIso: semana.anioIso,
        semanaIso: semana.semanaIso,
        yearWeek: semana.yearWeek,
        codigo: semana.codigo,
        registrosProcesados: body.registros.length,
      };
    });
  }

  async consultarConfiguracionReporte(params: {
    anioIso?: number;
    semanaIso?: number;
    lineaId?: number;
  }) {
    const { objetivo } = resolverSemanaObjetivoJunta(params.anioIso, params.semanaIso);
    const { lineasDisponibles, lineaActiva } = await resolverLineaActivaDatosG(params.lineaId);

    const [departamentosConfig, metaGeneralPct, historialVigencias] = await Promise.all([
      resolverConfiguracionDepartamentosEnSemana(objetivo.yearWeek, lineaActiva?.id),
      resolverMetaGeneralEnSemana(objetivo.yearWeek, lineaActiva?.id),
      prisma.configuracionReporteDeptoVigencia.findMany({
        where: lineaActiva ? { lineaId: lineaActiva.id } : undefined,
        take: 40,
        orderBy: [{ vigenteDesdeYearWeek: "desc" }, { fechaActualizacion: "desc" }],
        include: {
          departamento: { select: { codigo: true, nombre: true } },
          creador: { select: { nombre: true } },
          actualizador: { select: { nombre: true } },
        },
      }),
    ]);

    return {
      lineaActiva,
      lineasDisponibles,
      semanaConsultada: {
        anioIso: objetivo.anioIso,
        semanaIso: objetivo.semanaIso,
        yearWeek: objetivo.yearWeek,
        codigo: objetivo.codigo,
        label: objetivo.label,
      },
      metaGeneralPct,
      departamentos: departamentosConfig,
      historialVigencias: historialVigencias.map((v) => ({
        id: v.id,
        claveDeptoReporte: v.claveDeptoReporte,
        departamentoNombre:
          v.claveDeptoReporte === CLAVE_META_GENERAL_REPORTE
            ? "TOTAL GENERAL"
            : v.departamento?.nombre ||
              v.departamentoNombreExterno ||
              v.claveDeptoReporte,
        anioIsoVigencia: v.anioIsoVigencia,
        semanaIsoVigencia: v.semanaIsoVigencia,
        vigenteDesdeYearWeek: v.vigenteDesdeYearWeek,
        incluirEnReporte: v.incluirEnReporte,
        ordenReporte: v.ordenReporte,
        metaDefectoPct: v.metaDefectoPct !== null ? Number(v.metaDefectoPct) : null,
        motivo: v.motivo,
        autorNombre: v.actualizador?.nombre || v.creador.nombre,
        fechaActualizacion: v.fechaActualizacion.toISOString(),
      })),
    };
  }

  async guardarConfiguracionVigencia(
    body: GuardarConfiguracionVigenciaBody,
    usuarioId: number,
    contexto?: AuditContext
  ) {
    if (body.semanaIsoVigencia !== 1) {
      throw new BadRequestError(
        "Las metas de Datos G son obligatoriamente anuales y solo pueden guardarse con vigencia en la semana ISO 1."
      );
    }

    const semanaVig = validarYObtenerSemanaOperativa(
      body.anioIsoVigencia,
      body.semanaIsoVigencia
    );
    const { enCursoPlanta } = resolverSemanaObjetivoJunta();
    const esCorreccionHistorica = semanaVig.yearWeek < enCursoPlanta.yearWeek;

    if (esCorreccionHistorica && !body.permitirCorreccionHistorica) {
      throw new BadRequestError(
        `No se permite modificar metas de semanas históricas (Semana ${semanaVig.semanaIso} de ${semanaVig.anioIso}) sin confirmar la corrección histórica. La vigencia recomendada inicia en Semana ${enCursoPlanta.semanaIso} de ${enCursoPlanta.anioIso}.`
      );
    }

    const clavesSet = new Set<string>();
    for (const c of body.configuraciones) {
      if (clavesSet.has(c.claveDeptoReporte)) {
        throw new BadRequestError(
          `Clave duplicada en configuraciones: ${c.claveDeptoReporte}`
        );
      }
      clavesSet.add(c.claveDeptoReporte);
    }

    const { lineaActiva } = await resolverLineaActivaDatosG(body.lineaId);
    const lineaIdGuardar =
      lineaActiva?.id ?? (await resolverLineaActiva(body.lineaId)).id;

    const [estadoPrevioEfectivo, metaGeneralPrevia] = await Promise.all([
      resolverConfiguracionDepartamentosEnSemana(semanaVig.yearWeek, lineaIdGuardar),
      resolverMetaGeneralEnSemana(semanaVig.yearWeek, lineaIdGuardar),
    ]);
    const previoMap = new Map(estadoPrevioEfectivo.map((p) => [p.claveDeptoReporte, p]));

    return prisma.$transaction(async (tx) => {
      const idsCatalogo = body.configuraciones
        .filter((c) => c.claveDeptoReporte.startsWith("ID:"))
        .map((c) => Number(c.claveDeptoReporte.slice(3)));

      if (idsCatalogo.length > 0) {
        const deptosDb = await tx.departamento.findMany({
          where: { id: { in: idsCatalogo }, eliminadoEn: null },
          select: { id: true },
        });
        const validos = new Set(deptosDb.map((d) => d.id));
        for (const idReq of idsCatalogo) {
          if (!validos.has(idReq)) {
            throw new BadRequestError(
              `El departamento catalogado con ID ${idReq} no existe o está eliminado.`
            );
          }
        }
      }

      const motivoFinal = esCorreccionHistorica
        ? body.motivoCorreccionHistorica?.trim() || "Corrección histórica de metas"
        : "Actualización anual de metas, visibilidad y orden del reporte";

      const valoresAnteriores: Record<string, unknown> = {};
      const valoresPosteriores: Record<string, unknown> = {};

      for (const item of body.configuraciones) {
        const prev = previoMap.get(item.claveDeptoReporte);
        valoresAnteriores[item.claveDeptoReporte] = prev
          ? {
              incluirEnReporte: prev.incluirEnReporte,
              ordenReporte: prev.ordenReporte,
              metaDefectoPct: prev.metaDefectoPct,
              vigenteDesdeYearWeek: prev.vigenteDesdeYearWeek,
            }
          : null;

        const esCatalogo = item.claveDeptoReporte.startsWith("ID:");
        const deptoId = esCatalogo ? Number(item.claveDeptoReporte.slice(3)) : null;
        const codigoExt = !esCatalogo
          ? item.departamentoCodigoExterno || item.claveDeptoReporte.replace(/^EXT:/, "")
          : null;
        const nombreExt = !esCatalogo
          ? item.departamentoNombreExterno ||
            (codigoExt ? codigoExt.replace(/_/g, " ") : null)
          : null;

        // Upsert exclusivo en `semanaVig.yearWeek`: NUNCA altera filas con vigenteDesdeYearWeek menor
        const guardado = await tx.configuracionReporteDeptoVigencia.upsert({
          where: {
            unique_cfg_clave_vigencia: {
              lineaId: lineaIdGuardar,
              claveDeptoReporte: item.claveDeptoReporte,
              vigenteDesdeYearWeek: semanaVig.yearWeek,
            },
          },
          create: {
            lineaId: lineaIdGuardar,
            claveDeptoReporte: item.claveDeptoReporte,
            departamentoId: deptoId,
            departamentoCodigoExterno: codigoExt,
            departamentoNombreExterno: nombreExt,
            anioIsoVigencia: semanaVig.anioIso,
            semanaIsoVigencia: semanaVig.semanaIso,
            vigenteDesdeYearWeek: semanaVig.yearWeek,
            incluirEnReporte: item.incluirEnReporte,
            ordenReporte: item.ordenReporte,
            metaDefectoPct: item.metaDefectoPct,
            motivo: motivoFinal,
            creadoPor: usuarioId,
          },
          update: {
            incluirEnReporte: item.incluirEnReporte,
            ordenReporte: item.ordenReporte,
            metaDefectoPct: item.metaDefectoPct,
            motivo: motivoFinal,
            actualizadoPor: usuarioId,
          },
        });

        valoresPosteriores[item.claveDeptoReporte] = {
          incluirEnReporte: guardado.incluirEnReporte,
          ordenReporte: guardado.ordenReporte,
          metaDefectoPct:
            guardado.metaDefectoPct !== null ? Number(guardado.metaDefectoPct) : null,
          vigenteDesdeYearWeek: guardado.vigenteDesdeYearWeek,
        };
      }

      if (body.metaGeneralPct !== undefined) {
        valoresAnteriores[CLAVE_META_GENERAL_REPORTE] = { metaDefectoPct: metaGeneralPrevia };
        const guardadoGeneral = await tx.configuracionReporteDeptoVigencia.upsert({
          where: {
            unique_cfg_clave_vigencia: {
              lineaId: lineaIdGuardar,
              claveDeptoReporte: CLAVE_META_GENERAL_REPORTE,
              vigenteDesdeYearWeek: semanaVig.yearWeek,
            },
          },
          create: {
            lineaId: lineaIdGuardar,
            claveDeptoReporte: CLAVE_META_GENERAL_REPORTE,
            departamentoId: null,
            departamentoCodigoExterno: "GENERAL",
            departamentoNombreExterno: "TOTAL GENERAL",
            anioIsoVigencia: semanaVig.anioIso,
            semanaIsoVigencia: semanaVig.semanaIso,
            vigenteDesdeYearWeek: semanaVig.yearWeek,
            incluirEnReporte: false,
            ordenReporte: 9999,
            metaDefectoPct: body.metaGeneralPct,
            motivo: motivoFinal,
            creadoPor: usuarioId,
          },
          update: {
            metaDefectoPct: body.metaGeneralPct,
            motivo: motivoFinal,
            actualizadoPor: usuarioId,
          },
        });
        valoresPosteriores[CLAVE_META_GENERAL_REPORTE] = {
          metaDefectoPct:
            guardadoGeneral.metaDefectoPct !== null
              ? Number(guardadoGeneral.metaDefectoPct)
              : null,
          vigenteDesdeYearWeek: guardadoGeneral.vigenteDesdeYearWeek,
        };
      }

      await auditService.registrarEvento(
        {
          accion: esCorreccionHistorica
            ? "CONFIGURACION_METRICAS_CORRECCION_HISTORICA"
            : "CONFIGURACION_METRICAS_VIGENCIA_GUARDADA",
          modulo: "DATOS_G",
          entidad: "configuracion_reporte_depto_vigencia",
          entidadId: String(semanaVig.yearWeek),
          descripcion: esCorreccionHistorica
            ? `Corrección histórica autorizada de metas con vigencia desde ${semanaVig.codigo}`
            : `Configuración de metas, visibilidad y orden aplicada con vigencia desde ${semanaVig.codigo}`,
          motivo: motivoFinal,
          valoresAnteriores,
          valoresPosteriores,
          metadatos: {
            anioIsoVigencia: semanaVig.anioIso,
            semanaIsoVigencia: semanaVig.semanaIso,
            vigenteDesdeYearWeek: semanaVig.yearWeek,
            esCorreccionHistorica,
          },
          contexto,
        },
        tx
      );

      return {
        anioIsoVigencia: semanaVig.anioIso,
        semanaIsoVigencia: semanaVig.semanaIso,
        vigenteDesdeYearWeek: semanaVig.yearWeek,
        codigo: semanaVig.codigo,
        actualizadosCount: body.configuraciones.length,
      };
    });
  }
}

export const produccionSemanalService = new ProduccionSemanalService();
