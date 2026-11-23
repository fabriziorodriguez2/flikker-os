import { Module } from '@nestjs/common';
import { FlikkerAccountVerificationsRepository } from '../../flikker-account/flikker-account-verifications.repository';
import { StorefrontModule } from '../storefront/storefront.module';
import { BuyerAuthController } from './buyer-auth.controller';
import { BuyerAuthService } from './buyer-auth.service';
import { BUYER_OTP_SENDER, buyerOtpSenderFromEnv } from './buyer-otp.sender';

/**
 * C5.2 — Sesión de comprador por tienda (OTP). Sin envío real: el modo
 * simulado solo existe fuera de producción (ver `buyer-otp.sender.ts`).
 */
@Module({
  imports: [StorefrontModule],
  controllers: [BuyerAuthController],
  providers: [
    BuyerAuthService,
    FlikkerAccountVerificationsRepository,
    {
      provide: BUYER_OTP_SENDER,
      useFactory: () => buyerOtpSenderFromEnv(process.env),
    },
  ],
  exports: [BuyerAuthService, BUYER_OTP_SENDER],
})
export class CommerceBuyerModule {}
