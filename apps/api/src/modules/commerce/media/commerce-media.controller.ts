import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CommerceMediaOwnerType, MembershipRole } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../../common/types/request.types';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { CommerceMediaService } from './commerce-media.service';

export class CreateUploadDto {
  @IsString() @MaxLength(40) contentType!: string;
  /** Lo declarado por el navegador; el tamaño real se verifica al completar. */
  @IsInt() @Min(1) @Max(1_000_000_000) sizeBytes!: number;
}

export class AttachMediaDto {
  @IsEnum(CommerceMediaOwnerType) ownerType!: CommerceMediaOwnerType;
  @IsString() @MaxLength(60) ownerId!: string;
}

export class ReorderMediaDto extends AttachMediaDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  mediaIds!: string[];
}

export class ReplaceMediaDto {
  @IsUUID() newMediaId!: string;
}

export class ListMediaQuery extends AttachMediaDto {}

/**
 * Fotos de Commerce. OWNER/ADMIN del negocio activo (mismo criterio que el
 * resto de Commerce). El negocio sale de `TenantGuard`; ningún endpoint
 * acepta rutas de archivo ni ids de negocio del cliente.
 */
@Controller('commerce/media')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class CommerceMediaController {
  constructor(private readonly media: CommerceMediaService) {}

  @Post('uploads')
  createUpload(@Req() req: AuthenticatedRequest, @Body() dto: CreateUploadDto) {
    return this.media.createUpload(req.currentBusinessId!, dto);
  }

  @Get('usage')
  usage(@Req() req: AuthenticatedRequest) {
    return this.media.usage(req.currentBusinessId!);
  }

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: ListMediaQuery) {
    return this.media.list(
      req.currentBusinessId!,
      query.ownerType,
      query.ownerId,
    );
  }

  @Post('reorder')
  @HttpCode(200)
  reorder(@Req() req: AuthenticatedRequest, @Body() dto: ReorderMediaDto) {
    return this.media.reorder(
      req.currentBusinessId!,
      dto.ownerType,
      dto.ownerId,
      dto.mediaIds,
    );
  }

  @Get(':id')
  get(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.get(req.currentBusinessId!, id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  complete(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.complete(req.currentBusinessId!, id);
  }

  @Post(':id/attach')
  @HttpCode(200)
  attach(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AttachMediaDto,
  ) {
    return this.media.attach(
      req.currentBusinessId!,
      id,
      dto.ownerType,
      dto.ownerId,
    );
  }

  @Post(':id/replace')
  @HttpCode(200)
  replace(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplaceMediaDto,
  ) {
    return this.media.replace(req.currentBusinessId!, id, dto.newMediaId);
  }

  @Post(':id/publish')
  @HttpCode(200)
  publish(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.publish(req.currentBusinessId!, id);
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  unpublish(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.unpublish(req.currentBusinessId!, id);
  }

  @Delete(':id')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.remove(req.currentBusinessId!, id);
  }
}
