import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { CommerceSetupService, zoneAtPoint } from '../commerce-setup.service';
import { compareZonePrecedence } from '../geo/geometry';
import { GeocodingService } from '../geo/geocoder';
import { isPublished } from '../commerce-status';
import {
  ONLINE_PAYMENT_PROVIDER,
  type OnlinePaymentProvider,
} from '../orders/payment-provider';
import { ACTIVE_STATUSES } from '../orders/order-state';
import type { CartLineInput } from './cart-quote';
import type { CheckoutQuoteDto } from './checkout.dto';
import {
  buildCheckoutQuote,
  type CheckoutQuote,
  type CheckoutZoneMatch,
} from './checkout-quote';
import { publicCartEnabled, type StorefrontMode } from './storefront-views';
import {
  STORE_NOT_AVAILABLE,
  StorefrontService,
  type DbClient,
  type StorefrontCartQuote,
  type StoreWithBusiness,
} from './storefront.service';

export interface CheckoutQuoteOptions {
  /** Dentro de la transacción del pedido: todo se lee con este cliente. */
  client?: DbClient;
  /** Pedidos activos ya contados (dentro de la transacción, con la tienda bloqueada). */
  activeOrders?: number;
  /** Conserva el snapshot y el stock de cada línea (para crear el pedido). */
  internal?: boolean;
}

/** Búsquedas de dirección por tienda y minuto (cuestan créditos del geocodificador). */
const ADDRESS_LOOKUPS_PER_MINUTE = 30;
const MAX_ADDRESS_RESULTS = 5;

export type StorefrontCheckoutQuote = CheckoutQuote<
  StorefrontCartQuote['lines'][number]
>;

export interface CheckoutAddressResult {
  status:
    | 'FOUND'
    | 'NOT_FOUND'
    | 'GEOCODER_UNAVAILABLE'
    | 'INTERSECTION_UNRESOLVED';
  attribution: string | null;
  results: {
    label: string;
    lat: number;
    lng: number;
    precision: 'EXACT' | 'APPROXIMATE';
    /** Barrio OFICIAL donde cae el punto (no el que informa el proveedor). */
    neighborhood: { id: string; name: string } | null;
    /** Aproximado o con barrio dudoso: el comprador confirma el pin. */
    needsConfirmation: boolean;
  }[];
}

/**
 * C3.2 — Checkout: cotización final y búsqueda de dirección. Solo lectura:
 * no crea pedidos, no reserva stock, no cobra y no guarda datos del
 * comprador (ni en la base ni en logs). C3.3 reutiliza `quote()` dentro de
 * la transacción del pedido (mismo cálculo, datos leídos en la transacción).
 *
 * Público: apagado mientras `PUBLIC_CART_ENABLED` sea false (404 idéntico
 * al de una tienda inexistente). Vista previa: pedidos de prueba.
 */
@Injectable()
export class StorefrontCheckoutService {
  private readonly lookups = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storefront: StorefrontService,
    private readonly setup: CommerceSetupService,
    private readonly geocoding: GeocodingService,
    @Optional()
    @Inject(ONLINE_PAYMENT_PROVIDER)
    private readonly onlinePayments: OnlinePaymentProvider | null = null,
  ) {}

  private async publicStore(subdomain: string) {
    if (!publicCartEnabled()) throw new NotFoundException(STORE_NOT_AVAILABLE);
    return this.storefront.resolvePublic(subdomain);
  }

  // ── Cotización ──

  async publicQuote(subdomain: string, dto: CheckoutQuoteDto) {
    return this.quote(await this.publicStore(subdomain), dto, 'public');
  }

  async previewQuote(businessId: string, dto: CheckoutQuoteDto) {
    return this.quote(
      await this.storefront.resolvePreview(businessId),
      dto,
      'preview',
    );
  }

  async quote(
    store: StoreWithBusiness,
    dto: CheckoutQuoteDto,
    mode: StorefrontMode,
    now = new Date(),
    opts: CheckoutQuoteOptions = {},
  ): Promise<StorefrontCheckoutQuote> {
    const db = opts.client ?? this.prisma;
    const cart = await this.storefront.cartQuote(
      store,
      dto.lines as CartLineInput[],
      mode,
      { client: db, internal: opts.internal, images: !opts.internal },
    );

    let zoneMatch: CheckoutZoneMatch | null = null;
    const point = dto.delivery ?? null;
    if (dto.fulfillment === 'DELIVERY' && point?.confirmed) {
      // El barrio sale de las coordenadas, nunca de lo que escribió el comprador.
      const zones = (
        await db.commerceDeliveryZone.findMany({
          where: { storeId: store.id, archivedAt: null },
        })
      ).sort(compareZonePrecedence);
      const match = zoneAtPoint(zones, { lat: point.lat, lng: point.lng });
      zoneMatch = {
        neighborhood: match.neighborhood,
        reason: match.reason,
        zone: match.zone,
      };
    }

    const [settings, benefits, activeOrders] = await Promise.all([
      db.retentionSettings.findUnique({
        where: { businessId: store.businessId },
        select: { rewardGoalsEnabled: true },
      }),
      db.benefit.count({
        where: {
          businessId: store.businessId,
          active: true,
          isInternalCarrier: false,
        },
      }),
      opts.activeOrders ?? this.activeOrders(store.id, db),
    ]);

    return buildCheckoutQuote({
      demo: mode === 'preview',
      now,
      cart,
      request: {
        fulfillment: dto.fulfillment ?? null,
        delivery: dto.delivery ?? null,
        paymentMethod: dto.paymentMethod ?? null,
        buyer: dto.buyer ?? null,
        consent: dto.consent ?? null,
        notes: dto.notes,
      },
      zoneMatch,
      activeOrders,
      ordersEnabled: mode === 'preview' || publicCartEnabled(),
      onlinePaymentsAvailable: this.onlinePayments !== null,
      loyaltyOffered: Boolean(settings?.rewardGoalsEnabled) || benefits > 0,
      onlineStamps: Boolean(
        settings?.rewardGoalsEnabled && store.loyaltyStampsEnabled,
      ),
      store: {
        name: store.publicName?.trim() || store.business.name,
        legalName: store.business.legalName?.trim() || null,
        published: isPublished(store.status),
        status: store.status,
        ordersPausedAt: store.ordersPausedAt,
        ordersPausedUntil: store.ordersPausedUntil,
        ordersPausedReason: store.ordersPausedReason,
        pickupEnabled: store.pickupEnabled,
        deliveryEnabled: store.deliveryEnabled,
        orderHours: store.orderHours,
        pickupHours: store.pickupHours,
        deliveryHours: store.deliveryHours,
        closedDates: store.closedDates,
        timezone: store.timezone ?? store.business.timezone ?? null,
        maxConcurrentOrders: store.maxConcurrentOrders,
        addressLine: store.addressLine,
        city: store.city,
        region: store.region,
        phone: store.phone,
        email: store.email,
        coordinates:
          store.locationConfirmedAt &&
          store.latitude !== null &&
          store.longitude !== null
            ? { lat: store.latitude, lng: store.longitude }
            : null,
        prepTimeMinutes: store.prepTimeMinutes,
        buyerInstructions: store.buyerInstructions,
        cancellationPolicy: store.cancellationPolicy,
        minOrderAmount: store.minOrderAmount,
        paymentMethods: store.paymentMethods,
      },
    });
  }

  /** Pedidos reales abiertos de la tienda (los de prueba nunca ocupan capacidad). */
  activeOrders(storeId: string, db: DbClient = this.prisma) {
    return db.commerceOrder.count({
      where: { storeId, test: false, status: { in: [...ACTIVE_STATUSES] } },
    });
  }

  // ── Dirección de entrega ──

  async publicAddress(subdomain: string, q: string) {
    return this.address(await this.publicStore(subdomain), q);
  }

  async previewAddress(businessId: string, q: string) {
    return this.address(await this.storefront.resolvePreview(businessId), q);
  }

  /**
   * Busca la dirección y marca, para cada resultado, el barrio OFICIAL donde
   * cae y si hace falta confirmar el pin. No decide la cobertura: eso lo
   * hace la cotización con el punto que el comprador confirme.
   */
  async address(
    store: StoreWithBusiness,
    q: string,
  ): Promise<CheckoutAddressResult> {
    this.checkRate(store.id);
    const near =
      store.latitude !== null && store.longitude !== null
        ? { lat: store.latitude, lng: store.longitude }
        : null;
    const country = store.country ?? 'UY';
    const search = await this.geocoding.search(q, country, near);
    const attribution = search.attribution ?? null;
    if (search.results.length === 0) {
      return {
        status: search.intersectionUnresolved
          ? 'INTERSECTION_UNRESOLVED'
          : search.unavailable
            ? 'GEOCODER_UNAVAILABLE'
            : 'NOT_FOUND',
        attribution,
        results: [],
      };
    }
    const annotated = this.setup.annotateGeocodeResults(
      search.results.slice(0, MAX_ADDRESS_RESULTS),
    );
    return {
      status: 'FOUND',
      attribution,
      results: annotated.map((r) => ({
        label: r.label,
        lat: r.lat,
        lng: r.lng,
        precision: r.precision,
        neighborhood: r.neighborhood,
        needsConfirmation: r.precision !== 'EXACT' || !r.neighborhoodConsistent,
      })),
    };
  }

  private checkRate(storeId: string) {
    const now = Date.now();
    const recent = (this.lookups.get(storeId) ?? []).filter(
      (t) => now - t < 60_000,
    );
    if (recent.length >= ADDRESS_LOOKUPS_PER_MINUTE) {
      throw new HttpException(
        'Demasiadas búsquedas seguidas. Esperá un momento y probá de nuevo.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.lookups.set(storeId, recent);
  }
}
