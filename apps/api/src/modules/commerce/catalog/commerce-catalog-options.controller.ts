import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import {
  ConfirmDto,
  EnableVariantsDto,
  ListCategoriesQuery,
  ModifierGroupInputDto,
  ProductVersionDto,
  QuoteDto,
  RenameAxisDto,
  ReorderDto,
  SetProductGroupsDto,
  SoldOutDto,
  UpdateModifierGroupDto,
  UpdateVariantDto,
  VariantInputDto,
} from './catalog.dto';
import { CommerceModifiersService } from './commerce-modifiers.service';
import { CommerceVariantsService } from './commerce-variants.service';

/**
 * C2.3: variantes, grupos de adicionales y cálculo de precio. Mismos guards
 * que el resto del catálogo; el negocio sale de `TenantGuard`.
 */
@Controller('commerce/catalog')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class CommerceCatalogOptionsController {
  constructor(
    private readonly variants: CommerceVariantsService,
    private readonly modifiers: CommerceModifiersService,
  ) {}

  // ── Variantes ──
  @Post('products/:id/variants/enable')
  @HttpCode(200)
  enable(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EnableVariantsDto,
  ) {
    return this.variants.enable(req.currentBusinessId!, req.user.id, id, dto);
  }

  @Post('products/:id/variants/disable')
  @HttpCode(200)
  disable(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductVersionDto,
  ) {
    return this.variants.disable(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto.version,
    );
  }

  @Patch('products/:id/variant-axis')
  renameAxis(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenameAxisDto,
  ) {
    return this.variants.renameAxis(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto.version,
      dto.name,
    );
  }

  @Post('products/:id/variants/reorder')
  @HttpCode(200)
  reorderVariants(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderDto,
  ) {
    return this.variants.reorder(req.currentBusinessId!, id, dto.ids);
  }

  @Post('products/:id/variants')
  createVariant(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VariantInputDto,
  ) {
    return this.variants.create(req.currentBusinessId!, req.user.id, id, dto);
  }

  @Patch('products/:id/variants/:variantId')
  updateVariant(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateVariantDto,
  ) {
    return this.variants.update(
      req.currentBusinessId!,
      req.user.id,
      id,
      variantId,
      dto,
    );
  }

  @Post('products/:id/variants/:variantId/sold-out')
  @HttpCode(200)
  variantSoldOut(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: SoldOutDto,
  ) {
    return this.variants.setSoldOut(
      req.currentBusinessId!,
      req.user.id,
      id,
      variantId,
      dto.soldOut,
    );
  }

  @Post('products/:id/variants/:variantId/archive')
  @HttpCode(200)
  archiveVariant(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
  ) {
    return this.variants.archive(
      req.currentBusinessId!,
      req.user.id,
      id,
      variantId,
    );
  }

  @Post('products/:id/variants/:variantId/restore')
  @HttpCode(200)
  restoreVariant(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
  ) {
    return this.variants.restore(
      req.currentBusinessId!,
      req.user.id,
      id,
      variantId,
    );
  }

  // ── Adicionales del producto y precio ──
  @Put('products/:id/modifier-groups')
  setGroups(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetProductGroupsDto,
  ) {
    return this.modifiers.setProductGroups(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto.version,
      dto.groupIds,
    );
  }

  /** Precio calculado en el backend (vista previa; en C3, el checkout). */
  @Post('products/:id/quote')
  @HttpCode(200)
  quote(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QuoteDto,
  ) {
    return this.modifiers.quote(req.currentBusinessId!, id, dto);
  }

  // ── Grupos reutilizables ──
  @Get('modifier-groups')
  listGroups(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListCategoriesQuery,
  ) {
    return this.modifiers.list(
      req.currentBusinessId!,
      query.includeArchived ?? false,
    );
  }

  @Post('modifier-groups')
  createGroup(
    @Req() req: AuthenticatedRequest,
    @Body() dto: ModifierGroupInputDto,
  ) {
    return this.modifiers.create(req.currentBusinessId!, req.user.id, dto);
  }

  @Post('modifier-groups/reorder')
  @HttpCode(200)
  reorderGroups(@Req() req: AuthenticatedRequest, @Body() dto: ReorderDto) {
    return this.modifiers.reorder(req.currentBusinessId!, dto.ids);
  }

  @Get('modifier-groups/:id')
  getGroup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.modifiers.get(req.currentBusinessId!, id);
  }

  /** Antes de guardar: qué cambia y a qué productos afecta. */
  @Post('modifier-groups/:id/preview')
  @HttpCode(200)
  previewGroup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateModifierGroupDto,
  ) {
    return this.modifiers.preview(req.currentBusinessId!, id, dto);
  }

  @Put('modifier-groups/:id')
  updateGroup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateModifierGroupDto,
  ) {
    return this.modifiers.update(req.currentBusinessId!, req.user.id, id, dto);
  }

  @Post('modifier-groups/:id/archive')
  @HttpCode(200)
  archiveGroup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmDto,
  ) {
    return this.modifiers.archive(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto.confirmImpact ?? false,
    );
  }

  @Post('modifier-groups/:id/restore')
  @HttpCode(200)
  restoreGroup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.modifiers.restore(req.currentBusinessId!, req.user.id, id);
  }
}
