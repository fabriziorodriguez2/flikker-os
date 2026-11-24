import {
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { MyPurchasesService } from './my-purchases.service';

const PRIVATE = 'private, no-store';
/** Sesión GLOBAL de Mi Flikker: la manda solo el servidor del host central. */
const ACCOUNT_HEADER = 'x-flikker-account-session';

export class ListPurchasesQuery {
  @IsOptional() @IsString() @MaxLength(120) cursor?: string;
  @IsOptional() @IsUUID() businessId?: string;
}

/**
 * C5.5 — Mis compras. La identidad sale SIEMPRE de la sesión; no existe un
 * parámetro de cuenta, cliente o teléfono (un campo extra da 400).
 */
@Controller('public/flikker-account/purchases')
export class MyPurchasesController {
  constructor(private readonly purchases: MyPurchasesService) {}

  @Get()
  @Header('Cache-Control', PRIVATE)
  list(
    @Query() query: ListPurchasesQuery,
    @Headers(ACCOUNT_HEADER) session?: string,
  ) {
    return this.purchases.list(session, query);
  }

  @Get('merchants')
  @Header('Cache-Control', PRIVATE)
  merchants(@Headers(ACCOUNT_HEADER) session?: string) {
    return this.purchases.merchants(session);
  }

  @Get(':ref')
  @Header('Cache-Control', PRIVATE)
  detail(
    @Param('ref', new ParseUUIDPipe()) ref: string,
    @Headers(ACCOUNT_HEADER) session?: string,
  ) {
    return this.purchases.detail(session, ref);
  }

  @Post(':ref/tracking')
  @HttpCode(200)
  @Header('Cache-Control', PRIVATE)
  tracking(
    @Param('ref', new ParseUUIDPipe()) ref: string,
    @Headers(ACCOUNT_HEADER) session?: string,
  ) {
    return this.purchases.trackingLink(session, ref);
  }
}
