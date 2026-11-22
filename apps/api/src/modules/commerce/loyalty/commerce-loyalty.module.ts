import { Module } from '@nestjs/common';
import { AuditService } from '../../../common/services/audit.service';
import { RewardGoalsModule } from '../../reward-goals/reward-goals.module';
import { CommerceLoyaltyController } from './commerce-loyalty.controller';
import { CommerceLoyaltyService } from './commerce-loyalty.service';

/**
 * C5.1 — Compras online como fuente de sellos de Flikker Pass. Reutiliza el
 * motor de tarjetas (`RewardGoalsModule`); no agrega uno nuevo.
 */
@Module({
  imports: [RewardGoalsModule],
  controllers: [CommerceLoyaltyController],
  providers: [CommerceLoyaltyService, AuditService],
  exports: [CommerceLoyaltyService],
})
export class CommerceLoyaltyModule {}
