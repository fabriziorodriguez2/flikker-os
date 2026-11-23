import { Module } from '@nestjs/common';
import { EmailService } from '../../../jobs/email.service';
import { CommerceModule } from '../commerce.module';
import { StorefrontModule } from '../storefront/storefront.module';
import {
  COMMERCE_MAILER,
  commerceMailerFromEnv,
} from '../notifications/commerce-mailer';
import { CommerceOpsService } from '../notifications/commerce-ops.service';
import { CommerceWorker } from '../notifications/commerce-worker';
import { OrderAlertsService } from '../notifications/order-alerts.service';
import { OrderNotificationsSender } from '../notifications/order-notifications.sender';
import { OrderOutboxProcessor } from '../notifications/order-outbox.processor';
import { OrderLifecycleScheduler } from './order-lifecycle.scheduler';
import { OrderLifecycleService } from './order-lifecycle.service';
import { OrderPaymentsService } from './order-payments.service';
import { OrderPlacementService } from './order-placement.service';
import { OrderTrackingService } from './order-tracking.service';
import { PaymentReconcilerService } from './payment-reconciler.service';
import { CommerceIntegrityService } from '../notifications/commerce-integrity.service';
import {
  OrdersController,
  PreviewOrdersController,
  PublicOrdersController,
} from './orders.controllers';
import { OrdersService } from './orders.service';
import {
  OrderAlertsController,
  PlatformCommerceOpsController,
  PreviewTrackingController,
  PublicTrackingController,
} from './tracking.controllers';
import { CommerceLoyaltyModule } from '../loyalty/commerce-loyalty.module';
import { CommerceBuyerModule } from '../buyer/commerce-buyer.module';
import { FlikkerAccountVerificationsRepository } from '../../flikker-account/flikker-account-verifications.repository';
import { OrderClaimService } from './order-claim.service';

/**
 * Flikker Commerce — motor de pedidos (C3.3) y avisos/seguimiento (C3.4).
 *
 * C3.4: el procesador del outbox convierte cada evento del pedido en alertas
 * del panel y avisos por email al comprador (simulados: nada sale en C3.4).
 * Seguimiento por enlace privado, solicitudes del comprador con comprobante,
 * tiempo real del panel por SSE y métricas de operación.
 */
@Module({
  imports: [
    CommerceModule,
    StorefrontModule,
    CommerceLoyaltyModule,
    // C5.4 — Envío (simulado) del código del reclamo y el mismo interruptor del login.
    CommerceBuyerModule,
  ],
  controllers: [
    // Antes que OrdersController: "/commerce/orders/alerts" no es un ":id".
    OrderAlertsController,
    OrdersController,
    PreviewOrdersController,
    PublicOrdersController,
    PublicTrackingController,
    PreviewTrackingController,
    PlatformCommerceOpsController,
  ],
  providers: [
    OrderPlacementService,
    OrderLifecycleService,
    OrderLifecycleScheduler,
    OrderPaymentsService,
    OrdersService,
    OrderTrackingService,
    OrderClaimService,
    FlikkerAccountVerificationsRepository,
    OrderAlertsService,
    OrderOutboxProcessor,
    OrderNotificationsSender,
    CommerceOpsService,
    CommerceWorker,
    PaymentReconcilerService,
    CommerceIntegrityService,
    EmailService,
    {
      provide: COMMERCE_MAILER,
      useFactory: (email: EmailService) =>
        commerceMailerFromEnv(process.env, email),
      inject: [EmailService],
    },
  ],
  exports: [
    OrderPlacementService,
    OrderLifecycleService,
    OrderPaymentsService,
    OrdersService,
    OrderTrackingService,
    OrderOutboxProcessor,
    OrderNotificationsSender,
    OrderAlertsService,
    PaymentReconcilerService,
    CommerceIntegrityService,
  ],
})
export class OrdersModule {}
