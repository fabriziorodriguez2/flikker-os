import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { StorefrontThrottlerGuard } from '../storefront/storefront-throttler.guard';
import { BuyerConnectService } from './buyer-connect.service';

const PRIVATE = 'private, no-store';
/** Sesión GLOBAL de Mi Flikker: solo la manda el servidor del host central. */
const ACCOUNT_HEADER = 'x-flikker-account-session';

export class AuthorizeDto {
  @IsString()
  @MaxLength(64)
  codeChallenge!: string;

  @IsIn(['S256'])
  codeChallengeMethod!: string;
}

export class ExchangeDto {
  @IsString()
  @MaxLength(64)
  code!: string;

  @IsString()
  @MaxLength(128)
  codeVerifier!: string;
}

/**
 * C5.3 — Host central (Mi Flikker): consentimiento, emisión del código y
 * "Tiendas conectadas". Todo exige la sesión global (`x-flikker-account-session`,
 * que el route handler central lee de la cookie host-only `flk_account`).
 */
@Controller('public/flikker-account')
@UseGuards(ThrottlerGuard)
export class MiFlikkerConnectController {
  constructor(private readonly connect: BuyerConnectService) {}

  @Get('connect/:subdomain')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  view(
    @Param('subdomain') subdomain: string,
    @Headers(ACCOUNT_HEADER) session?: string,
  ) {
    return this.connect.view(subdomain, session);
  }

  @Post('connect/:subdomain')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 10 * 60_000 } })
  @Header('Cache-Control', PRIVATE)
  authorize(
    @Param('subdomain') subdomain: string,
    @Body() dto: AuthorizeDto,
    @Headers(ACCOUNT_HEADER) session?: string,
  ) {
    return this.connect.authorize(
      subdomain,
      session,
      dto.codeChallenge,
      dto.codeChallengeMethod,
    );
  }

  @Get('stores')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  stores(@Headers(ACCOUNT_HEADER) session?: string) {
    return this.connect.listStores(session);
  }

  @Post('stores/revoke-all')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  revokeAll(@Headers(ACCOUNT_HEADER) session?: string) {
    return this.connect.revokeAll(session);
  }

  @Post('stores/:sessionId/revoke')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  revoke(
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Headers(ACCOUNT_HEADER) session?: string,
  ) {
    return this.connect.revoke(session, sessionId);
  }
}

/**
 * C5.3 — Canje en el servidor de la tienda (route handler de `/cuenta/vuelta`).
 * Límite por IP propio, además del consumo de un solo uso del código.
 */
@Controller('public/stores')
@UseGuards(StorefrontThrottlerGuard)
export class BuyerConnectExchangeController {
  constructor(private readonly connect: BuyerConnectService) {}

  @Post(':subdomain/buyer/connect/exchange')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 10 * 60_000 } })
  @Header('Cache-Control', PRIVATE)
  exchange(
    @Param('subdomain') subdomain: string,
    @Body() dto: ExchangeDto,
    @Headers('user-agent') userAgent: string | undefined,
  ) {
    return this.connect.exchange(
      subdomain,
      dto.code,
      dto.codeVerifier,
      userAgent ?? null,
    );
  }
}
