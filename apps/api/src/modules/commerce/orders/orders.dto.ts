import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CheckoutQuoteDto } from '../storefront/checkout.dto';
import {
  CLOSE_REASON_CODES,
  STAFF_ACTIONS,
  type CloseReason,
  type StaffAction,
} from './order-state';

/**
 * C3.3 — Confirmar el pedido. Lo mismo que la cotización (solo elecciones y
 * datos de contacto) más la huella de la cotización que el comprador vio y
 * aceptó. Ningún monto: el servidor recalcula todo dentro de la transacción
 * y, si la huella no coincide, responde 409 PRICE_CHANGED.
 */
export class PlaceOrderDto extends CheckoutQuoteDto {
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  acceptedQuoteHash!: string;

  /** Trampa para bots: un humano nunca la completa (campo oculto). */
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

/** Clave de idempotencia: la genera el navegador una vez por intento de compra. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export class OrderActionDto {
  @IsIn(STAFF_ACTIONS as unknown as string[])
  action!: StaffAction;

  /** Versión del pedido que vio la persona (bloqueo optimista). */
  @IsInt() @Min(0) version!: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(CLOSE_REASON_CODES)
  reason?: CloseReason | null;

  @IsOptional() @IsString() @MaxLength(300) note?: string;

  /** Cancelar después de empezar a preparar: ¿vuelven las unidades al stock? */
  @IsOptional() @IsBoolean() restock?: boolean;
}

export class RefundDoneDto {
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export const REQUEST_DECLINE_REASONS = [
  'OUTSIDE_TERM',
  'LEGAL_EXCEPTION',
  'ALREADY_DELIVERED_CONSUMED',
  'OTHER',
] as const;

export class RequestDecisionDto {
  @IsIn(['ACCEPT', 'DECLINE']) decision!: 'ACCEPT' | 'DECLINE';
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(500) response?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(REQUEST_DECLINE_REASONS as unknown as string[])
  legalBasis?: (typeof REQUEST_DECLINE_REASONS)[number] | null;

  /** Aceptar después de empezar a preparar: ¿vuelven las unidades al stock? */
  @IsOptional() @IsBoolean() restock?: boolean;
}

export const ORDER_VIEWS = [
  'new',
  'active',
  'ready',
  'history',
  'all',
] as const;
export type OrderView = (typeof ORDER_VIEWS)[number];

export class ListOrdersQuery {
  @IsOptional() @IsIn(ORDER_VIEWS as unknown as string[]) view?: OrderView;
  @IsOptional() @IsIn(['PICKUP', 'DELIVERY']) fulfillment?:
    | 'PICKUP'
    | 'DELIVERY';
  @IsOptional() @IsString() @MaxLength(40) status?: string;
  /** Número de pedido o nombre del comprador. */
  @IsOptional() @IsString() @MaxLength(60) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() @MaxLength(60) cursor?: string;
}

export class UpdateOrderSettingsDto {
  @IsOptional() @IsInt() @Min(5) @Max(120) acceptanceTimeoutMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) attentionAlertMinutes?: number;
  @IsOptional() @IsBoolean() operatorsCanConfirmCash?: boolean;
}

// ── C3.4 — Comprador (seguimiento) y alertas del panel ──

export const BUYER_REQUEST_TYPES = [
  'CANCELLATION',
  'RETURN',
  'WITHDRAWAL',
  'DELIVERY_ISSUE',
] as const;

export class BuyerRequestDto {
  @IsIn(BUYER_REQUEST_TYPES as unknown as string[])
  type!: (typeof BUYER_REQUEST_TYPES)[number];

  @IsOptional() @IsString() @MaxLength(500) message?: string;
}

/** Recuperar el enlace o usar el botón de arrepentimiento: número + contacto con que se compró. */
/** C5.4 — Confirmación explícita: el cuerpo no puede traer un teléfono. */
export class ClaimStartDto {
  @IsIn([true])
  confirm!: true;
}

export class ClaimConfirmDto {
  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

export class OrderLookupDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(99_999_999) number!: number;
  @IsString() @MaxLength(254) contact!: string;
}

export class WithdrawalFormDto extends OrderLookupDto {
  @IsOptional() @IsString() @MaxLength(500) message?: string;
}

export class ReadAlertsDto {
  @IsOptional() @IsBoolean() all?: boolean;

  @IsOptional()
  @IsString({ each: true })
  @Matches(/^[0-9a-f-]{36}$/, { each: true })
  ids?: string[];
}
