import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { OrderAlertsService } from './order-alerts.service';
import { OrderNotificationsSender } from './order-notifications.sender';
import { OrderOutboxProcessor, workerId } from './order-outbox.processor';

const TICK_MS = 5_000;
const SWEEP_EVERY_TICKS = 6; // vencimientos y alertas por tiempo: cada 30 s

/**
 * C3.4 — Bucle de fondo de Commerce: outbox → alertas y avisos, envío de
 * avisos, alertas por tiempo y vencimientos (motor C3.3).
 *
 * No depende de Redis ni de que haya un panel abierto. Varias instancias
 * pueden correrlo a la vez: la coordinación es en la base (SKIP LOCKED +
 * arrendamientos + escrituras condicionales), nunca en memoria.
 *
 * Apagado en tests (se llaman los pasos a mano) y con COMMERCE_WORKER=off.
 */
@Injectable()
export class CommerceWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CommerceWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private ticks = 0;
  readonly id = workerId();

  constructor(
    private readonly outbox: OrderOutboxProcessor,
    private readonly sender: OrderNotificationsSender,
    private readonly alerts: OrderAlertsService,
    private readonly lifecycle: OrderLifecycleService,
  ) {}

  onModuleInit() {
    const off =
      process.env.COMMERCE_WORKER === 'off' ||
      (process.env.NODE_ENV === 'test' && process.env.COMMERCE_WORKER !== 'on');
    if (off) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Una vuelta completa (también la usan los tests). */
  async tick(now = new Date()) {
    // Evita solaparse consigo mismo; entre instancias manda la base.
    if (this.running) return null;
    this.running = true;
    try {
      const events = await this.outbox.processOnce(this.id, 50, now);
      const mails = await this.sender.sendOnce(this.id, 20, now);
      let timers = { attention: 0, expiring: 0 };
      if (this.ticks++ % SWEEP_EVERY_TICKS === 0) {
        await this.lifecycle.sweep({ now });
        timers = await this.alerts.scanTimers(now);
      }
      return { events, mails, timers };
    } catch (error) {
      this.logger.error(
        `Vuelta del worker de Commerce falló: ${(error as Error).message}`,
      );
      return null;
    } finally {
      this.running = false;
    }
  }
}
