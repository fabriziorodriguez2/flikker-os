import { Module } from '@nestjs/common';
import { CommerceModule } from '../commerce.module';
import { StorefrontModule } from '../storefront/storefront.module';
import { OrderLifecycleScheduler } from './order-lifecycle.scheduler';
import { OrderLifecycleService } from './order-lifecycle.service';
import { OrderPaymentsService } from './order-payments.service';
import { OrderPlacementService } from './order-placement.service';
import {
  OrdersController,
  PreviewOrdersController,
  PublicOrdersController,
} from './orders.controllers';
import { OrdersService } from './orders.service';

/**
 * Flikker Commerce C3.3 — motor de pedidos: confirmación transaccional e
 * idempotente, reservas de stock, máquinas de estado, vencimientos, pagos
 * (efectivo confirmado por el comercio; online solo simulado y fuera de
 * producción) y la bandeja Commerce → Pedidos. Sin enviar mensajes: los
 * eventos quedan en el outbox para C3.4.
 */
@Module({
  imports: [CommerceModule, StorefrontModule],
  controllers: [
    OrdersController,
    PreviewOrdersController,
    PublicOrdersController,
  ],
  providers: [
    OrderPlacementService,
    OrderLifecycleService,
    OrderLifecycleScheduler,
    OrderPaymentsService,
    OrdersService,
  ],
  exports: [
    OrderPlacementService,
    OrderLifecycleService,
    OrderPaymentsService,
    OrdersService,
  ],
})
export class OrdersModule {}
