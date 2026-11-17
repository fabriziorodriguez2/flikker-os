import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MembershipRole } from '@prisma/client';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { PlatformAdminGuard } from '../../../common/guards/platform-admin.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { MercadoPagoAccountsService } from './mp-accounts.service';

const PRIVATE = 'private, no-store';

export class MpCallbackDto {
  @IsString()
  @MinLength(16)
  @MaxLength(256)
  state!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  code?: string;

  /** `access_denied` cuando el comercio rechaza en Mercado Pago. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  error?: string;
}

/**
 * C4.1 — Commerce → Pagos → Mercado Pago. Solo OWNER/ADMIN del negocio
 * activo. Ninguna respuesta incluye tokens, public key ni secretos.
 * El callback lo llama el PANEL (ruta central, misma sesión que inició la
 * vinculación), nunca un subdominio de tienda.
 */
@Controller('commerce/payments/mercadopago')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class MercadoPagoAccountsController {
  constructor(private readonly accounts: MercadoPagoAccountsService) {}

  @Get()
  @Header('Cache-Control', PRIVATE)
  status(@Req() req: AuthenticatedRequest) {
    return this.accounts.view(req.currentBusinessId!);
  }

  @Post('connect')
  @HttpCode(200)
  @Header('Cache-Control', PRIVATE)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  connect(@Req() req: AuthenticatedRequest) {
    return this.accounts.start(req.currentBusinessId!, req.user.id);
  }

  @Post('callback')
  @HttpCode(200)
  @Header('Cache-Control', PRIVATE)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  callback(@Req() req: AuthenticatedRequest, @Body() dto: MpCallbackDto) {
    return this.accounts.complete(req.currentBusinessId!, req.user.id, dto);
  }

  @Post('disconnect')
  @HttpCode(200)
  @Header('Cache-Control', PRIVATE)
  disconnect(@Req() req: AuthenticatedRequest) {
    return this.accounts.disconnect(req.currentBusinessId!, req.user.id);
  }
}

/** Administradores de Flikker: rotación de la clave de cifrado de tokens (auditada). */
@Controller('platform/commerce/mercadopago')
@UseGuards(JwtGuard, PlatformAdminGuard)
export class PlatformMercadoPagoController {
  constructor(private readonly accounts: MercadoPagoAccountsService) {}

  @Post('rotate-encryption')
  @HttpCode(200)
  rotate(@Req() req: AuthenticatedRequest) {
    // Cada fila re-cifrada queda auditada en su negocio, con este usuario.
    return this.accounts.rotateEncryption(req.user.id);
  }
}
