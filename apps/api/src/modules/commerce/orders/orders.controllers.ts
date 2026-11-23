import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MembershipRole } from '@prisma/client';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { StorefrontThrottlerGuard } from '../storefront/storefront-throttler.guard';
import { PublicCartEnabledGuard } from '../storefront/public-cart.guard';
import { OrderPlacementService } from './order-placement.service';
import {
  ListOrdersQuery,
  OrderActionDto,
  PlaceOrderDto,
  RefundDoneDto,
  RequestDecisionDto,
  UpdateOrderSettingsDto,
} from './orders.dto';
import { OrdersService, type Actor } from './orders.service';
import { BUYER_SESSION_HEADER } from '../buyer/buyer-auth.controller';

const actorOf = (req: AuthenticatedRequest): Actor => ({
  userId: req.user.id,
  role: req.currentMembershipRole!,
});

/**
 * Commerce → Pedidos (panel). Lectura: los cuatro roles (VIEWER ve el
 * contacto enmascarado). Acciones operativas: OWNER, ADMIN y OPERATOR; las
 * de dinero y cancelaciones las restringe además la máquina de estados.
 * Ninguna transición por GET.
 */
@Controller('commerce/orders')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(
  MembershipRole.OWNER,
  MembershipRole.ADMIN,
  MembershipRole.OPERATOR,
  MembershipRole.VIEWER,
)
@Throttle({ default: { limit: 240, ttl: 60_000 } })
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: AuthenticatedRequest, @Query() query: ListOrdersQuery) {
    return this.orders.list(req.currentBusinessId!, actorOf(req), query);
  }

  @Get('settings')
  @Header('Cache-Control', 'private, no-store')
  settings(@Req() req: AuthenticatedRequest) {
    return this.orders.settings(req.currentBusinessId!);
  }

  @Patch('settings')
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
  updateSettings(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateOrderSettingsDto,
  ) {
    return this.orders.updateSettings(
      req.currentBusinessId!,
      actorOf(req),
      dto,
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.detail(req.currentBusinessId!, id, actorOf(req));
  }

  @Post(':id/actions')
  @HttpCode(200)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.OPERATOR)
  act(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OrderActionDto,
  ) {
    return this.orders.act(req.currentBusinessId!, id, actorOf(req), dto);
  }

  /** Registrar el cobro en efectivo (OWNER/ADMIN; OPERATOR solo si el dueño lo habilitó). */
  @Post(':id/payment/cash')
  @HttpCode(200)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.OPERATOR)
  confirmCash(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    // Sin cuerpo: el importe es el total del pedido (nunca uno del cliente).
    return this.orders.confirmCash(req.currentBusinessId!, id, actorOf(req));
  }

  @Post(':id/payment/refunded')
  @HttpCode(200)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
  refunded(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefundDoneDto,
  ) {
    return this.orders.markRefunded(
      req.currentBusinessId!,
      id,
      actorOf(req),
      dto,
    );
  }

  @Post(':id/requests/:requestId/decision')
  @HttpCode(200)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
  decide(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: RequestDecisionDto,
  ) {
    return this.orders.decideRequest(
      req.currentBusinessId!,
      id,
      requestId,
      actorOf(req),
      dto,
    );
  }
}

/** Pedido de prueba desde la vista previa privada (mismo motor, marcado `test`). */
@Controller('commerce/storefront/preview/checkout')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class PreviewOrdersController {
  constructor(private readonly placement: OrderPlacementService) {}

  @Post('place')
  @HttpCode(201)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  place(
    @Req() req: AuthenticatedRequest,
    @Body() dto: PlaceOrderDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.placement.placePreview(req.currentBusinessId!, dto, key);
  }
}

/**
 * Tienda pública: existe, pero responde 404 mientras `PUBLIC_CART_ENABLED`
 * sea false (idéntico al de una tienda inexistente). Límite por IP propio.
 */
@Controller('public/stores')
@UseGuards(StorefrontThrottlerGuard)
export class PublicOrdersController {
  constructor(private readonly placement: OrderPlacementService) {}

  @Post(':subdomain/checkout/place')
  @UseGuards(PublicCartEnabledGuard)
  @HttpCode(201)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  place(
    @Param('subdomain') subdomain: string,
    @Body() dto: PlaceOrderDto,
    @Headers('idempotency-key') key: string | undefined,
    @Headers(BUYER_SESSION_HEADER) buyerSession: string | undefined,
  ) {
    return this.placement.placePublic(subdomain, dto, key, buyerSession);
  }
}
