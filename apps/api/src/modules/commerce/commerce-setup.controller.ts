import {
  UpdateOrdersPauseDto,
  UpdatePaymentMethodsDto,
} from './storefront/checkout.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../common/types/request.types';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { CommerceSetupService } from './commerce-setup.service';
import { GeocodingService } from './geo/geocoder';
import {
  CoverageCheckDto,
  GeocodeQueryDto,
  ReorderZonesDto,
  SaveNeighborhoodZonesDto,
  SetDeliveryCityDto,
  AddressCoverageDto,
  SubdomainQueryDto,
  UpdateDeliveryModesDto,
  UpdateOperationDto,
  UpdatePaymentIntentDto,
  UpdateStoreIdentityDto,
  UpdateZoneDto,
} from './dto/commerce-setup.dto';

/** Tope de búsquedas de direcciones por negocio y minuto (cuestan plata). */
const GEOCODE_PER_MINUTE = 30;

/**
 * Configuración de la tienda: onboarding paso a paso y edición posterior.
 * Mismos guards que el resto de Commerce: OWNER/ADMIN del negocio activo.
 */
@Controller('commerce')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class CommerceSetupController {
  private readonly geocodeCalls = new Map<string, number[]>();

  constructor(
    private readonly setup: CommerceSetupService,
    private readonly geocoding: GeocodingService,
    private readonly prisma: PrismaService,
  ) {}

  @Patch('identity')
  identity(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateStoreIdentityDto,
  ) {
    return this.setup.updateIdentity(req.currentBusinessId!, dto);
  }

  @Get('subdomain-availability')
  subdomain(
    @Req() req: AuthenticatedRequest,
    @Query() query: SubdomainQueryDto,
  ) {
    return this.setup.subdomainAvailability(req.currentBusinessId!, query.name);
  }

  @Patch('delivery-modes')
  deliveryModes(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateDeliveryModesDto,
  ) {
    return this.setup.updateDeliveryModes(req.currentBusinessId!, dto);
  }

  @Patch('operation')
  operation(@Req() req: AuthenticatedRequest, @Body() dto: UpdateOperationDto) {
    return this.setup.updateOperation(req.currentBusinessId!, dto);
  }

  @Patch('payment-intent')
  paymentIntent(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdatePaymentIntentDto,
  ) {
    return this.setup.updatePaymentIntent(req.currentBusinessId!, dto);
  }

  /** C3.2 — Medios de pago por modalidad (retiro / delivery). */
  @Patch('payment-methods')
  paymentMethods(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdatePaymentMethodsDto,
  ) {
    return this.setup.updatePaymentMethods(
      req.currentBusinessId!,
      req.user.id,
      dto,
    );
  }

  /** C3.2 — Pausar o reanudar la recepción de pedidos. */
  @Patch('orders-pause')
  ordersPause(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateOrdersPauseDto,
  ) {
    return this.setup.updateOrdersPause(
      req.currentBusinessId!,
      req.user.id,
      dto,
    );
  }

  @Post('steps/:step/complete')
  @HttpCode(200)
  completeStep(
    @Req() req: AuthenticatedRequest,
    @Param('step', ParseIntPipe) step: number,
  ) {
    return this.setup.completeStep(req.currentBusinessId!, step);
  }

  @Post('finalize')
  @HttpCode(200)
  finalize(@Req() req: AuthenticatedRequest) {
    return this.setup.finalize(req.currentBusinessId!, req.user.id);
  }

  @Get('zones')
  zones(@Req() req: AuthenticatedRequest) {
    return this.setup.listZones(req.currentBusinessId!);
  }

  /** Ya no se crean zonas por radio o polígono: 409 con el motivo. */
  @Post('zones')
  createZone() {
    return this.setup.createZone();
  }

  @Get('neighborhoods')
  neighborhoods(@Req() req: AuthenticatedRequest) {
    return this.setup.neighborhoods(req.currentBusinessId!);
  }

  @Put('delivery-city')
  deliveryCity(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SetDeliveryCityDto,
  ) {
    return this.setup.setDeliveryCity(
      req.currentBusinessId!,
      dto.cityId ?? null,
    );
  }

  @Put('neighborhood-zones')
  saveNeighborhoods(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SaveNeighborhoodZonesDto,
  ) {
    return this.setup.saveNeighborhoodZones(req.currentBusinessId!, dto);
  }

  @Get('neighborhood-zones/legacy-suggestion')
  legacySuggestion(@Req() req: AuthenticatedRequest) {
    return this.setup.legacySuggestion(req.currentBusinessId!);
  }

  @Post('zones/reorder')
  @HttpCode(200)
  reorder(@Req() req: AuthenticatedRequest, @Body() dto: ReorderZonesDto) {
    return this.setup.reorderZones(req.currentBusinessId!, dto.zoneIds);
  }

  @Patch('zones/:id')
  updateZone(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateZoneDto,
  ) {
    return this.setup.updateZone(req.currentBusinessId!, id, dto);
  }

  @Delete('zones/:id')
  archiveZone(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.setup.archiveZone(req.currentBusinessId!, id);
  }

  @Post('coverage')
  @HttpCode(200)
  coverage(@Req() req: AuthenticatedRequest, @Body() dto: CoverageCheckDto) {
    return this.setup.checkCoverage(
      req.currentBusinessId!,
      { lat: dto.lat, lng: dto.lng },
      dto.orderAmount,
    );
  }

  @Get('geocode')
  async geocode(
    @Req() req: AuthenticatedRequest,
    @Query() query: GeocodeQueryDto,
  ) {
    const businessId = req.currentBusinessId!;
    this.checkGeocodeRate(businessId);
    const { country, near } = await this.searchContext(businessId);
    const search = await this.geocoding.search(query.q, country, near);
    return {
      ...search,
      results: this.setup.annotateGeocodeResults(search.results),
    };
  }

  /** Tope por negocio y minuto (las búsquedas cuestan créditos). */
  private checkGeocodeRate(businessId: string) {
    const now = Date.now();
    const recent = (this.geocodeCalls.get(businessId) ?? []).filter(
      (t) => now - t < 60_000,
    );
    if (recent.length >= GEOCODE_PER_MINUTE) {
      throw new HttpException(
        'Hiciste muchas búsquedas seguidas. Esperá un minuto.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.geocodeCalls.set(businessId, recent);
  }

  /** País (filtro) y ubicación del local (sesgo de cercanía). */
  private async searchContext(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { country: true, latitude: true, longitude: true },
    });
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { country: true },
    });
    const raw = store?.country ?? business?.country ?? null;
    return {
      country: raw && /^[A-Z]{2}$/.test(raw) ? raw : null,
      near:
        store?.latitude != null && store?.longitude != null
          ? { lat: store.latitude, lng: store.longitude }
          : null,
    };
  }

  /**
   * ¿Llega el delivery a esta dirección? Mismo flujo que usará el checkout:
   * busca, valida precisión y barrio, y recién ahí decide la cobertura.
   */
  @Post('coverage/address')
  @HttpCode(200)
  async addressCoverage(
    @Req() req: AuthenticatedRequest,
    @Body() dto: AddressCoverageDto,
  ) {
    const businessId = req.currentBusinessId!;
    this.checkGeocodeRate(businessId);
    const { country, near } = await this.searchContext(businessId);
    const search = await this.geocoding.search(dto.q, country, near);
    return this.setup.resolveAddressCoverage(
      businessId,
      search,
      dto.orderAmount,
    );
  }
}
