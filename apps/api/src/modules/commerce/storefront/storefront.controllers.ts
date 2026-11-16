import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MembershipRole } from '@prisma/client';
import type { Response } from 'express';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { QuoteDto } from '../catalog/catalog.dto';
import { CartQuoteDto } from './cart.dto';
import { CheckoutAddressDto, CheckoutQuoteDto } from './checkout.dto';
import { StorefrontCheckoutService } from './checkout.service';
import { StorefrontService } from './storefront.service';
import { StorefrontThrottlerGuard } from './storefront-throttler.guard';
import { PublicCartEnabledGuard } from './public-cart.guard';

/**
 * Sin caché compartida todavía: despublicar o pausar tiene que verse al
 * instante. Con la publicación (C3) se invalida por evento y se puede cachear.
 */
const PUBLIC_CACHE = 'public, no-cache';

/**
 * Tienda pública (C2.4). Sin sesión: la tienda sale del subdominio validado
 * y solo existe si está publicada. Rate limit propio por IP.
 */
@Controller('public/stores')
@UseGuards(StorefrontThrottlerGuard)
export class PublicStorefrontController {
  constructor(
    private readonly storefront: StorefrontService,
    private readonly checkout: StorefrontCheckoutService,
  ) {}

  @Get(':subdomain')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', PUBLIC_CACHE)
  home(@Param('subdomain') subdomain: string) {
    return this.storefront.publicHome(subdomain);
  }

  @Get(':subdomain/products/:slug')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', PUBLIC_CACHE)
  product(@Param('subdomain') subdomain: string, @Param('slug') slug: string) {
    return this.storefront.publicProduct(subdomain, slug);
  }

  /** Precio calculado en el backend. No reserva ni compra nada. */
  @Post(':subdomain/products/:slug/quote')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  quote(
    @Param('subdomain') subdomain: string,
    @Param('slug') slug: string,
    @Body() dto: QuoteDto,
  ) {
    return this.storefront.publicQuote(subdomain, slug, dto);
  }

  /**
   * C3.1 — Cotiza el carrito entero (vive en el navegador). Solo lectura: no
   * reserva stock, no crea pedidos y no lee precios del navegador.
   */
  @Post(':subdomain/cart/quote')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  cartQuote(@Param('subdomain') subdomain: string, @Body() dto: CartQuoteDto) {
    return this.storefront.publicCartQuote(subdomain, dto.lines);
  }

  /**
   * C3.2 — Cotización final del checkout. Apagada mientras el carrito público
   * esté apagado (404). Solo lectura: no crea pedidos, no reserva ni cobra.
   */
  @Post(':subdomain/checkout/quote')
  @UseGuards(PublicCartEnabledGuard)
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  checkoutQuote(
    @Param('subdomain') subdomain: string,
    @Body() dto: CheckoutQuoteDto,
  ) {
    return this.checkout.publicQuote(subdomain, dto);
  }

  /** C3.2 — Búsqueda de la dirección de entrega (cuesta créditos: tope bajo). */
  @Post(':subdomain/checkout/address')
  @UseGuards(PublicCartEnabledGuard)
  @HttpCode(200)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  checkoutAddress(
    @Param('subdomain') subdomain: string,
    @Body() dto: CheckoutAddressDto,
  ) {
    return this.checkout.publicAddress(subdomain, dto.q);
  }

  @Get(':subdomain/brand/:kind')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async brand(
    @Param('subdomain') subdomain: string,
    @Param('kind') kind: string,
    @Query('v') version: string | undefined,
    @Res() res: Response,
  ) {
    if (kind !== 'logo' && kind !== 'cover') {
      throw new NotFoundException('Imagen no encontrada');
    }
    const asset = await this.storefront.publicBrandAsset(subdomain, kind);
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Cache-Control',
      // La URL lleva la versión del contenido: si coincide, no cambia nunca.
      version === asset.version
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300',
    );
    res.send(asset.bytes);
  }
}

/**
 * Vista previa privada (C2.4): la tienda del negocio activo, tal como la
 * vería el público, sin publicarla. Misma autenticación y roles que el
 * catálogo; el negocio sale de `TenantGuard`.
 */
@Controller('commerce/storefront/preview')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class StorefrontPreviewController {
  constructor(
    private readonly storefront: StorefrontService,
    private readonly checkout: StorefrontCheckoutService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  home(@Req() req: AuthenticatedRequest) {
    return this.storefront.previewHome(req.currentBusinessId!);
  }

  @Get('products/:slug')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  product(@Req() req: AuthenticatedRequest, @Param('slug') slug: string) {
    return this.storefront.previewProduct(req.currentBusinessId!, slug);
  }

  @Post('products/:slug/quote')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  quote(
    @Req() req: AuthenticatedRequest,
    @Param('slug') slug: string,
    @Body() dto: QuoteDto,
  ) {
    return this.storefront.previewQuote(req.currentBusinessId!, slug, dto);
  }

  /** Carrito de demostración de la vista previa: nunca crea pedidos. */
  @Post('cart/quote')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  cartQuote(@Req() req: AuthenticatedRequest, @Body() dto: CartQuoteDto) {
    return this.storefront.previewCartQuote(req.currentBusinessId!, dto.lines);
  }

  /** Checkout de demostración: valida todo, nunca crea pedidos ni cobra. */
  @Post('checkout/quote')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  checkoutQuote(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CheckoutQuoteDto,
  ) {
    return this.checkout.previewQuote(req.currentBusinessId!, dto);
  }

  @Post('checkout/address')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  checkoutAddress(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CheckoutAddressDto,
  ) {
    return this.checkout.previewAddress(req.currentBusinessId!, dto.q);
  }
}
