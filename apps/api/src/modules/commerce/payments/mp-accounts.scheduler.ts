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
import { MercadoPagoAccountsService } from './mp-accounts.service';

export const COMMERCE_MP_CREDENTIALS_QUEUE = 'commerce-mp-credentials';
const JOB = 'commerce-mp-credentials-hourly';

/**
 * C4.1 — Renovación de credenciales de Mercado Pago cada hora (BullMQ, como el
 * barrido de pedidos). Seguro con varias instancias: cada renovación toma un
 * lease en la fila. Sin Redis no se programa; `credentialsFor` renueva igual
 * a demanda antes de usar un token.
 */
@Injectable()
export class MercadoPagoCredentialsScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(MercadoPagoCredentialsScheduler.name);
  private connection?: IORedis;
  private queue?: Queue;
  private worker?: Worker;

  constructor(private readonly accounts: MercadoPagoAccountsService) {}

  async onModuleInit() {
    if (
      !REDIS_CONFIGURED ||
      process.env.COMMERCE_MP_MODE === undefined ||
      process.env.COMMERCE_MP_MODE === 'off'
    )
      return;
    this.connection = createRedisConnection();
    this.queue = new Queue(COMMERCE_MP_CREDENTIALS_QUEUE, {
      connection: this.connection,
    });
    await this.queue.add(
      JOB,
      {},
      {
        jobId: JOB,
        repeat: { pattern: '17 * * * *' },
        removeOnComplete: 24,
        removeOnFail: 50,
      },
    );
    this.worker = new Worker(
      COMMERCE_MP_CREDENTIALS_QUEUE,
      async () => {
        const r = await this.accounts.refreshDue();
        await this.accounts.pruneStates();
        return r;
      },
      { connection: createRedisConnection(), concurrency: 1 },
    );
    this.worker.on('failed', (_job, error) => {
      this.logger.error(
        `Renovación de credenciales de Mercado Pago falló: ${error.name}`,
      );
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
    await this.connection?.quit().catch(() => undefined);
  }
}
