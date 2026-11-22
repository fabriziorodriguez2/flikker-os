import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuditService } from '../../../common/services/audit.service';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { CommerceLoyaltyService } from './commerce-loyalty.service';

const PRIVATE = 'private, no-store';

export class UpdateLoyaltySettingsDto {
  @IsBoolean()
  stampsEnabled!: boolean;

  /** Importe mínimo con hasta 2 decimales; null = sin mínimo. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(/^\d{1,9}(\.\d{1,2})?$/)
  minAmount?: string | null;
}

export class ResolveReviewDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * C5.1 — Commerce → Fidelización. Leer: dueño, admin y operador. Cambiar la
 * configuración o cerrar incidencias: solo dueño y admin. Todo con el negocio
 * activo de la sesión: un id de otro negocio responde 404.
 */
@Controller('commerce/loyalty')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
export class CommerceLoyaltyController {
  constructor(
    private readonly loyalty: CommerceLoyaltyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Header('Cache-Control', PRIVATE)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.OPERATOR)
  view(@Req() req: AuthenticatedRequest) {
    return this.loyalty.view(req.currentBusinessId!);
  }

  @Patch('settings')
  @Header('Cache-Control', PRIVATE)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
  async update(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateLoyaltySettingsDto,
  ) {
    const businessId = req.currentBusinessId!;
    const view = await this.loyalty.updateSettings(businessId, {
      stampsEnabled: dto.stampsEnabled,
      minAmount: dto.minAmount ?? null,
    });
    if (!view) throw new NotFoundException('Tienda no encontrada.');
    await this.audit.log({
      action: 'commerce.loyalty.settings_updated',
      entityType: 'commerce_store',
      entityId: businessId,
      userId: req.user.id,
      businessId,
      metadata: {
        stampsEnabled: dto.stampsEnabled,
        minAmount: dto.minAmount ?? null,
      },
    });
    return view;
  }

  @Get('orders/:orderId')
  @Header('Cache-Control', PRIVATE)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.OPERATOR)
  async order(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    const credit = await this.loyalty.orderLoyalty(
      req.currentBusinessId!,
      orderId,
    );
    return { credit };
  }

  @Post('reviews/:creditId/resolve')
  @HttpCode(200)
  @Header('Cache-Control', PRIVATE)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
  async resolve(
    @Req() req: AuthenticatedRequest,
    @Param('creditId', ParseUUIDPipe) creditId: string,
    @Body() dto: ResolveReviewDto,
  ) {
    const businessId = req.currentBusinessId!;
    const result = await this.loyalty.resolveReview(
      businessId,
      creditId,
      req.user.id,
      dto.note?.trim() || null,
    );
    if (!result) throw new NotFoundException('Incidencia no encontrada.');
    await this.audit.log({
      action: 'commerce.loyalty.review_resolved',
      entityType: 'commerce_loyalty_credit',
      entityId: creditId,
      userId: req.user.id,
      businessId,
    });
    return result;
  }
}
