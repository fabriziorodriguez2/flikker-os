import {
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { CheckinV2Guard } from '../../common/guards/checkin-v2.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedRequest } from '../../common/types/request.types';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { CommerceService } from './commerce.service';
import { BusinessModulesService } from './business-modules.service';

/**
 * Flikker Commerce del negocio activo. Configurar la tienda es de quien
 * manda (OWNER/ADMIN, mismo criterio que Programa): el resto de los roles no
 * opera Commerce todavía. El negocio sale siempre de `TenantGuard`, nunca de
 * un id del cliente.
 */
@Controller('commerce')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class CommerceController {
  constructor(private readonly commerce: CommerceService) {}

  @Get()
  view(@Req() req: AuthenticatedRequest) {
    return this.commerce.view(req.currentBusinessId!);
  }

  @Post('enable')
  @HttpCode(200)
  enable(@Req() req: AuthenticatedRequest) {
    return this.commerce.enable(req.currentBusinessId!, req.user.id, 'PANEL');
  }

  @Post('disable')
  @HttpCode(200)
  disable(@Req() req: AuthenticatedRequest) {
    return this.commerce.disable(req.currentBusinessId!, req.user.id, 'PANEL');
  }

  @Post('intro-seen')
  @HttpCode(200)
  introSeen(@Req() req: AuthenticatedRequest) {
    return this.commerce.markIntroSeen(req.currentBusinessId!);
  }

  /** Siempre 409 en C1: todavía no hay venta ni medio de pago verificado. */
  @Post('publish')
  @HttpCode(200)
  publish(@Req() req: AuthenticatedRequest) {
    return this.commerce.publish(req.currentBusinessId!);
  }
}

/**
 * Configuración → Módulos: qué tiene prendido el negocio. Beneficios y
 * Flikker Pass se siguen configurando en Programa (no se duplica esa
 * pantalla); Commerce se prende y apaga desde acá.
 */
@Controller('modules')
@UseGuards(JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard)
@Roles(MembershipRole.OWNER, MembershipRole.ADMIN)
export class BusinessModulesController {
  constructor(
    private readonly modules: BusinessModulesService,
    private readonly commerce: CommerceService,
  ) {}

  @Get()
  view(@Req() req: AuthenticatedRequest) {
    return this.modules.view(req.currentBusinessId!);
  }

  @Post('commerce/enable')
  @HttpCode(200)
  async enableCommerce(@Req() req: AuthenticatedRequest) {
    await this.commerce.enable(req.currentBusinessId!, req.user.id, 'SETTINGS');
    return this.modules.view(req.currentBusinessId!);
  }

  @Post('commerce/disable')
  @HttpCode(200)
  async disableCommerce(@Req() req: AuthenticatedRequest) {
    await this.commerce.disable(
      req.currentBusinessId!,
      req.user.id,
      'SETTINGS',
    );
    return this.modules.view(req.currentBusinessId!);
  }
}
