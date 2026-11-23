import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
import { PlatformAdminGuard } from '../../../common/guards/platform-admin.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { PublicCartEnabledGuard } from '../storefront/public-cart.guard';
import { StorefrontThrottlerGuard } from '../storefront/storefront-throttler.guard';
import { CommerceOpsService } from '../notifications/commerce-ops.service';
import { OrderAlertsService } from '../notifications/order-alerts.service';
import { OrderOutboxProcessor } from '../notifications/order-outbox.processor';
import { CommerceIntegrityService } from '../notifications/commerce-integrity.service';
import { OrderNotificationsSender } from '../notifications/order-notifications.sender';
import { OrderLifecycleService } from './order-lifecycle.service';
import { PaymentReconcilerService } from './payment-reconciler.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../../common/services/audit.service';
import { OrderTrackingService } from './order-tracking.service';
import { OrderClaimService } from './order-claim.service';
import {
  BuyerRequestDto,
  ClaimConfirmDto,
  ClaimStartDto,
  OrderLookupDto,
  ReadAlertsDto,
  WithdrawalFormDto,
} from './orders.dto';

/** Seguimiento: privado, sin caché, sin indexar y sin filtrar el enlace por Referer. */
const PRIVATE = 'private, no-store';
const NOINDEX = 'noindex, nofollow, noarchive';
const NO_REFERRER = 'no-referrer';

/**
 * C3.4 — Seguimiento del comprador en la tienda pública. Sin sesión: solo
 * el token del enlace. Límites por IP. Recuperar el enlace y el botón de
 * arrepentimiento quedan apagados (404) mientras no haya compras públicas.
 */
@Controller('public/stores')
@UseGuards(StorefrontThrottlerGuard)
export class PublicTrackingController {
  constructor(
    private readonly tracking: OrderTrackingService,
    private readonly claims: OrderClaimService,
  ) {}

  // ── C5.4 — "Sumá esta compra a Mi Flikker" (solo con el enlace privado) ──

  @Get(':subdomain/orders/:token/claim')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  @Header('X-Robots-Tag', NOINDEX)
  @Header('Referrer-Policy', NO_REFERRER)
  claimView(
    @Param('subdomain') subdomain: string,
    @Param('token') token: string,
  ) {
    return this.claims.view(subdomain, token);
  }

  @Post(':subdomain/orders/:token/claim/start')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 10 * 60_000 } })
  @Header('Cache-Control', PRIVATE)
  claimStart(
    @Param('subdomain') subdomain: string,
    @Param('token') token: string,
    // Solo valida la confirmación explícita (y rechaza cualquier teléfono).
    @Body() dto: ClaimStartDto,
  ) {
    void dto;
    return this.claims.start(subdomain, token);
  }

  @Post(':subdomain/orders/:token/claim/confirm')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 10 * 60_000 } })
  @Header('Cache-Control', PRIVATE)
  claimConfirm(
    @Param('subdomain') subdomain: string,
    @Param('token') token: string,
    @Body() dto: ClaimConfirmDto,
  ) {
    return this.claims.confirm(subdomain, token, dto.code);
  }

  @Get(':subdomain/orders/:token')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  @Header('X-Robots-Tag', NOINDEX)
  @Header('Referrer-Policy', NO_REFERRER)
  async view(
    @Param('subdomain') subdomain: string,
    @Param('token') token: string,
  ) {
    return this.tracking.view(
      await this.tracking.publicStore(subdomain),
      token,
      'public',
    );
  }

  @Post(':subdomain/orders/:token/cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  async cancel(
    @Param('subdomain') subdomain: string,
    @Param('token') token: string,
  ) {
    return this.tracking.cancel(
      await this.tracking.publicStore(subdomain),
      token,
      'public',
    );
  }

  @Post(':subdomain/orders/:token/requests')
  @HttpCode(201)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  async request(
    @Param('subdomain') subdomain: string,
    @Param('token') token: string,
    @Body() dto: BuyerRequestDto,
  ) {
    return this.tracking.request(
      await this.tracking.publicStore(subdomain),
      token,
      'public',
      dto.type,
      dto.message ?? null,
    );
  }

  @Post(':subdomain/orders/recover')
  @HttpCode(200)
  @UseGuards(PublicCartEnabledGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  async recover(
    @Param('subdomain') subdomain: string,
    @Body() dto: OrderLookupDto,
  ) {
    return this.tracking.recover(
      await this.tracking.publicStore(subdomain),
      dto.number,
      dto.contact,
      'public',
    );
  }

  @Post(':subdomain/withdrawal')
  @HttpCode(201)
  @UseGuards(PublicCartEnabledGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Header('Cache-Control', PRIVATE)
  async withdrawal(
    @Param('subdomain') subdomain: string,
    @Body() dto: WithdrawalFormDto,
  ) {
    return this.tracking.withdrawalByForm(
      await this.tracking.publicStore(subdomain),
      dto.number,
      dto.contact,
      dto.message ?? null,
      'public',
    );
  }
}

/** El mismo seguimiento, para los pedidos de prueba de la vista previa (dueño o administrador). */
@Controller('commerce/storefront/preview')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class PreviewTrackingController {
  constructor(private readonly tracking: OrderTrackingService) {}

  @Get('orders/:token')
  @Header('Cache-Control', PRIVATE)
  @Header('X-Robots-Tag', NOINDEX)
  async view(@Req() req: AuthenticatedRequest, @Param('token') token: string) {
    return this.tracking.view(
      await this.tracking.previewStore(req.currentBusinessId!),
      token,
      'preview',
    );
  }

  @Post('orders/:token/cancel')
  @HttpCode(200)
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('token') token: string,
  ) {
    return this.tracking.cancel(
      await this.tracking.previewStore(req.currentBusinessId!),
      token,
      'preview',
    );
  }

  @Post('orders/:token/requests')
  @HttpCode(201)
  async request(
    @Req() req: AuthenticatedRequest,
    @Param('token') token: string,
    @Body() dto: BuyerRequestDto,
  ) {
    return this.tracking.request(
      await this.tracking.previewStore(req.currentBusinessId!),
      token,
      'preview',
      dto.type,
      dto.message ?? null,
    );
  }

  @Post('withdrawal')
  @HttpCode(201)
  async withdrawal(
    @Req() req: AuthenticatedRequest,
    @Body() dto: WithdrawalFormDto,
  ) {
    return this.tracking.withdrawalByForm(
      await this.tracking.previewStore(req.currentBusinessId!),
      dto.number,
      dto.contact,
      dto.message ?? null,
      'preview',
    );
  }
}

const STREAM_POLL_MS = 2_000;
const STREAM_HEARTBEAT_MS = 15_000;
const STREAM_MAX_MS = 5 * 60_000;

/**
 * C3.4 — Avisos del panel: lista, marcar leídas y tiempo real (SSE).
 *
 * El tiempo real NO es la fuente de verdad: lee las alertas de la base por
 * `seq` (cursor) y solo avisa. Al reconectar (Last-Event-ID o `after`) se
 * recupera desde la base todo lo que se perdió. Funciona con varias
 * instancias porque no hay bus en memoria. Cada conexión dura como mucho 5
 * minutos y el cliente se reconecta solo.
 */
@Controller('commerce/orders')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(
  MembershipRole.OWNER,
  MembershipRole.ADMIN,
  MembershipRole.OPERATOR,
  MembershipRole.VIEWER,
)
export class OrderAlertsController {
  constructor(
    private readonly alerts: OrderAlertsService,
    private readonly ops: CommerceOpsService,
    private readonly tracking: OrderTrackingService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('alerts')
  @Header('Cache-Control', PRIVATE)
  async list(@Req() req: AuthenticatedRequest, @Query('open') open?: string) {
    const businessId = req.currentBusinessId!;
    const [alerts, summary] = await Promise.all([
      this.alerts.list(businessId, { open: open === '1', limit: 50 }),
      this.alerts.summary(businessId),
    ]);
    return { alerts, ...summary };
  }

  @Post('alerts/read')
  @HttpCode(200)
  read(@Req() req: AuthenticatedRequest, @Body() dto: ReadAlertsDto) {
    return this.alerts.markRead(
      req.currentBusinessId!,
      req.user.id,
      dto.all ? 'all' : (dto.ids ?? []),
    );
  }

  @Get('ops')
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
  @Header('Cache-Control', PRIVATE)
  opsSnapshot(@Req() req: AuthenticatedRequest) {
    return this.ops.snapshot(req.currentBusinessId);
  }

  /** Enlace de seguimiento nuevo para reenviarle al comprador (el anterior deja de valer). */
  @Post(':id/tracking-link')
  @HttpCode(200)
  @Roles(MembershipRole.OWNER, MembershipRole.ADMIN, MembershipRole.OPERATOR)
  @Header('Cache-Control', PRIVATE)
  rotate(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tracking.rotate(req.currentBusinessId!, id, req.user.id);
  }

  @Get('events')
  async stream(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('after') after?: string,
  ) {
    const businessId = req.currentBusinessId!;
    const header = req.headers['last-event-id'];
    let cursor =
      Number(typeof header === 'string' && header ? header : after) || 0;
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let closed = false;
    res.on('close', () => {
      closed = true;
    });
    const write = (event: string, data: unknown, id?: number) => {
      if (closed || res.writableEnded) return;
      res.write(
        `${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      );
    };
    // Reintento sugerido al navegador si se corta.
    res.write('retry: 3000\n\n');

    const ordersMarker = async () => {
      const r = await this.prisma.commerceOrder.aggregate({
        where: { businessId },
        _max: { updatedAt: true },
        _count: true,
      });
      return `${r._count}:${r._max.updatedAt?.toISOString() ?? ''}`;
    };
    let marker = await ordersMarker();
    write('hello', {
      ...(await this.alerts.summary(businessId)),
      serverTime: new Date().toISOString(),
    });

    const started = Date.now();
    let lastBeat = Date.now();
    try {
      while (!closed && Date.now() - started < STREAM_MAX_MS) {
        const fresh = await this.alerts.list(businessId, {
          afterSeq: cursor,
          limit: 50,
        });
        for (const alert of fresh) {
          write('alert', alert, alert.seq);
          cursor = alert.seq;
        }
        const next = await ordersMarker();
        if (next !== marker) {
          marker = next;
          write('orders', { changed: true });
        }
        if (Date.now() - lastBeat > STREAM_HEARTBEAT_MS) {
          if (!closed) res.write(': ping\n\n');
          lastBeat = Date.now();
        }
        await new Promise((r) => setTimeout(r, STREAM_POLL_MS));
      }
    } catch {
      // C3.5 — Base caída o lenta: se corta el stream (el panel se reconecta
      // y mientras tanto usa la consulta de respaldo). Nunca un 500 a mitad.
    } finally {
      if (!res.writableEnded) res.end();
    }
  }
}

/** Administradores de Flikker: salud global de pedidos y avisos, y reencolar eventos DEAD. */
@Controller('platform/commerce')
@UseGuards(JwtGuard, PlatformAdminGuard)
export class PlatformCommerceOpsController {
  constructor(
    private readonly ops: CommerceOpsService,
    private readonly outbox: OrderOutboxProcessor,
    private readonly audit: AuditService,
    private readonly integrity: CommerceIntegrityService,
    private readonly sender: OrderNotificationsSender,
    private readonly reconciler: PaymentReconcilerService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly prisma: PrismaService,
  ) {}

  /** C3.5 — Pedidos con problemas (solo ids, números y motivos). */
  @Get('problems')
  @Header('Cache-Control', PRIVATE)
  problems() {
    return this.integrity.problems();
  }

  @Get('integrity')
  @Header('Cache-Control', PRIVATE)
  invariants() {
    return this.integrity.invariants();
  }

  /** Reintentar un aviso agotado. Pasa por las mismas reglas del envío (orden, obsoletos, pruebas). */
  @Post('notifications/:id/retry')
  @HttpCode(200)
  async retryNotification(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const n = await this.prisma.commerceNotification.findUnique({
      where: { id },
    });
    const retried = n ? await this.sender.retry(id) : false;
    if (retried && n) {
      await this.audit.log({
        action: 'COMMERCE_NOTIFICATION_RETRIED',
        entityType: 'CommerceNotification',
        entityId: id,
        userId: req.user.id,
        businessId: n.businessId,
        metadata: { orderId: n.orderId, template: n.template },
      });
    }
    return { retried };
  }

  /** Consultar ya al proveedor un pago (lo aplica el motor, con sus reglas). */
  @Post('payments/:providerPaymentId/reconcile')
  @HttpCode(200)
  async reconcilePayment(
    @Req() req: AuthenticatedRequest,
    @Param('providerPaymentId') providerPaymentId: string,
  ) {
    const payment = await this.prisma.commercePayment.findFirst({
      where: { providerPaymentId },
    });
    if (!payment) return { outcome: 'NOT_FOUND' };
    const outcome = await this.reconciler.check(providerPaymentId);
    await this.audit.log({
      action: 'COMMERCE_PAYMENT_RECONCILED',
      entityType: 'CommercePayment',
      entityId: payment.id,
      userId: req.user.id,
      businessId: payment.businessId,
      metadata: { orderId: payment.orderId, outcome },
    });
    return { outcome };
  }

  /** Correr el barrido del motor para una tienda (vencimientos y reservas huérfanas). */
  @Post('stores/:storeId/sweep')
  @HttpCode(200)
  async sweep(
    @Req() req: AuthenticatedRequest,
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { id: storeId },
      select: { businessId: true },
    });
    if (!store) return { swept: false };
    const result = await this.lifecycle.sweep({ storeId });
    await this.audit.log({
      action: 'COMMERCE_STORE_SWEPT',
      entityType: 'CommerceStore',
      entityId: storeId,
      userId: req.user.id,
      businessId: store.businessId,
      metadata: { ...result },
    });
    return { swept: true, ...result };
  }

  /** Tras rotar COMMERCE_TRACKING_SECRET: recalcula los enlaces (ver docs). */
  @Post('tracking/rehash')
  @HttpCode(200)
  async rehash(@Req() req: AuthenticatedRequest) {
    const perBusiness = await this.integrity.rehashTrackingTokens();
    for (const [businessId, count] of perBusiness) {
      await this.audit.log({
        action: 'COMMERCE_TRACKING_LINKS_REHASHED',
        entityType: 'Business',
        entityId: businessId,
        userId: req.user.id,
        businessId,
        metadata: { orders: count },
      });
    }
    return {
      orders: [...perBusiness.values()].reduce((a, b) => a + b, 0),
      businesses: perBusiness.size,
    };
  }

  @Get('ops')
  @Header('Cache-Control', PRIVATE)
  async snapshot() {
    return {
      ...(await this.ops.snapshot()),
      deadEvents: await this.ops.deadEvents(),
    };
  }

  @Post('outbox/:id/requeue')
  @HttpCode(200)
  async requeue(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const events = await this.ops.deadEvents();
    const event = events.find((e) => e.id === id);
    const ok = await this.outbox.requeue(id);
    if (ok && event) {
      await this.audit.log({
        action: 'COMMERCE_OUTBOX_REQUEUED',
        entityType: 'CommerceOrderOutbox',
        entityId: id,
        userId: req.user.id,
        businessId: event.businessId,
        metadata: { orderId: event.orderId, type: event.type },
      });
    }
    return { requeued: ok };
  }
}
