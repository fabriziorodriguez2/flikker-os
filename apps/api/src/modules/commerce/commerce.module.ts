import { Module } from '@nestjs/common';
import { AuditService } from '../../common/services/audit.service';
import { PlansModule } from '../plans/plans.module';
import {
  BusinessModulesController,
  CommerceController,
} from './commerce.controller';
import { CommerceSetupController } from './commerce-setup.controller';
import { CommerceService } from './commerce.service';
import { CommerceSetupService } from './commerce-setup.service';
import { BusinessModulesService } from './business-modules.service';
import { createGeocoder, GEOCODER, GeocodingService } from './geo/geocoder';
import { OBJECT_STORAGE } from './storage/object-storage';
import { createObjectStorage } from './storage/storage.config';
import { LocalStorageController } from './storage/local-storage.controller';
import { CommerceMediaService } from './media/commerce-media.service';
import { CommerceMediaController } from './media/commerce-media.controller';
import { MEDIA_LIMITS, mediaLimitsFromEnv } from './media/media-limits';
import {
  DEFAULT_MEDIA_OWNER_RESOLVERS,
  MEDIA_OWNER_RESOLVERS,
} from './media/media-owners';
import { MediaCleanupScheduler } from './media/media-cleanup.scheduler';

/**
 * Flikker Commerce, C1: activación, presentación y configuración de la
 * tienda. Sin catálogo, carrito, pedidos ni pagos (fases siguientes).
 */
@Module({
  imports: [PlansModule],
  controllers: [
    CommerceController,
    CommerceSetupController,
    BusinessModulesController,
    CommerceMediaController,
    LocalStorageController,
  ],
  providers: [
    CommerceService,
    CommerceSetupService,
    BusinessModulesService,
    AuditService,
    GeocodingService,
    { provide: GEOCODER, useFactory: () => createGeocoder(process.env) },
    // Fotos: proveedor intercambiable (Supabase / local), nunca con respaldo automático.
    {
      provide: OBJECT_STORAGE,
      useFactory: () => createObjectStorage(process.env),
    },
    {
      provide: MEDIA_LIMITS,
      useFactory: () => mediaLimitsFromEnv(process.env),
    },
    { provide: MEDIA_OWNER_RESOLVERS, useValue: DEFAULT_MEDIA_OWNER_RESOLVERS },
    CommerceMediaService,
    MediaCleanupScheduler,
  ],
  exports: [CommerceService, CommerceMediaService],
})
export class CommerceModule {}
