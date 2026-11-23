import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Matches, MaxLength } from 'class-validator';
import { StorefrontThrottlerGuard } from '../storefront/storefront-throttler.guard';
import { BuyerAuthService } from './buyer-auth.service';

/** Lo manda solo el servidor de la tienda (route handler), leído de la cookie host-only. */
export const BUYER_SESSION_HEADER = 'x-commerce-buyer-session';
const PRIVATE = 'private, no-store';

export class BuyerOtpStartDto {
  @IsString()
  @MaxLength(32)
  phone!: string;
}

export class BuyerOtpConfirmDto extends BuyerOtpStartDto {
  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

/**
 * C5.2 — Login del comprador en una tienda pública. La tienda sale del
 * subdominio validado y solo existe si está publicada; la sesión se valida
 * contra ESA tienda en cada operación. Límite por IP propio (además de los
 * límites por teléfono, tienda e intentos del servicio).
 */
@Controller('public/stores')
@UseGuards(StorefrontThrottlerGuard)
export class BuyerAuthController {
  constructor(private readonly auth: BuyerAuthService) {}

  @Post(':subdomain/buyer/otp/start')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 10 * 60_000 } })
  @Header('Cache-Control', PRIVATE)
  start(@Param('subdomain') subdomain: string, @Body() dto: BuyerOtpStartDto) {
    return this.auth.start(subdomain, dto.phone);
  }

  @Post(':subdomain/buyer/otp/confirm')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 10 * 60_000 } })
  @Header('Cache-Control', PRIVATE)
  confirm(
    @Param('subdomain') subdomain: string,
    @Body() dto: BuyerOtpConfirmDto,
    @Headers('user-agent') userAgent: string | undefined,
  ) {
    return this.auth.confirm(subdomain, dto.phone, dto.code, userAgent ?? null);
  }

  @Get(':subdomain/buyer/session')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  session(
    @Param('subdomain') subdomain: string,
    @Headers(BUYER_SESSION_HEADER) token: string | undefined,
  ) {
    return this.auth.session(subdomain, token);
  }

  @Post(':subdomain/buyer/logout')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  logout(
    @Param('subdomain') subdomain: string,
    @Headers(BUYER_SESSION_HEADER) token: string | undefined,
  ) {
    return this.auth.logout(subdomain, token);
  }
}
