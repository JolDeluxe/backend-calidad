import crypto from 'crypto';
import cron, { type ScheduledTask } from 'node-cron';
import { prisma } from '../../../config/database';
import { logger } from '../../../utils/logger';
import { adornoSyncService, ARCHIVO_ADORNO_TXT, type AdornoSyncOptions, type AdornoSyncResult } from './adorno-sync.service';
import { legacySyncLockService } from './legacy-sync-lock.service';
import { GLOBAL_WORKER_LOCK_KEY, legacySyncSchedulerService } from './legacy-sync-scheduler.service';

export const DEFAULT_ADORNO_CRON_EXPRESSION = '10 2 * * *';
export const DEFAULT_ADORNO_CRON_TIMEZONE = 'America/Mexico_City';
export const GLOBAL_ADORNO_LOCK_KEY = '__WORKER_ADORNO_SYNC__';

export type AdornoSyncTriggerSource =
  | 'CRON_SCHEDULED'
  | 'RECOVERY_MISSED_RUN'
  | 'WAIT_AFTER_LEGACY'
  | 'RETRY_AFTER_FAILURE'
  | 'MANUAL_SCRIPT';

export interface AdornoSchedulerSyncOptions extends AdornoSyncOptions {
  legacyPollIntervalMs?: number;
  maxLegacyWaitAttempts?: number;
}

export interface AdornoSyncCycleOutcome {
  cycleId: string;
  trigger: AdornoSyncTriggerSource;
  ownerUuid?: string;
  skipped: boolean;
  skipReason?:
    | 'ALREADY_RUNNING_IN_MEMORY'
    | 'GLOBAL_LOCK_HELD'
    | 'SHUTTING_DOWN'
    | 'LEGACY_SYNC_ACTIVE';
  startedAt: Date;
  finishedAt: Date;
  result?: AdornoSyncResult;
}

export interface AdornoRecoveryOutcome {
  cutoffUtc: Date;
  orphanedCleaned?: number;
  recoveryTriggered: boolean;
  cycleOutcome?: AdornoSyncCycleOutcome;
}

export class AdornoSyncSchedulerService {
  private task: ScheduledTask | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private waitLegacyTimer: NodeJS.Timeout | null = null;
  private isInitialized = false;
  private isRunningInMemory = false;
  private isShuttingDown = false;
  private currentCycleId: string | null = null;
  private currentTrigger: AdornoSyncTriggerSource | null = null;
  private currentOwnerUuid: string | null = null;
  private currentStartedAt: Date | null = null;
  private lastCycleOutcome: AdornoSyncCycleOutcome | null = null;
  private activeCyclePromise: Promise<AdornoSyncCycleOutcome> | null = null;
  private nextRetryAtUtc: Date | null = null;
  private nextLegacyPollAtUtc: Date | null = null;
  private retryAttemptCount = 0;
  private waitLegacyAttemptCount = 0;
  private readonly defaultLegacyPollIntervalMs = 60_000;
  private readonly defaultMaxLegacyWaitAttempts = 30;

  private cronExpression = process.env.ADORNO_SYNC_CRON || DEFAULT_ADORNO_CRON_EXPRESSION;
  private timeZone =
    process.env.ADORNO_SYNC_TZ || process.env.LEGACY_SYNC_TZ || DEFAULT_ADORNO_CRON_TIMEZONE;

  validateExpression(expr: string): boolean {
    return cron.validate(expr);
  }

  private getScheduledTimeFromCron(expr: string = this.cronExpression): {
    hour: number;
    minute: number;
  } {
    const parts = expr.trim().split(/\s+/);
    if (parts.length >= 2) {
      const minute = Number(parts[0]);
      const hour = Number(parts[1]);
      if (
        Number.isInteger(minute) &&
        minute >= 0 &&
        minute <= 59 &&
        Number.isInteger(hour) &&
        hour >= 0 &&
        hour <= 23
      ) {
        return { hour, minute };
      }
    }
    return { hour: 2, minute: 10 };
  }

  getLocalTimeParts(
    date: Date,
    timeZone: string = this.timeZone
  ): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) => {
      const val = parts.find(p => p.type === type)?.value ?? '0';
      return Number(val === '24' ? '0' : val);
    };
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: get('hour'),
      minute: get('minute'),
      second: get('second'),
    };
  }

  localPartsToUtcDate(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    second: number,
    timeZone: string = this.timeZone
  ): Date {
    const approxUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
    const approxDate = new Date(approxUtcMs);
    const observed = this.getLocalTimeParts(approxDate, timeZone);
    const observedAsUtcMs = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
      0
    );
    const offsetMs = observedAsUtcMs - approxUtcMs;
    return new Date(approxUtcMs - offsetMs);
  }

  /**
   * Calcula el instante UTC exacto del último corte diario programado para Df_Ado.txt (por defecto 02:10 AM).
   */
  getLastScheduledCutoffUtc(
    referenceUtc: Date = new Date(),
    targetHour?: number,
    targetMinute?: number,
    timeZone: string = this.timeZone
  ): Date {
    const cronTime = this.getScheduledTimeFromCron(this.cronExpression);
    const hour = targetHour ?? cronTime.hour;
    const minute = targetMinute ?? cronTime.minute;

    const local = this.getLocalTimeParts(referenceUtc, timeZone);
    const todayCutoffUtc = this.localPartsToUtcDate(
      local.year,
      local.month,
      local.day,
      hour,
      minute,
      0,
      timeZone
    );

    if (referenceUtc.getTime() >= todayCutoffUtc.getTime()) {
      return todayCutoffUtc;
    }

    const yesterdayRef = new Date(todayCutoffUtc.getTime() - 12 * 3600 * 1000);
    const yLocal = this.getLocalTimeParts(yesterdayRef, timeZone);
    return this.localPartsToUtcDate(
      yLocal.year,
      yLocal.month,
      yLocal.day,
      hour,
      minute,
      0,
      timeZone
    );
  }

  /**
   * Verifica si Legacy (02:00 AM) sigue ejecutándose en memoria o mantiene vigente su bloqueo global en MySQL.
   */
  async isLegacySyncActive(referenceNow: Date = new Date()): Promise<boolean> {
    if (legacySyncSchedulerService.getStatus().isRunningInMemory) {
      return true;
    }
    const legacyLock = await legacySyncLockService.getLockState(GLOBAL_WORKER_LOCK_KEY);
    return Boolean(
      legacyLock &&
        legacyLock.propietarioUuid !== null &&
        legacyLock.expiraEn !== null &&
        legacyLock.expiraEn.getTime() > referenceNow.getTime()
    );
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.nextRetryAtUtc = null;
  }

  cancelWaitForLegacy(): void {
    if (this.waitLegacyTimer) {
      clearTimeout(this.waitLegacyTimer);
      this.waitLegacyTimer = null;
    }
    this.nextLegacyPollAtUtc = null;
    this.waitLegacyAttemptCount = 0;
  }

  cancelRetry(): void {
    this.clearRetryTimer();
    this.retryAttemptCount = 0;
  }

  cancelAllTimers(): void {
    this.cancelWaitForLegacy();
    this.cancelRetry();
  }

  /**
   * Programa un único sondeo periódico mientras Legacy siga activo, sin acumular timers ni ejecuciones.
   */
  scheduleWaitForLegacy(
    trigger: AdornoSyncTriggerSource,
    options: AdornoSchedulerSyncOptions = {},
    pollIntervalMs: number = this.defaultLegacyPollIntervalMs,
    maxAttempts: number = this.defaultMaxLegacyWaitAttempts
  ): void {
    if (this.isShuttingDown) return;

    this.clearRetryTimer();
    if (this.waitLegacyTimer) {
      clearTimeout(this.waitLegacyTimer);
      this.waitLegacyTimer = null;
    }

    this.waitLegacyAttemptCount++;
    if (this.waitLegacyAttemptCount > maxAttempts) {
      this.waitLegacyAttemptCount = 0;
      this.nextLegacyPollAtUtc = null;
      logger.warn(
        { trigger, maxAttempts },
        'Sincronización ADORNO: Legacy excedió el tiempo de espera por sondeo; delegando a reintento de 30 minutos.'
      );
      this.scheduleRetry(30 * 60 * 1000, options);
      return;
    }

    this.nextLegacyPollAtUtc = new Date(Date.now() + pollIntervalMs);
    logger.info(
      {
        trigger,
        intentoEspera: this.waitLegacyAttemptCount,
        maxAttempts,
        proximoSondeoUtc: this.nextLegacyPollAtUtc.toISOString(),
      },
      'Sincronización ADORNO (Df_Ado.txt) en espera: Legacy sigue activo. Reintentando comprobación periódica.'
    );

    const nextTrigger: AdornoSyncTriggerSource =
      trigger === 'RECOVERY_MISSED_RUN' ? 'RECOVERY_MISSED_RUN' : 'WAIT_AFTER_LEGACY';

    this.waitLegacyTimer = setTimeout(() => {
      this.waitLegacyTimer = null;
      this.nextLegacyPollAtUtc = null;
      if (this.isShuttingDown || this.isRunningInMemory) return;

      this.runCycle(nextTrigger, options).catch(err => {
        logger.error({ err }, 'Error en sondeo de espera tras Legacy para ADORNO (Df_Ado.txt)');
      });
    }, pollIntervalMs);

    if (typeof this.waitLegacyTimer.unref === 'function') {
      this.waitLegacyTimer.unref();
    }
  }

  /**
   * Programa un reintento automático en `delayMs` (por defecto 30 min) si ocurrió un fallo en Df_Ado.txt.
   */
  scheduleRetry(delayMs = 30 * 60 * 1000, options: AdornoSchedulerSyncOptions = {}): void {
    if (this.isShuttingDown) return;
    this.cancelWaitForLegacy();
    this.clearRetryTimer();
    this.retryAttemptCount++;
    this.nextRetryAtUtc = new Date(Date.now() + delayMs);

    logger.warn(
      {
        intento: this.retryAttemptCount,
        proximoReintentoUtc: this.nextRetryAtUtc.toISOString(),
        delayMinutos: Math.round(delayMs / 60000),
      },
      'Sincronización ADORNO (Df_Ado.txt): programando reintento automático en 30 minutos por fallo o bloqueo previo.'
    );

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.nextRetryAtUtc = null;
      if (this.isShuttingDown || this.isRunningInMemory) return;

      this.runCycle('RETRY_AFTER_FAILURE', options).catch(err => {
        logger.error({ err }, 'Error en reintento automático de sincronización ADORNO (Df_Ado.txt)');
      });
    }, delayMs);

    if (typeof this.retryTimer.unref === 'function') {
      this.retryTimer.unref();
    }
  }

  private async executeLockedCycle(
    cycleId: string,
    trigger: AdornoSyncTriggerSource,
    ownerUuid: string,
    startedAt: Date,
    options: AdornoSyncOptions
  ): Promise<AdornoSyncCycleOutcome> {
    const lockTtlMs = 300_000;
    this.isRunningInMemory = true;
    this.currentCycleId = cycleId;
    this.currentTrigger = trigger;
    this.currentOwnerUuid = ownerUuid;
    this.currentStartedAt = startedAt;

    const heartbeatMs = 45_000;
    const heartbeatTimer = setInterval(() => {
      legacySyncLockService
        .renewLock(GLOBAL_ADORNO_LOCK_KEY, ownerUuid, lockTtlMs)
        .catch(err => {
          logger.warn({ err, cycleId }, 'Error transitorio al renovar heartbeat del bloqueo ADORNO');
        });
    }, heartbeatMs);

    try {
      logger.info(
        { cycleId, trigger, ownerUuid, archivo: ARCHIVO_ADORNO_TXT },
        'Iniciando ciclo de sincronización ADORNO (Df_Ado.txt)...'
      );

      const result = await adornoSyncService.sync({
        ...options,
        shouldAbort: async () => {
          if (this.isShuttingDown) {
            return 'SHUTDOWN_REQUESTED: Apagado ordenado en curso para ADORNO (Df_Ado.txt).';
          }
          if (options.shouldAbort) {
            return await options.shouldAbort();
          }
          return false;
        },
      });
      const finishedAt = new Date();
      const duracionMs = finishedAt.getTime() - startedAt.getTime();

      const outcome: AdornoSyncCycleOutcome = {
        cycleId,
        trigger,
        ownerUuid,
        skipped: false,
        startedAt,
        finishedAt,
        result,
      };
      this.lastCycleOutcome = outcome;

      if (result.estado === 'BLOQUEADO' || result.estado === 'FALLIDO') {
        this.scheduleRetry(30 * 60 * 1000, options);
        logger.warn(
          {
            cycleId,
            trigger,
            duracionMs,
            estado: result.estado,
            mensajeError: result.mensajeError,
          },
          'Sincronización ADORNO finalizó con incidencias.'
        );
      } else {
        this.cancelRetry();
        logger.info(
          {
            cycleId,
            trigger,
            duracionMs,
            estado: result.estado,
            nuevos: result.nuevosPorInsertar,
            actualizados: result.actualizadosPorCambio,
            omitidos: result.yaExistentesOmitidos,
            noIdentificados: result.noIdentificados,
            ambiguos: result.ambiguos,
          },
          'Sincronización ADORNO (Df_Ado.txt) finalizada.'
        );
      }

      return outcome;
    } catch (err) {
      this.scheduleRetry(30 * 60 * 1000, options);
      throw err;
    } finally {
      clearInterval(heartbeatTimer);
      this.isRunningInMemory = false;
      this.currentCycleId = null;
      this.currentTrigger = null;
      this.currentOwnerUuid = null;
      this.currentStartedAt = null;
      this.activeCyclePromise = null;
      await legacySyncLockService.releaseLock(GLOBAL_ADORNO_LOCK_KEY, ownerUuid);
    }
  }

  async runCycle(
    trigger: AdornoSyncTriggerSource,
    options: AdornoSchedulerSyncOptions = {}
  ): Promise<AdornoSyncCycleOutcome> {
    const startedAt = new Date();
    const cycleId = crypto.randomUUID();
    const pollIntervalMs = options.legacyPollIntervalMs ?? this.defaultLegacyPollIntervalMs;
    const maxAttempts = options.maxLegacyWaitAttempts ?? this.defaultMaxLegacyWaitAttempts;

    if (this.isShuttingDown) {
      return {
        cycleId,
        trigger,
        skipped: true,
        skipReason: 'SHUTTING_DOWN',
        startedAt,
        finishedAt: new Date(),
      };
    }

    if (this.isRunningInMemory) {
      logger.warn(
        { trigger, cycleId },
        'Sincronización ADORNO omitida: ya existe una ejecución activa en memoria.'
      );
      return {
        cycleId,
        trigger,
        skipped: true,
        skipReason: 'ALREADY_RUNNING_IN_MEMORY',
        startedAt,
        finishedAt: new Date(),
      };
    }

    if (await this.isLegacySyncActive(startedAt)) {
      this.scheduleWaitForLegacy(trigger, options, pollIntervalMs, maxAttempts);
      return {
        cycleId,
        trigger,
        skipped: true,
        skipReason: 'LEGACY_SYNC_ACTIVE',
        startedAt,
        finishedAt: new Date(),
      };
    }

    const lockTtlMs = 300_000;
    const ownerUuid = legacySyncLockService.generateOwnerUuid();
    const acquiredGlobal = await legacySyncLockService.acquireLock(
      GLOBAL_ADORNO_LOCK_KEY,
      ownerUuid,
      lockTtlMs
    );

    if (!acquiredGlobal) {
      logger.warn(
        { trigger, cycleId },
        'Sincronización ADORNO omitida: otra instancia mantiene el bloqueo global de ADORNO.'
      );
      return {
        cycleId,
        trigger,
        skipped: true,
        skipReason: 'GLOBAL_LOCK_HELD',
        startedAt,
        finishedAt: new Date(),
      };
    }

    // Doble verificación anti-carrera tras adquirir el bloqueo propio
    if (await this.isLegacySyncActive(new Date())) {
      await legacySyncLockService.releaseLock(GLOBAL_ADORNO_LOCK_KEY, ownerUuid);
      this.scheduleWaitForLegacy(trigger, options, pollIntervalMs, maxAttempts);
      return {
        cycleId,
        trigger,
        skipped: true,
        skipReason: 'LEGACY_SYNC_ACTIVE',
        startedAt,
        finishedAt: new Date(),
      };
    }

    this.cancelWaitForLegacy();
    this.clearRetryTimer();

    const promise = this.executeLockedCycle(cycleId, trigger, ownerUuid, startedAt, options);
    this.activeCyclePromise = promise;
    return await promise;
  }

  /**
   * Limpia ejecuciones EN_PROCESO huérfanas de Df_Ado.txt únicamente cuando ni el lock global
   * ni el lock de archivo están vigentes y la fila supera el umbral de antigüedad.
   */
  async cleanupOrphanedAdornoExecutions(
    referenceNow: Date = new Date(),
    orphanThresholdMs = 5 * 60 * 1000
  ): Promise<number> {
    const [globalLock, fileLock] = await Promise.all([
      legacySyncLockService.getLockState(GLOBAL_ADORNO_LOCK_KEY),
      legacySyncLockService.getLockState(ARCHIVO_ADORNO_TXT),
    ]);

    const hasActiveGlobalLock = Boolean(
      globalLock &&
        globalLock.propietarioUuid !== null &&
        globalLock.expiraEn !== null &&
        globalLock.expiraEn.getTime() > referenceNow.getTime()
    );
    const hasActiveFileLock = Boolean(
      fileLock &&
        fileLock.propietarioUuid !== null &&
        fileLock.expiraEn !== null &&
        fileLock.expiraEn.getTime() > referenceNow.getTime()
    );

    if (hasActiveGlobalLock || hasActiveFileLock || this.isRunningInMemory) {
      return 0;
    }

    const staleBefore = new Date(referenceNow.getTime() - orphanThresholdMs);
    const cleaned = await prisma.controlSincronizacionLegacy.updateMany({
      where: {
        archivo: ARCHIVO_ADORNO_TXT,
        estado: 'EN_PROCESO',
        iniciadoEn: { lt: staleBefore },
      },
      data: {
        estado: 'FALLIDO',
        finalizadoEn: referenceNow,
        erroresCount: 1,
        detalleErrores: {
          reason: 'ORPHANED_EN_PROCESO_CLEANUP',
          cleanedAt: referenceNow.toISOString(),
        } as any,
      },
    });

    if (cleaned.count > 0) {
      logger.warn(
        { count: cleaned.count, archivo: ARCHIVO_ADORNO_TXT },
        'Limpieza de arranque ADORNO: ejecuciones EN_PROCESO huérfanas marcadas como FALLIDO.'
      );
    }

    return cleaned.count;
  }

  /**
   * Recuperación al arranque: verifica si ya hubo una ejecución EXITOSA de Df_Ado.txt posterior
   * al último corte programado (02:10 AM America/Mexico_City). Si no hubo ninguna, la ejecuta
   * respetando la barrera de concurrencia frente a Legacy.
   */
  async checkAndRecoverMissedRun(
    options: AdornoSchedulerSyncOptions & {
      referenceNow?: Date;
      trigger?: AdornoSyncTriggerSource;
      orphanThresholdMs?: number;
    } = {}
  ): Promise<AdornoRecoveryOutcome> {
    const now = options.referenceNow ?? new Date();
    const cutoffUtc = this.getLastScheduledCutoffUtc(now, undefined, undefined, this.timeZone);

    if (this.isShuttingDown || this.isRunningInMemory) {
      return { cutoffUtc, recoveryTriggered: false };
    }

    const globalLock = await legacySyncLockService.getLockState(GLOBAL_ADORNO_LOCK_KEY);
    const isLocked =
      globalLock &&
      globalLock.propietarioUuid !== null &&
      globalLock.expiraEn !== null &&
      globalLock.expiraEn.getTime() > now.getTime();

    if (isLocked) {
      logger.info(
        { cutoffUtc: cutoffUtc.toISOString() },
        'Recuperación ADORNO en arranque omitida: bloqueo activo por otra instancia.'
      );
      return { cutoffUtc, recoveryTriggered: false };
    }

    const orphanedCleaned = await this.cleanupOrphanedAdornoExecutions(
      now,
      options.orphanThresholdMs
    );

    let yaEjecutadoExitoso = false;
    try {
      const lastSuccess = await prisma.controlSincronizacionLegacy.findFirst({
        where: {
          archivo: ARCHIVO_ADORNO_TXT,
          estado: 'EXITOSO',
          iniciadoEn: { gte: cutoffUtc },
        },
        orderBy: { iniciadoEn: 'desc' },
      });
      if (lastSuccess) {
        yaEjecutadoExitoso = true;
      }
    } catch {
      // Si la tabla no está accesible aún, procedemos con precaución
    }

    if (yaEjecutadoExitoso) {
      this.cancelAllTimers();
      logger.info(
        { cutoffUtc: cutoffUtc.toISOString(), archivo: ARCHIVO_ADORNO_TXT },
        'Verificación de arranque: Df_Ado.txt ya sincronizó exitosamente después del último corte programado.'
      );
      return { cutoffUtc, orphanedCleaned, recoveryTriggered: false };
    }

    logger.warn(
      { cutoffUtc: cutoffUtc.toISOString(), archivo: ARCHIVO_ADORNO_TXT },
      'Verificación de arranque: no se detectó ejecución exitosa de Df_Ado.txt desde el último corte. Ejecutando recuperación...'
    );

    const cycleOutcome = await this.runCycle(options.trigger ?? 'RECOVERY_MISSED_RUN', options);

    return {
      cutoffUtc,
      orphanedCleaned,
      recoveryTriggered: !cycleOutcome.skipped,
      cycleOutcome,
    };
  }

  async initializeBackendScheduler(
    options: {
      cronExpression?: string;
      timeZone?: string;
      syncOptions?: AdornoSyncOptions;
      runRecoveryOnStart?: boolean;
      awaitRecovery?: boolean;
    } = {}
  ): Promise<{ alreadyInitialized: boolean; recoveryPromise?: Promise<AdornoRecoveryOutcome> }> {
    if (this.isInitialized && this.task !== null) {
      logger.warn(
        'AdornoSyncSchedulerService.initializeBackendScheduler() invocado nuevamente: se ignora para garantizar inicialización única.'
      );
      return { alreadyInitialized: true };
    }

    this.isShuttingDown = false;
    this.startScheduler({
      cronExpression: options.cronExpression,
      timeZone: options.timeZone,
      syncOptions: options.syncOptions,
    });
    this.isInitialized = true;

    const shouldRecover = options.runRecoveryOnStart ?? true;
    if (!shouldRecover) {
      return { alreadyInitialized: false };
    }

    const recoveryPromise = this.checkAndRecoverMissedRun(options.syncOptions).catch(err => {
      logger.error({ err }, 'Error durante la recuperación automática de arranque ADORNO (Df_Ado.txt)');
      throw err;
    });

    if (options.awaitRecovery) {
      await recoveryPromise;
    }

    return { alreadyInitialized: false, recoveryPromise };
  }

  startScheduler(
    customOptions: {
      cronExpression?: string;
      timeZone?: string;
      syncOptions?: AdornoSyncOptions;
    } = {}
  ): ScheduledTask {
    if (this.task) {
      this.task.stop();
      this.task = null;
    }

    const expr = customOptions.cronExpression || this.cronExpression;
    const tz = customOptions.timeZone || this.timeZone;

    if (!this.validateExpression(expr)) {
      throw new Error(`Expresión cron inválida para ADORNO: "${expr}"`);
    }

    this.cronExpression = expr;
    this.timeZone = tz;
    this.isShuttingDown = false;

    this.task = cron.schedule(
      expr,
      () => {
        this.runCycle('CRON_SCHEDULED', customOptions.syncOptions).catch(err => {
          logger.error({ err }, 'Error no capturado en ciclo programado de sincronización ADORNO');
        });
      },
      { timezone: tz }
    );

    const nextRun = this.getNextScheduledRun();
    logger.info(
      {
        cronExpression: expr,
        timeZone: tz,
        nextScheduledRunUtc: nextRun?.toISOString() ?? null,
      },
      `Planificador integrado ADORNO (Df_Ado.txt) iniciado (${expr} @ ${tz}).`
    );

    return this.task;
  }

  stopScheduler(): void {
    this.cancelAllTimers();
    if (this.task) {
      this.task.stop();
      if (typeof (this.task as any).destroy === 'function') {
        (this.task as any).destroy();
      }
      this.task = null;
    }
    this.isInitialized = false;
  }

  async gracefulShutdown(maxWaitMs = 5000): Promise<{
    waitedForActiveCycle: boolean;
    completedBeforeTimeout: boolean;
    interruptedOwnerUuid: string | null;
  }> {
    this.isShuttingDown = true;
    this.stopScheduler();

    if (!this.activeCyclePromise && !this.isRunningInMemory) {
      return {
        waitedForActiveCycle: false,
        completedBeforeTimeout: true,
        interruptedOwnerUuid: null,
      };
    }

    const activeOwner = this.currentOwnerUuid;
    let completed = false;

    if (this.activeCyclePromise) {
      let timeoutHandle: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          this.activeCyclePromise.then(() => {
            completed = true;
          }),
          new Promise<void>(resolve => {
            timeoutHandle = setTimeout(() => resolve(), maxWaitMs);
          }),
        ]);
      } catch {
        completed = true;
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      }
    }

    if (!completed && activeOwner) {
      // No liberar el lock global ni marcar EN_PROCESO como FALLIDO mientras adornoSyncService.sync()
      // pudiera seguir terminando o haciendo rollback; el bloque finally de executeLockedCycle lo
      // liberará al concluir o su TTL expirará de forma segura tras el reinicio de PM2.
      logger.warn(
        { activeOwner, maxWaitMs },
        'gracefulShutdown ADORNO venció timeout con ciclo en curso: se conserva el lock global hasta que finalice el rollback/escritura o expire su TTL.'
      );
    }

    return {
      waitedForActiveCycle: true,
      completedBeforeTimeout: completed,
      interruptedOwnerUuid: completed ? null : activeOwner,
    };
  }

  getNextScheduledRun(fromDate: Date = new Date()): Date | null {
    if (this.task && typeof (this.task as any).getNextRun === 'function') {
      try {
        const next = (this.task as any).getNextRun();
        if (next instanceof Date) return next;
      } catch {
        // Fallback manual abajo
      }
    }

    const { hour, minute } = this.getScheduledTimeFromCron(this.cronExpression);
    const local = this.getLocalTimeParts(fromDate, this.timeZone);
    const candidate = this.localPartsToUtcDate(
      local.year,
      local.month,
      local.day,
      hour,
      minute,
      0,
      this.timeZone
    );
    if (candidate.getTime() > fromDate.getTime()) {
      return candidate;
    }
    const nextDayRef = new Date(candidate.getTime() + 25 * 3600 * 1000);
    const nextLocal = this.getLocalTimeParts(nextDayRef, this.timeZone);
    return this.localPartsToUtcDate(
      nextLocal.year,
      nextLocal.month,
      nextLocal.day,
      hour,
      minute,
      0,
      this.timeZone
    );
  }

  getStatus() {
    return {
      schedulerInitialized: this.isInitialized && this.task !== null,
      cronExpression: this.cronExpression,
      timeZone: this.timeZone,
      nextScheduledRunUtc: this.getNextScheduledRun()?.toISOString() ?? null,
      isRunningInMemory: this.isRunningInMemory,
      isShuttingDown: this.isShuttingDown,
      currentCycleId: this.currentCycleId,
      currentTrigger: this.currentTrigger,
      currentOwnerUuid: this.currentOwnerUuid,
      currentStartedAt: this.currentStartedAt,
      nextRetryAtUtc: this.nextRetryAtUtc?.toISOString() ?? null,
      retryAttemptCount: this.retryAttemptCount,
      nextLegacyPollAtUtc: this.nextLegacyPollAtUtc?.toISOString() ?? null,
      waitLegacyAttemptCount: this.waitLegacyAttemptCount,
      lastCycleOutcome: this.lastCycleOutcome,
    };
  }
}

export const adornoSyncSchedulerService = new AdornoSyncSchedulerService();
