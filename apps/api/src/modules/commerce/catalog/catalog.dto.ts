import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * Los importes viajan como TEXTO ("250.00" o "250,50"): el servicio los
 * valida con `parseMoney` y nunca se convierten a float.
 */
const MONEY = {
  message: 'El precio tiene que enviarse como texto, por ejemplo "250.00".',
};

export class CreateCategoryDto {
  @IsString() @MaxLength(200) name!: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;
  @IsOptional() @IsBoolean() visible?: boolean;
}

export class UpdateCategoryDto {
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;
  @IsOptional() @IsBoolean() visible?: boolean;
}

export class ReorderDto {
  @IsArray()
  @ArrayMaxSize(2000)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class CreateProductDto {
  @IsString() @MaxLength(400) name!: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(5000)
  description?: string | null;
  @IsString(MONEY) @MaxLength(20) price!: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString(MONEY)
  @MaxLength(20)
  compareAtPrice?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() categoryId?:
    | string
    | null;
  @IsOptional() @IsBoolean() trackStock?: boolean;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() stockQuantity?:
    | number
    | null;
  /** Solo DRAFT o ACTIVE al crear; por defecto, borrador. */
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE']) status?: 'DRAFT' | 'ACTIVE';
}

export class UpdateProductDto {
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(400) name?: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(5000)
  description?: string | null;
  @IsOptional() @IsString(MONEY) @MaxLength(20) price?: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString(MONEY)
  @MaxLength(20)
  compareAtPrice?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() categoryId?:
    | string
    | null;
  @IsOptional() @IsBoolean() trackStock?: boolean;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() stockQuantity?:
    | number
    | null;
  @IsOptional() @IsString() @MaxLength(80) slug?: string;
}

export class SetStatusDto {
  @IsIn(['DRAFT', 'ACTIVE', 'INACTIVE']) status!:
    | 'DRAFT'
    | 'ACTIVE'
    | 'INACTIVE';
}

export class SoldOutDto {
  @IsBoolean() soldOut!: boolean;
}

export class SetPrimaryPhotoDto {
  @IsUUID() mediaId!: string;
}

export const PRODUCT_FILTERS = [
  'ALL',
  'DRAFT',
  'ACTIVE',
  'INACTIVE',
  'ARCHIVED',
  'SOLD_OUT',
  'AVAILABLE',
] as const;

export class ListProductsQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  /** Un id de categoría o "none" (sin categoría). */
  @IsOptional()
  @ValidateIf((_, v) => v !== 'none')
  @IsUUID()
  categoryId?: string;
  @IsOptional()
  @IsIn(PRODUCT_FILTERS)
  status?: (typeof PRODUCT_FILTERS)[number];
  @IsOptional() @IsIn(['position', 'name', 'price', 'updated']) sort?:
    | 'position'
    | 'name'
    | 'price'
    | 'updated';
  @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class ListCategoriesQuery {
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeArchived?: boolean;
}

// ── C2.3: variantes ─────────────────────────────────────────────────────

export class VariantInputDto {
  @IsString() @MaxLength(200) name!: string;
  @IsString(MONEY) @MaxLength(20) price!: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(80)
  sku?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() trackStock?: boolean;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  stockQuantity?: number | null;
}

export class UpdateVariantDto {
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsString(MONEY) @MaxLength(20) price?: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(80)
  sku?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() trackStock?: boolean;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  stockQuantity?: number | null;
}

export class EnableVariantsDto {
  /** Versión del producto (bloqueo optimista). */
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(100) axisName?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants?: VariantInputDto[];
}

export class ProductVersionDto {
  @IsInt() @Min(0) version!: number;
}

export class RenameAxisDto extends ProductVersionDto {
  @IsString() @MaxLength(100) name!: string;
}

// ── C2.3: grupos de adicionales ─────────────────────────────────────────

export class ModifierOptionInputDto {
  /** Opción existente (se conserva su ID); sin id, es nueva. */
  @IsOptional() @IsUUID() id?: string;
  @IsString() @MaxLength(200) name!: string;
  @IsString(MONEY) @MaxLength(20) priceDelta!: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

export class ModifierGroupInputDto {
  @IsString() @MaxLength(200) name!: string;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  description?: string | null;
  @IsBoolean() multiple!: boolean;
  @IsInt() @Min(0) @Max(100) minSelect!: number;
  @IsInt() @Min(0) @Max(100) maxSelect!: number;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ModifierOptionInputDto)
  options!: ModifierOptionInputDto[];
}

export class UpdateModifierGroupDto extends ModifierGroupInputDto {
  @IsInt() @Min(0) version!: number;
  /** El dueño vio a qué productos afecta y confirmó. */
  @IsOptional() @IsBoolean() confirmImpact?: boolean;
}

export class ConfirmDto {
  @IsOptional() @IsBoolean() confirmImpact?: boolean;
}

export class SetProductGroupsDto extends ProductVersionDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  groupIds!: string[];
}

export class QuoteDto {
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  variantId?: string | null;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  optionIds?: string[];
  @IsOptional() @IsInt() @Min(1) @Max(99) quantity?: number;
}
