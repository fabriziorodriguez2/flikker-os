import { Module } from '@nestjs/common';
import { AuditService } from '../../../common/services/audit.service';
import {
  MercadoPagoAccountsController,
  PlatformMercadoPagoController,
} from './mp-accounts.controller';
import { MercadoPagoCredentialsScheduler } from './mp-accounts.scheduler';
import { MercadoPagoAccountsService } from './mp-accounts.service';
import { MP_CONFIG, mpConfigFromEnv, type MpConfig } from './mp-config';
import {
  LiveMercadoPagoOAuthClient,
  MP_OAUTH_CLIENT,
  SimulatedMercadoPagoOAuthClient,
} from './mp-oauth.client';

/**
 * Flikker Commerce — C4.1: vinculación de la cuenta de Mercado Pago de cada
 * comercio. No crea cobros, órdenes, preferencias ni devoluciones (C4.2+).
 */
@Module({
  controllers: [MercadoPagoAccountsController, PlatformMercadoPagoController],
  providers: [
    AuditService,
    { provide: MP_CONFIG, useFactory: () => mpConfigFromEnv(process.env) },
    {
      provide: MP_OAUTH_CLIENT,
      inject: [MP_CONFIG],
      useFactory: (config: MpConfig) => {
        if (!config.available) return null;
        if (config.mode === 'LIVE')
          return new LiveMercadoPagoOAuthClient(
            config.clientId!,
            config.clientSecret!,
          );
        return new SimulatedMercadoPagoOAuthClient();
      },
    },
    MercadoPagoAccountsService,
    MercadoPagoCredentialsScheduler,
  ],
  exports: [MercadoPagoAccountsService],
})
export class CommercePaymentsModule {}
