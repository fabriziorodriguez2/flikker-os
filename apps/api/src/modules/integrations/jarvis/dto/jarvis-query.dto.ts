import { Type } from 'class-transformer';
import { BusinessStatus, SubscriptionStatus } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class PaginationDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;
}

export class BusinessesQueryDto extends PaginationDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() country?: string;
  @IsOptional() @IsString() industry?: string;
  @IsOptional() @IsEnum(BusinessStatus) status?: BusinessStatus;
  @IsOptional()
  @IsEnum(SubscriptionStatus)
  subscriptionStatus?: SubscriptionStatus;
}

export class SubscriptionsQueryDto extends PaginationDto {
  @IsOptional() @IsEnum(SubscriptionStatus) status?: SubscriptionStatus;
  @IsOptional() @IsString() plan?: string;
}

export enum ActivityGranularity {
  DAY = 'day',
  WEEK = 'week',
  MONTH = 'month',
}

export class ActivityQueryDto {
  @IsDateString() from!: string;
  @IsDateString() to!: string;
  @IsOptional() @IsEnum(ActivityGranularity) granularity =
    ActivityGranularity.DAY;
}

export class MetricsQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsIn(['day', 'week', 'month']) granularity = 'month';
}
