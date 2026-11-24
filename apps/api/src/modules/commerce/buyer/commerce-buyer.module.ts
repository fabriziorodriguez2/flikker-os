import { Module } from '@nestjs/common';
import { FlikkerAccountSessionsRepository } from '../../flikker-account/flikker-account-sessions.repository';
import { FlikkerAccountVerificationsRepository } from '../../flikker-account/flikker-account-verifications.repository';
import { StorefrontModule } from '../storefront/storefront.module';
import { BuyerAuthController } from './buyer-auth.controller';
import { BuyerAuthService } from './buyer-auth.service';
import {
  BuyerConnectExchangeController,
  MiFlikkerConnectController,
} from './buyer-connect.controller';
import { BuyerConnectService } from './buyer-connect.service';
import { MyPurchasesController } from '../purchases/my-purchases.controller';
import { MyPurchasesService } from '../purchases/my-purchases.service';
import { BUYER_OTP_SENDER, buyerOtpSenderFromEnv } from './buyer-otp.sender';

/**
 * C5.2 — Sesión de comprador por tienda (OTP). Sin envío real: el modo
 * simulado solo existe fuera de producción (ver `buyer-otp.sender.ts`).
 * C5.3 — "Continuar con Mi Flikker" (código de autorización + PKCE) y
 * "Tiendas conectadas".
 */
@Module({
  imports: [StorefrontModule],
  controllers: [
    BuyerAuthController,
    MiFlikkerConnectController,
    BuyerConnectExchangeController,
    // C5.5 — Mi Flikker → Mis compras.
    MyPurchasesController,
  ],
  providers: [
    BuyerAuthService,
    BuyerConnectService,
    MyPurchasesService,
    FlikkerAccountVerificationsRepository,
    FlikkerAccountSessionsRepository,
    {
      provide: BUYER_OTP_SENDER,
      useFactory: () => buyerOtpSenderFromEnv(process.env),
    },
  ],
  exports: [BuyerAuthService, BUYER_OTP_SENDER],
})
export class CommerceBuyerModule {}
