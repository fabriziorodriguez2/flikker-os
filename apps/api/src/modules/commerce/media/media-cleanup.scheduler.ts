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
import { CommerceMediaService } from './commerce-media.service';

export const COMMERCE_MEDIA_CLEANUP_QUEUE = 'commerce-media-cleanup';
const JOB = 'commerce-media-cleanup-hourly';

/**
 * Limpieza periódica de fotos (subidas vencidas, procesos colgados, fotos
 * sin asociar y purga de borradas) y sincronización del bucket público con
 * lo que la base dice que es público. Cada hora, con la misma infraestructura
 * BullMQ que el resto de los jobs. Sin Redis (desarrollo) no se programa:
 * `CommerceMediaService.cleanup()` se puede invocar a mano y es idempotente.
 */
@Injectable()
export class MediaCleanupScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaCleanupScheduler.name);
  private connection?: IORedis;
  private queue?: Queue;
  private worker?: Worker;

  constructor(private readonly media: CommerceMediaService) {}

  async onModuleInit() {
    if (!REDIS_CONFIGURED) return;
    this.connection = createRedisConnection();
    this.queue = new Queue(COMMERCE_MEDIA_CLEANUP_QUEUE, {
      connection: this.connection,
    });
    await this.queue.add(
      JOB,
      {},
      {
        jobId: JOB,
        repeat: {
          pattern: process.env.COMMERCE_MEDIA_CLEANUP_CRON ?? '17 * * * *',
        },
        removeOnComplete: 24,
        removeOnFail: 50,
      },
    );
    this.worker = new Worker(
      COMMERCE_MEDIA_CLEANUP_QUEUE,
      async () => {
        const result = await this.media.cleanup();
        const sync = await this.media.syncPublicBucket();
        this.logger.log(
          `Limpieza de fotos: ${JSON.stringify(result)} · público: ${JSON.stringify(sync)}`,
        );
        return { ...result, publicBucket: sync };
      },
      { connection: createRedisConnection(), concurrency: 1 },
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
    await this.connection?.quit().catch(() => undefined);
  }
}
