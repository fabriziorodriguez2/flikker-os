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
  ],
  providers: [
    CommerceService,
    CommerceSetupService,
    BusinessModulesService,
    AuditService,
    GeocodingService,
    { provide: GEOCODER, useFactory: () => createGeocoder(process.env) },
  ],
  exports: [CommerceService],
})
export class CommerceModule {}
