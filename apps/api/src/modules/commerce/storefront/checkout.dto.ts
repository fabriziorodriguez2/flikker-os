import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CART_MAX_LINES } from './cart-quote';
import { CartLineDto } from './cart.dto';
import { FULFILLMENT_MODES, PAYMENT_METHOD_CODES } from './checkout-rules';

/**
 * C3.2 — Lo que manda el checkout. Solo elecciones y datos de contacto:
 * nunca precios, tarifas, barrio, zona, descuentos ni totales. Un campo de
 * más se rechaza (forbidNonWhitelisted). No hay campo de fecha: los pedidos
 * programados no existen todavía (decisión D2).
 */

export class CheckoutBuyerDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(32) phone?: string;
  @IsOptional() @IsString() @MaxLength(254) email?: string;
  /** Para quién es el pedido: sin elegir, la cotización y el pedido se bloquean (D1). */
  @IsOptional() @IsIn(['SELF', 'OTHER']) orderedFor?: 'SELF' | 'OTHER';
  /** C5.4 — Con OTHER: el celular propio de quien compra (opcional). */
  @IsOptional() @IsString() @MaxLength(32) purchaserPhone?: string;
}

/**
 * El punto de entrega. El barrio, la zona y la tarifa los calcula el
 * backend desde las coordenadas; `confirmed` dice que el comprador vio el
 * pin en el mapa y lo aceptó (obligatorio si la búsqueda fue aproximada).
 */
export class CheckoutDeliveryDto {
  @IsLatitude() lat!: number;
  @IsLongitude() lng!: number;
  @IsBoolean() confirmed!: boolean;
  @IsString() @MinLength(3) @MaxLength(160) addressText!: string;
  @IsOptional() @IsString() @MaxLength(120) apartment?: string;
  @IsOptional() @IsString() @MaxLength(300) instructions?: string;
}

export class CheckoutConsentDto {
  @IsBoolean() whatsapp!: boolean;
  @IsBoolean() email!: boolean;
}

export class CheckoutQuoteDto {
  @IsArray()
  @ArrayMaxSize(CART_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  lines!: CartLineDto[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(FULFILLMENT_MODES as unknown as string[])
  fulfillment?: 'PICKUP' | 'DELIVERY' | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @ValidateNested()
  @Type(() => CheckoutDeliveryDto)
  delivery?: CheckoutDeliveryDto | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(PAYMENT_METHOD_CODES as unknown as string[])
  paymentMethod?: (typeof PAYMENT_METHOD_CODES)[number] | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @ValidateNested()
  @Type(() => CheckoutBuyerDto)
  buyer?: CheckoutBuyerDto | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @ValidateNested()
  @Type(() => CheckoutConsentDto)
  consent?: CheckoutConsentDto | null;

  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class CheckoutAddressDto {
  @IsString() @MinLength(3) @MaxLength(160) q!: string;
}

/** Panel: medios de pago por modalidad (lista cerrada; la valida el servicio). */
export class UpdatePaymentMethodsDto {
  @IsArray()
  @ArrayMaxSize(3)
  @IsIn(PAYMENT_METHOD_CODES as unknown as string[], { each: true })
  pickup!: string[];

  @IsArray()
  @ArrayMaxSize(3)
  @IsIn(PAYMENT_METHOD_CODES as unknown as string[], { each: true })
  delivery!: string[];
}

/** Panel: pausar o reanudar la recepción de pedidos. */
export class UpdateOrdersPauseDto {
  @IsBoolean() paused!: boolean;

  /** Minutos de pausa; null = hasta que el dueño la reanude. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn([15, 30, 60, 120, 240])
  minutes?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(140)
  reason?: string | null;
}
