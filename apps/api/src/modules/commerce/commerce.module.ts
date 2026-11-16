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
  categoryMediaResolver,
  DEFAULT_MEDIA_OWNER_RESOLVERS,
  MEDIA_OWNER_RESOLVERS,
  productMediaResolver,
} from './media/media-owners';
import { MediaCleanupScheduler } from './media/media-cleanup.scheduler';
import { CommerceCatalogController } from './catalog/commerce-catalog.controller';
import { CommerceCatalogService } from './catalog/commerce-catalog.service';
import { CommerceCatalogOptionsController } from './catalog/commerce-catalog-options.controller';
import { CommerceVariantsService } from './catalog/commerce-variants.service';
import { CommerceModifiersService } from './catalog/commerce-modifiers.service';
import {
  CommerceDesignController,
  PlatformThemesController,
} from './design/commerce-design.controller';
import { CommerceDesignService } from './design/commerce-design.service';
import {
  ONLINE_PAYMENT_PROVIDER,
  onlinePaymentProviderFromEnv,
} from './orders/payment-provider';
import {
  CATALOG_LIMITS,
  type CatalogLimits,
  catalogLimitsFromEnv,
} from './catalog/catalog-rules';

/**
 * Flikker Commerce: activación y configuración de la tienda (C1), fotos
 * (C2.1) y catálogo (C2.2). Sin carrito, pedidos ni pagos todavía.
 */
@Module({
  imports: [PlansModule],
  controllers: [
    CommerceController,
    CommerceSetupController,
    BusinessModulesController,
    CommerceMediaController,
    CommerceCatalogController,
    CommerceCatalogOptionsController,
    CommerceDesignController,
    PlatformThemesController,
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
    {
      provide: CATALOG_LIMITS,
      useFactory: () => catalogLimitsFromEnv(process.env),
    },
    {
      provide: MEDIA_OWNER_RESOLVERS,
      useFactory: (limits: CatalogLimits) => [
        ...DEFAULT_MEDIA_OWNER_RESOLVERS,
        productMediaResolver(limits.maxPhotosPerProduct),
        categoryMediaResolver,
      ],
      inject: [CATALOG_LIMITS],
    },
    CommerceMediaService,
    MediaCleanupScheduler,
    CommerceCatalogService,
    CommerceVariantsService,
    CommerceModifiersService,
    CommerceDesignService,
    // C3.3 — pago online: solo el simulado, fuera de producción. Null = ninguno.
    {
      provide: ONLINE_PAYMENT_PROVIDER,
      useFactory: () => onlinePaymentProviderFromEnv(process.env),
    },
  ],
  exports: [
    ONLINE_PAYMENT_PROVIDER,
    AuditService,
    CommerceService,
    CommerceSetupService,
    GeocodingService,
    CommerceMediaService,
    CommerceCatalogService,
    CommerceDesignService,
  ],
})
export class CommerceModule {}
