import { Type } from 'class-transformer';
import {
  ValidateNested,
  IsBoolean,
  IsEmail,
  IsHexColor,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  IsArray,
  ArrayMaxSize,
} from 'class-validator';

/**
 * Todo opcional: cada pantalla guarda sola mientras el dueño escribe
 * (autoguardado). Que el paso esté COMPLETO lo decide `POST
 * /commerce/steps/:step/complete`, no estos DTOs. `null` borra el dato.
 */
export class UpdateStoreIdentityDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) publicName?: string;
  @IsOptional() @IsString() @MaxLength(280) description?: string | null;
  /** Data URI (PNG/JPEG/WebP) o https. Los bytes los valida el servicio. */
  @IsOptional() @IsString() @MaxLength(3_500_000) logoUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(3_500_000) coverImageUrl?: string | null;
  @IsOptional() @IsHexColor() primaryColor?: string | null;
  @IsOptional() @IsHexColor() secondaryColor?: string | null;
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9 ()-]{6,24}$/, {
    message: 'El teléfono solo puede tener números, espacios y guiones.',
  })
  phone?: string;
  @IsOptional()
  @IsEmail({}, { message: 'El email no es válido.' })
  @MaxLength(160)
  email?: string;
  @IsOptional() @IsString() branchId?: string | null;
  @IsOptional() @IsString() @MaxLength(160) addressLine?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) region?: string;
  @IsOptional()
  @Matches(/^[A-Z]{2}$/, {
    message: 'El país va con su código de dos letras (UY).',
  })
  country?: string;
  @IsOptional() @IsLatitude() latitude?: number;
  @IsOptional() @IsLongitude() longitude?: number;
  /**
   * De dónde sale el pin. GEOCODE_APPROXIMATE deja la ubicación pendiente de
   * confirmar; GEOCODE_EXACT, MANUAL_PIN y CONFIRMED la dan por confirmada.
   * Sin valor, mover el pin cuenta como manual (clientes viejos).
   */
  @IsOptional()
  @IsIn(['GEOCODE_EXACT', 'GEOCODE_APPROXIMATE', 'MANUAL_PIN', 'CONFIRMED'])
  locationSource?:
    | 'GEOCODE_EXACT'
    | 'GEOCODE_APPROXIMATE'
    | 'MANUAL_PIN'
    | 'CONFIRMED';
  @IsOptional()
  @Matches(/^[A-Z]{3}$/, {
    message: 'La moneda va con su código de tres letras (UYU).',
  })
  currency?: string;
  @IsOptional() @IsString() @MaxLength(64) timezone?: string;
  @IsOptional() @IsString() @MaxLength(40) subdomain?: string | null;
}

export class UpdateDeliveryModesDto {
  @IsOptional() @IsBoolean() pickupEnabled?: boolean;
  @IsOptional() @IsBoolean() deliveryEnabled?: boolean;
}

const money = { maxDecimalPlaces: 2 } as const;

export class CreateZoneDto {
  @IsString() @MinLength(1) @MaxLength(60) name!: string;
  @IsIn(['RADIUS', 'POLYGON']) kind!: 'RADIUS' | 'POLYGON';
  /** Zona de radio: el centro (por defecto, el local) y el radio en metros. */
  @IsOptional() @IsLatitude() centerLat?: number;
  @IsOptional() @IsLongitude() centerLng?: number;
  @IsOptional() @IsInt() radiusMeters?: number;
  /** Zona dibujada: GeoJSON Polygon. Lo valida el servicio. */
  @IsOptional() @IsObject() geometry?: Record<string, unknown>;
  @IsOptional() @IsHexColor() color?: string;
  @IsNumber(money) @Min(0) @Max(1_000_000) fee!: number;
  @IsOptional() @IsNumber(money) @Min(0) @Max(10_000_000) minOrderAmount?:
    | number
    | null;
  @IsOptional() @IsInt() @Min(1) @Max(600) etaMinMinutes?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(600) etaMaxMinutes?: number | null;
  @IsOptional() @IsNumber(money) @Min(0) @Max(10_000_000) freeShippingFrom?:
    | number
    | null;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateZoneDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsLatitude() centerLat?: number;
  @IsOptional() @IsLongitude() centerLng?: number;
  @IsOptional() @IsInt() radiusMeters?: number;
  @IsOptional() @IsObject() geometry?: Record<string, unknown>;
  @IsOptional() @IsHexColor() color?: string;
  @IsOptional() @IsNumber(money) @Min(0) @Max(1_000_000) fee?: number;
  @IsOptional() @IsNumber(money) @Min(0) @Max(10_000_000) minOrderAmount?:
    | number
    | null;
  @IsOptional() @IsInt() @Min(1) @Max(600) etaMinMinutes?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(600) etaMaxMinutes?: number | null;
  @IsOptional() @IsNumber(money) @Min(0) @Max(10_000_000) freeShippingFrom?:
    | number
    | null;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class ReorderZonesDto {
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) zoneIds!: string[];
}

export class CoverageCheckDto {
  @IsLatitude() lat!: number;
  @IsLongitude() lng!: number;
  /** Opcional: con el monto del pedido se calcula envío gratis y mínimo. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  orderAmount?: number;
}

export class UpdateOperationDto {
  /** `{ mon: [{ open: "09:00", close: "13:00" }], ... }` en hora local. */
  @IsOptional() @IsObject() orderHours?: Record<string, unknown>;
  /** null = igual que el horario de pedidos. */
  @IsOptional() @IsObject() pickupHours?: Record<string, unknown> | null;
  @IsOptional() @IsObject() deliveryHours?: Record<string, unknown> | null;
  @IsOptional() @IsArray() closedDates?: string[];
  @IsOptional() @IsInt() @Min(0) @Max(600) prepTimeMinutes?: number | null;
  @IsOptional() @IsBoolean() scheduledOrdersEnabled?: boolean;
  @IsOptional() @IsNumber(money) @Min(0) @Max(10_000_000) minOrderAmount?:
    | number
    | null;
  @IsOptional() @IsString() @MaxLength(500) buyerInstructions?: string | null;
  @IsOptional() @IsString() @MaxLength(160) operationalContact?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) cancellationPolicy?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(500) maxConcurrentOrders?: number | null;
}

export class UpdatePaymentIntentDto {
  @IsOptional() @IsBoolean() mercadoPago?: boolean;
  @IsOptional() @IsBoolean() cash?: boolean;
  @IsOptional() @IsBoolean() custom?: boolean;
}

export class GeocodeQueryDto {
  @IsString() @MinLength(3) @MaxLength(200) q!: string;
}

export class SubdomainQueryDto {
  @IsString() @MaxLength(60) name!: string;
}

export class NeighborhoodZoneItemDto {
  @IsString() @MaxLength(40) neighborhoodId!: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1_000_000) fee!: number;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  minOrderAmount?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(600) etaMinMinutes?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(600) etaMaxMinutes?: number | null;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  freeShippingFrom?: number | null;
}

/** Selección completa de barrios: reemplaza la anterior. */
export class SaveNeighborhoodZonesDto {
  @IsString() @MaxLength(40) cityId!: string;
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => NeighborhoodZoneItemDto)
  items!: NeighborhoodZoneItemDto[];
}

/** Ciudad donde entrega. null = otra ciudad, todavía sin barrios cargados. */
export class SetDeliveryCityDto {
  @IsOptional() @IsString() @MaxLength(40) cityId!: string | null;
}

/** Cobertura a partir del texto de una dirección (lo que hará el checkout). */
export class AddressCoverageDto {
  @IsString() @MinLength(3) @MaxLength(200) q!: string;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  orderAmount?: number;
}
