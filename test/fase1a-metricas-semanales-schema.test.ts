import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { prisma } from "../src/config/database";

describe("Fase 1A — Esquema y Restricciones SQL de Métricas Semanales", () => {
  let rolId: number;
  let tempUser1Id: number;
  let tempUser2Id: number;
  let tempDeptoId: number;
  const TEST_ANIO = 2099;

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || "";
    if (!dbUrl.includes("localhost") && !dbUrl.includes("127.0.0.1")) {
      throw new Error("Seguridad: este test solo puede ejecutarse contra base de datos local.");
    }

    const rol = await prisma.rol.findFirst({ where: { estado: "ACTIVO" } });
    if (!rol) throw new Error("No existe ningún rol activo en la BD de desarrollo.");
    rolId = rol.id;

    const u1 = await prisma.usuario.create({
      data: {
        usuario: `test_f1a_u1_${Date.now()}`,
        nombre: "Usuario Prueba Fase 1A (Creador)",
        passwordHash: "hash_dummy_no_login",
        rolId,
      },
    });
    const u2 = await prisma.usuario.create({
      data: {
        usuario: `test_f1a_u2_${Date.now()}`,
        nombre: "Usuario Prueba Fase 1A (Cerrador)",
        passwordHash: "hash_dummy_no_login",
        rolId,
      },
    });
    tempUser1Id = u1.id;
    tempUser2Id = u2.id;

    const depto = await prisma.departamento.create({
      data: {
        codigo: `TMP_F1A_${Date.now()}`.slice(0, 28),
        nombre: "DEPTO PRUEBA FASE 1A",
      },
    });
    tempDeptoId = depto.id;
  });

  afterAll(async () => {
    await prisma.produccionSemanalDepartamento.deleteMany({
      where: { anioIso: TEST_ANIO },
    });
    await prisma.configuracionReporteDeptoVigencia.deleteMany({
      where: { anioIsoVigencia: TEST_ANIO },
    });
    await prisma.cierreSemanalCalidad.deleteMany({
      where: { anioIso: TEST_ANIO },
    });
    if (tempDeptoId) {
      await prisma.departamento.deleteMany({ where: { id: tempDeptoId } });
    }
    if (tempUser1Id || tempUser2Id) {
      await prisma.usuario.deleteMany({
        where: { id: { in: [tempUser1Id, tempUser2Id].filter(Boolean) } },
      });
    }
  });

  it("1. Verifica relaciones de creadoPor, actualizadoPor, cerradaPor y reabiertaPor en CierreSemanalCalidad", async () => {
    const cierre = await prisma.cierreSemanalCalidad.create({
      data: {
        anioIso: TEST_ANIO,
        semanaIso: 10,
        yearWeek: TEST_ANIO * 100 + 10,
        estado: "CERRADA",
        creadoPor: tempUser1Id,
        actualizadoPor: tempUser2Id,
        cerradaPor: tempUser2Id,
        cerradaEn: new Date(),
        reabiertaPor: tempUser1Id,
        reabiertaEn: new Date(),
        motivoUltimoCambio: "Prueba de cierre y reapertura trazable",
      },
      include: {
        creador: true,
        actualizador: true,
        usuarioCierre: true,
        usuarioReapertura: true,
      },
    });

    expect(cierre.creador.id).toBe(tempUser1Id);
    expect(cierre.actualizador?.id).toBe(tempUser2Id);
    expect(cierre.usuarioCierre?.id).toBe(tempUser2Id);
    expect(cierre.usuarioReapertura?.id).toBe(tempUser1Id);
  });

  it("2. Rechaza inconsistencias entre yearWeek y (anioIso, semanaIso) o semanas fuera de 1..53", async () => {
    await expect(
      (async () => {
        await prisma.cierreSemanalCalidad.create({
          data: {
            anioIso: TEST_ANIO,
            semanaIso: 11,
            yearWeek: TEST_ANIO * 100 + 12, // Inconsistente
            creadoPor: tempUser1Id,
          },
        });
      })()
    ).rejects.toThrow();

    await expect(
      (async () => {
        await prisma.cierreSemanalCalidad.create({
          data: {
            anioIso: TEST_ANIO,
            semanaIso: 54, // Fuera de rango 1..53
            yearWeek: TEST_ANIO * 100 + 54,
            creadoPor: tempUser1Id,
          },
        });
      })()
    ).rejects.toThrow();
  });

  it("3. Garantiza unicidad estricta en ProduccionSemanalDepartamento incluso cuando departamentoId es NULL (ej. EXT:KIT_DE_COMPLEMENTOS)", async () => {
    const reg = await prisma.produccionSemanalDepartamento.create({
      data: {
        anioIso: TEST_ANIO,
        semanaIso: 10,
        yearWeek: TEST_ANIO * 100 + 10,
        claveDeptoReporte: "EXT:KIT_DE_COMPLEMENTOS",
        departamentoId: null,
        departamentoCodigoExterno: "KIT_DE_COMPLEMENTOS",
        departamentoNombreExterno: "KIT DE COMPLEMENTOS",
        produccionPares: 4371,
        creadoPor: tempUser1Id,
      },
    });
    expect(reg.departamentoId).toBeNull();
    expect(reg.produccionPares).toBe(4371);

    // Duplicado en la misma semana con departamentoId = null DEBE fallar
    await expect(
      (async () => {
        await prisma.produccionSemanalDepartamento.create({
          data: {
            anioIso: TEST_ANIO,
            semanaIso: 10,
            yearWeek: TEST_ANIO * 100 + 10,
            claveDeptoReporte: "EXT:KIT_DE_COMPLEMENTOS",
            departamentoId: null,
            produccionPares: 5000,
            creadoPor: tempUser1Id,
          },
        });
      })()
    ).rejects.toThrow();
  });

  it("4. Permite producción en cero (0) y rechaza producción negativa", async () => {
    const cero = await prisma.produccionSemanalDepartamento.create({
      data: {
        anioIso: TEST_ANIO,
        semanaIso: 12,
        yearWeek: TEST_ANIO * 100 + 12,
        claveDeptoReporte: `ID:${tempDeptoId}`,
        departamentoId: tempDeptoId,
        produccionPares: 0,
        creadoPor: tempUser1Id,
      },
    });
    expect(cero.produccionPares).toBe(0);

    await expect(
      (async () => {
        await prisma.produccionSemanalDepartamento.create({
          data: {
            anioIso: TEST_ANIO,
            semanaIso: 13,
            yearWeek: TEST_ANIO * 100 + 13,
            claveDeptoReporte: `ID:${tempDeptoId}`,
            departamentoId: tempDeptoId,
            produccionPares: -5,
            creadoPor: tempUser1Id,
          },
        });
      })()
    ).rejects.toThrow();
  });

  it("5. Verifica ConfiguracionReporteDeptoVigencia (Decimal 5,2, unicidad con departamentoId NULL y rango 0..100)", async () => {
    const cfg = await prisma.configuracionReporteDeptoVigencia.create({
      data: {
        claveDeptoReporte: "EXT:KIT_DE_COMPLEMENTOS",
        departamentoId: null,
        departamentoNombreExterno: "KIT DE COMPLEMENTOS",
        anioIsoVigencia: TEST_ANIO,
        semanaIsoVigencia: 1,
        vigenteDesdeYearWeek: TEST_ANIO * 100 + 1,
        incluirEnReporte: false,
        ordenReporte: 3,
        metaDefectoPct: "0.50",
        motivo: "Referencia histórica pendiente de identificación",
        creadoPor: tempUser1Id,
      },
    });
    expect(Number(cfg.metaDefectoPct)).toBe(0.5);

    // Duplicado en misma vigencia con departamentoId = null DEBE fallar
    await expect(
      (async () => {
        await prisma.configuracionReporteDeptoVigencia.create({
          data: {
            claveDeptoReporte: "EXT:KIT_DE_COMPLEMENTOS",
            departamentoId: null,
            anioIsoVigencia: TEST_ANIO,
            semanaIsoVigencia: 1,
            vigenteDesdeYearWeek: TEST_ANIO * 100 + 1,
            incluirEnReporte: true,
            motivo: "Duplicado inválido",
            creadoPor: tempUser1Id,
          },
        });
      })()
    ).rejects.toThrow();

    // Meta fuera de 0..100 DEBE fallar
    await expect(
      (async () => {
        await prisma.configuracionReporteDeptoVigencia.create({
          data: {
            claveDeptoReporte: `ID:${tempDeptoId}`,
            departamentoId: tempDeptoId,
            anioIsoVigencia: TEST_ANIO,
            semanaIsoVigencia: 2,
            vigenteDesdeYearWeek: TEST_ANIO * 100 + 2,
            metaDefectoPct: "125.00",
            motivo: "Meta inválida > 100%",
            creadoPor: tempUser1Id,
          },
        });
      })()
    ).rejects.toThrow();
  });

  it("6. Preserva registros históricos (ON DELETE RESTRICT bloquea borrado físico de Usuario o Departamento referenciado)", async () => {
    await expect(
      (async () => {
        await prisma.departamento.delete({ where: { id: tempDeptoId } });
      })()
    ).rejects.toThrow();

    await expect(
      (async () => {
        await prisma.usuario.delete({ where: { id: tempUser2Id } });
      })()
    ).rejects.toThrow();
  });
});
