import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
