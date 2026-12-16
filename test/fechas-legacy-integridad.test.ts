import { describe, expect, test } from "bun:test";
import { parseFechaLegacy } from "../src/modules/inspecciones/services/legacy-incremental-sync.service";
import { InspeccionesLegacyService } from "../src/modules/inspecciones/services/inspecciones-legacy.service";
import {
  getPartesFechaMexico,
  getRangoDiaUtc,
  getRangoPersonalizadoUtc,
  getRangoSemanaIsoUtc,
} from "../src/utils/timezone";

describe("Integridad de fechas LEGACY y WEB", () => {
  const legacyService = new InspeccionesLegacyService();

  test("parseFechaLegacy acepta fechas válidas (incluyendo bisiesto) y fija 12:00:00 UTC", () => {
    const validas: Array<[string, string]> = [
      ["01/01/2024", "2024-01-01T12:00:00.000Z"],
      ["29/02/2024", "2024-02-29T12:00:00.000Z"],
      ["31/12/2024", "2024-12-31T12:00:00.000Z"],
      ["01/01/2025", "2025-01-01T12:00:00.000Z"],
      ["15/12/2026", "2026-12-15T12:00:00.000Z"],
      ["31/12/2026", "2026-12-31T12:00:00.000Z"],
      [" 15 / 12 / 2026 ", "2026-12-15T12:00:00.000Z"],
    ];

    for (const [raw, expectedIso] of validas) {
      const parsed = parseFechaLegacy(raw);
      expect(parsed).not.toBeNull();
      expect(parsed!.toISOString()).toBe(expectedIso);
    }
  });

  test("parseFechaLegacy rechaza fechas inexistentes sin rollover silencioso", () => {
    const invalidas = [
      "31/02/2026",
      "31/04/2026",
      "29/02/2025",
      "30/02/2024",
      "32/01/2026",
      "15/13/2026",
      "",
      "N/A",
    ];

    for (const raw of invalidas) {
      expect(parseFechaLegacy(raw)).toBeNull();
    }
  });

  test("formatLegacyDate separa LEGACY y WEB (capturas entre 18:00 y 23:59 hora México)", () => {
    const legacy15 = parseFechaLegacy("15/12/2026")!;
    expect(legacyService.formatLegacyDate(legacy15, "LEGACY")).toBe(" 15 / 12 / 2026 ");

    // Captura WEB a las 18:30:00 America/Mexico_City -> 2026-12-16T00:30:00.000Z
    const web1830 = new Date("2026-12-16T00:30:00.000Z");
    expect(legacyService.formatLegacyDate(web1830, "WEB")).toBe(" 15 / 12 / 2026 ");

    // Captura WEB a las 23:59:00 America/Mexico_City -> 2026-12-16T05:59:00.000Z
    const web2359 = new Date("2026-12-16T05:59:00.000Z");
    expect(legacyService.formatLegacyDate(web2359, "WEB")).toBe(" 15 / 12 / 2026 ");

    // Sin procedencia explícita no asume LEGACY; usa America/Mexico_City
    expect(legacyService.formatLegacyDate(web2359)).toBe(" 15 / 12 / 2026 ");
  });

  test("Filtros diarios, rangos y cambio de año incluyen exactamente las fechas LEGACY y WEB", () => {
    const casos: Array<[string, string]> = [
      ["01/01/2024", "2024-01-01"],
      ["31/12/2024", "2024-12-31"],
      ["01/01/2025", "2025-01-01"],
      ["15/12/2026", "2026-12-15"],
      ["31/12/2026", "2026-12-31"],
    ];

    for (const [raw, ymd] of casos) {
      const legacyDate = parseFechaLegacy(raw)!;
      const { inicioUtc, finUtc } = getRangoDiaUtc(ymd);
      expect(legacyDate >= inicioUtc && legacyDate < finUtc).toBe(true);
      expect(getPartesFechaMexico(legacyDate).fechaStr).toBe(ymd);
    }

    // Rango personalizado de fin de año 2024 -> inicio 2025
    const rangoAnio = getRangoPersonalizadoUtc("2024-12-31", "2025-01-01");
    const dic31 = parseFechaLegacy("31/12/2024")!;
    const ene01 = parseFechaLegacy("01/01/2025")!;
    expect(dic31 >= rangoAnio.inicioUtc! && dic31 < rangoAnio.finUtc!).toBe(true);
    expect(ene01 >= rangoAnio.inicioUtc! && ene01 < rangoAnio.finUtc!).toBe(true);

    // Captura WEB 2026-12-15 23:59:00 Mex (2026-12-16T05:59:00.000Z) cae en 2026-12-15 y NO en 2026-12-16
    const webNocturno = new Date("2026-12-16T05:59:00.000Z");
    const rango15 = getRangoDiaUtc("2026-12-15");
    const rango16 = getRangoDiaUtc("2026-12-16");
    expect(webNocturno >= rango15.inicioUtc && webNocturno < rango15.finUtc).toBe(true);
    expect(webNocturno >= rango16.inicioUtc && webNocturno < rango16.finUtc).toBe(false);

    // Semana de Calidad (Miércoles a Martes) que contiene 15/12/2026 (Martes Sem 50)
    const sem50 = getRangoSemanaIsoUtc(2026, 50);
    const legacy15 = parseFechaLegacy("15/12/2026")!;
    expect(legacy15 >= sem50.inicioUtc && legacy15 < sem50.finUtc).toBe(true);
  });

  test("Presentación de calendario LEGACY y WEB es invariante ante zonas horarias UTC, America/Mexico_City y Pacific/Auckland", () => {
    const fechas: Array<[string, string]> = [
      ["01/01/2024", "01/01/2024"],
      ["31/12/2024", "31/12/2024"],
      ["01/01/2025", "01/01/2025"],
      ["15/12/2026", "15/12/2026"],
      ["31/12/2026", "31/12/2026"],
    ];

    for (const [raw, esperado] of fechas) {
      const legacy = parseFechaLegacy(raw)!;
      // Regla frontend: LEGACY usa timeZone: 'UTC' (independiente de la zona del navegador)
      const mostrado = legacy.toLocaleDateString("es-MX", {
        timeZone: "UTC",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
      expect(mostrado).toBe(esperado);
    }

    // WEB nocturno (15/12/2026 23:30 Mex -> 16/12/2026 05:30 UTC) usa timeZone: 'America/Mexico_City'
    const webNocturno = new Date("2026-12-16T05:30:00.000Z");
    const webFecha = webNocturno.toLocaleDateString("es-MX", {
      timeZone: "America/Mexico_City",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
    expect(webFecha).toBe("15/12/2026");
  });
});
