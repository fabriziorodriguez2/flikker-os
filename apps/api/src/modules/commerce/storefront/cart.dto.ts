import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CART_MAX_LINES } from './cart-quote';

/**
 * Una línea del carrito: SOLO qué se eligió. No hay campo de precio: si el
 * navegador manda uno, la validación lo rechaza (forbidNonWhitelisted).
 */
export class CartLineDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/^[A-Za-z0-9:,_-]+$/)
  key?: string;

  @IsUUID() productId!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  variantId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  optionIds?: string[];

  @IsInt() @Min(1) @Max(99) quantity!: number;
}

export class CartQuoteDto {
  @IsArray()
  @ArrayMaxSize(CART_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  lines!: CartLineDto[];
}
