import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { PlatformAdminGuard } from '../../../common/guards/platform-admin.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { CommerceDesignService } from './commerce-design.service';

const nullable = () => ValidateIf((_, v) => v !== null);

export class DesignIdentityDto {
  @IsOptional() @nullable() @IsString() @MaxLength(200) publicName?:
    | string
    | null;
  @IsOptional() @nullable() @IsString() @MaxLength(2000) description?:
    | string
    | null;
  @IsOptional() @nullable() @IsString() @MaxLength(7) primaryColor?:
    | string
    | null;
  @IsOptional() @nullable() @IsString() @MaxLength(7) secondaryColor?:
    | string
    | null;
  /** Data URI, igual que la portada de la configuración inicial (C1). */
  @IsOptional() @nullable() @IsString() @MaxLength(3_500_000) coverImageUrl?:
    | string
    | null;
}

export class SaveDesignDto {
  @IsInt() @Min(0) version!: number;
  @IsString() @MaxLength(60) themeKey!: string;
  /** Se valida campo por campo en el servicio (lista cerrada de opciones). */
  @IsObject() settings!: Record<string, unknown>;
  @IsOptional()
  @ValidateNested()
  @Type(() => DesignIdentityDto)
  identity?: DesignIdentityDto;
}

export class SetFeaturedDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  productIds!: string[];
}

export class GrantThemeDto {
  @IsUUID() businessId!: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

/**
 * Commerce → Diseño (C2.5). OWNER/ADMIN del negocio activo; el negocio sale
 * de `TenantGuard`. Guardar el diseño no publica la tienda.
 */
@Controller('commerce/design')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class CommerceDesignController {
  constructor(private readonly design: CommerceDesignService) {}

  @Get()
  get(@Req() req: AuthenticatedRequest) {
    return this.design.get(req.currentBusinessId!);
  }

  @Put()
  save(@Req() req: AuthenticatedRequest, @Body() dto: SaveDesignDto) {
    return this.design.save(req.currentBusinessId!, req.user.id, dto);
  }

  @Put('featured')
  featured(@Req() req: AuthenticatedRequest, @Body() dto: SetFeaturedDto) {
    return this.design.setFeatured(
      req.currentBusinessId!,
      req.user.id,
      dto.productIds,
    );
  }
}

/** Temas a medida: solo administradores de Flikker los habilitan por negocio. */
@Controller('platform/commerce/themes')
@UseGuards(JwtGuard, PlatformAdminGuard)
export class PlatformThemesController {
  constructor(private readonly design: CommerceDesignService) {}

  @Get()
  list() {
    return this.design.listThemeGrants();
  }

  @Post(':key/grants')
  grant(
    @Req() req: AuthenticatedRequest,
    @Param('key') key: string,
    @Body() dto: GrantThemeDto,
  ) {
    return this.design.grantTheme(key, dto.businessId, req.user.id, dto.note);
  }

  @Delete(':key/grants/:businessId')
  @HttpCode(200)
  revoke(
    @Req() req: AuthenticatedRequest,
    @Param('key') key: string,
    @Param('businessId') businessId: string,
  ) {
    return this.design.revokeTheme(key, businessId, req.user.id);
  }
}
