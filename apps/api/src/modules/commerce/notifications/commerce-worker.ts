import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { PaymentReconcilerService } from '../orders/payment-reconciler.service';
import { trackingAvailable } from '../orders/tracking-token';
import { CommerceIntegrityService } from './commerce-integrity.service';
import { OrderAlertsService } from './order-alerts.service';
import { OrderNotificationsSender } from './order-notifications.sender';
import { OrderOutboxProcessor, workerId } from './order-outbox.processor';
import { CommerceLoyaltyService } from '../loyalty/commerce-loyalty.service';

const TICK_MS = 5_000;
const SWEEP_EVERY_TICKS = 6; // vencimientos, alertas por tiempo y conciliación: cada 30 s
const PRUNE_EVERY_TICKS = 720; // poda: cada hora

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
    private readonly reconciler: PaymentReconcilerService,
    private readonly integrity: CommerceIntegrityService,
    // C5.1 — Completa desbloqueos de Flikker Pass que quedaron sin evaluar.
    @Optional() private readonly loyalty?: CommerceLoyaltyService,
  ) {}

  onModuleInit() {
    const off =
      process.env.COMMERCE_WORKER === 'off' ||
      (process.env.NODE_ENV === 'test' && process.env.COMMERCE_WORKER !== 'on');
    if (!trackingAvailable()) {
      // C3.5 — Falla segura: el resto de Flikker sigue; el seguimiento queda apagado.
      this.logger.warn(
        'Seguimiento de pedidos deshabilitado: falta COMMERCE_TRACKING_SECRET (32+ caracteres).',
      );
    }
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
      const tick = this.ticks++;
      if (tick % SWEEP_EVERY_TICKS === 0) {
        await this.lifecycle.sweep({ now });
        timers = await this.alerts.scanTimers(now);
        await this.reconciler.reconcile(now);
        await this.loyalty?.recoverPendingUnlocks({ now });
      }
      if (tick % PRUNE_EVERY_TICKS === 0) await this.integrity.prune(now);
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
