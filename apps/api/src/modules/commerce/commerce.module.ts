import { Module } from '@nestjs/common';
import { AuditService } from '../../common/services/audit.service';
import { PlansModule } from '../plans/plans.module';
import {
  BusinessModulesController,
  CommerceController,
} from './commerce.controller';
import { CommerceService } from './commerce.service';
import { BusinessModulesService } from './business-modules.service';

/**
 * Flikker Commerce, C1: activación, presentación y configuración de la
 * tienda. Sin catálogo, carrito, pedidos ni pagos (fases siguientes).
 */
@Module({
  imports: [PlansModule],
  controllers: [CommerceController, BusinessModulesController],
  providers: [CommerceService, BusinessModulesService, AuditService],
  exports: [CommerceService],
})
export class CommerceModule {}
