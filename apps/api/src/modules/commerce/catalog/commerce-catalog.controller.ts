import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CommerceProductStatus, MembershipRole } from '@prisma/client';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import {
  CreateCategoryDto,
  CreateProductDto,
  ListCategoriesQuery,
  ListProductsQuery,
  ReorderDto,
  SetPrimaryPhotoDto,
  SetStatusDto,
  SoldOutDto,
  UpdateCategoryDto,
  UpdateProductDto,
} from './catalog.dto';
import { CommerceCatalogService } from './commerce-catalog.service';

/**
 * Catálogo de Commerce (C2.2). OWNER/ADMIN del negocio activo; el negocio
 * sale siempre de `TenantGuard`, nunca del cuerpo del pedido.
 */
@Controller('commerce/catalog')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class CommerceCatalogController {
  constructor(private readonly catalog: CommerceCatalogService) {}

  // ── Categorías ──
  @Get('categories')
  listCategories(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListCategoriesQuery,
  ) {
    return this.catalog.listCategories(
      req.currentBusinessId!,
      query.includeArchived ?? false,
    );
  }

  @Post('categories')
  createCategory(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateCategoryDto,
  ) {
    return this.catalog.createCategory(
      req.currentBusinessId!,
      req.user.id,
      dto,
    );
  }

  @Post('categories/reorder')
  @HttpCode(200)
  reorderCategories(@Req() req: AuthenticatedRequest, @Body() dto: ReorderDto) {
    return this.catalog.reorderCategories(req.currentBusinessId!, dto.ids);
  }

  @Patch('categories/:id')
  updateCategory(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCategoryDto,
  ) {
    return this.catalog.updateCategory(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto,
    );
  }

  @Post('categories/:id/archive')
  @HttpCode(200)
  archiveCategory(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.archiveCategory(
      req.currentBusinessId!,
      req.user.id,
      id,
    );
  }

  @Post('categories/:id/restore')
  @HttpCode(200)
  restoreCategory(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.restoreCategory(
      req.currentBusinessId!,
      req.user.id,
      id,
    );
  }

  // ── Productos ──
  @Get('products')
  listProducts(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListProductsQuery,
  ) {
    return this.catalog.listProducts(req.currentBusinessId!, query);
  }

  @Post('products')
  createProduct(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateProductDto,
  ) {
    return this.catalog.createProduct(req.currentBusinessId!, req.user.id, dto);
  }

  @Post('products/reorder')
  @HttpCode(200)
  reorderProducts(@Req() req: AuthenticatedRequest, @Body() dto: ReorderDto) {
    return this.catalog.reorderProducts(req.currentBusinessId!, dto.ids);
  }

  @Get('products/:id')
  getProduct(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.getProduct(req.currentBusinessId!, id);
  }

  @Patch('products/:id')
  updateProduct(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.catalog.updateProduct(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto,
    );
  }

  @Post('products/:id/status')
  @HttpCode(200)
  setStatus(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetStatusDto,
  ) {
    return this.catalog.setStatus(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto.status as CommerceProductStatus,
    );
  }

  @Post('products/:id/sold-out')
  @HttpCode(200)
  soldOut(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SoldOutDto,
  ) {
    return this.catalog.setSoldOutToday(
      req.currentBusinessId!,
      req.user.id,
      id,
      dto.soldOut,
    );
  }

  @Post('products/:id/archive')
  @HttpCode(200)
  archive(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.archiveProduct(req.currentBusinessId!, req.user.id, id);
  }

  @Post('products/:id/restore')
  @HttpCode(200)
  restore(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.restoreProduct(req.currentBusinessId!, req.user.id, id);
  }

  @Post('products/:id/duplicate')
  duplicate(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.duplicateProduct(
      req.currentBusinessId!,
      req.user.id,
      id,
    );
  }

  @Post('products/:id/primary-photo')
  @HttpCode(200)
  primaryPhoto(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetPrimaryPhotoDto,
  ) {
    return this.catalog.setPrimaryPhoto(
      req.currentBusinessId!,
      id,
      dto.mediaId,
    );
  }

  @Delete('products/:id')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.deleteProduct(req.currentBusinessId!, req.user.id, id);
  }
}
