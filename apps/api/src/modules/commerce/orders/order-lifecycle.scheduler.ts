import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import {
  createRedisConnection,
  REDIS_CONFIGURED,
} from '../../../jobs/redis-connection';
import { OrderLifecycleService } from './order-lifecycle.service';

export const COMMERCE_ORDER_LIFECYCLE_QUEUE = 'commerce-order-lifecycle';
const JOB = 'commerce-order-lifecycle-minutely';

/**
 * Barrido de pedidos cada minuto (vencimientos D3, cobrados sin respuesta y
 * reservas huérfanas), con la misma infraestructura BullMQ que el resto de
 * los jobs. Sin Redis no se programa: el mismo barrido corre antes de cada
 * pedido y en cada lectura de la bandeja (OrderLifecycleService es
 * idempotente y seguro ante ejecuciones simultáneas).
 */
@Injectable()
export class OrderLifecycleScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderLifecycleScheduler.name);
  private connection?: IORedis;
  private queue?: Queue;
  private worker?: Worker;

  constructor(private readonly lifecycle: OrderLifecycleService) {}

  async onModuleInit() {
    if (!REDIS_CONFIGURED) return;
    this.connection = createRedisConnection();
    this.queue = new Queue(COMMERCE_ORDER_LIFECYCLE_QUEUE, {
      connection: this.connection,
    });
    await this.queue.add(
      JOB,
      {},
      {
        jobId: JOB,
        repeat: {
          pattern: process.env.COMMERCE_ORDER_SWEEP_CRON ?? '* * * * *',
        },
        removeOnComplete: 50,
        removeOnFail: 100,
      },
    );
    this.worker = new Worker(
      COMMERCE_ORDER_LIFECYCLE_QUEUE,
      async () => this.lifecycle.sweep(),
      { connection: createRedisConnection(), concurrency: 1 },
    );
    this.worker.on('failed', (_job, error) => {
      this.logger.error(`Barrido de pedidos falló: ${error.message}`);
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
    await this.connection?.quit().catch(() => undefined);
  }
}
