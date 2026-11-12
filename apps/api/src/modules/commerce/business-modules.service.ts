import { Injectable } from '@nestjs/common';
import { CommerceStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isModuleEnabled } from './commerce-status';

/**
 * Vista única de los módulos del negocio. No crea un registro paralelo: cada
 * módulo sigue guardado donde ya vivía.
 *   - Beneficios    → `RetentionSettings.benefitsEnabled`
 *   - Flikker Pass  → `RetentionSettings.rewardGoalsEnabled` + recompensa
 *   - Commerce      → `CommerceStore.status`
 * Son independientes: Commerce no depende de que Pass esté prendido (las
 * compras se conectarán con sellos y beneficios cuando existan pedidos, en
 * fases siguientes).
 */
@Injectable()
export class BusinessModulesService {
  constructor(private readonly prisma: PrismaService) {}

  async view(businessId: string) {
    const [settings, reward, store] = await Promise.all([
      this.prisma.retentionSettings.findUnique({
        where: { businessId },
        select: { benefitsEnabled: true, rewardGoalsEnabled: true },
      }),
      this.prisma.retentionIncentiveDefinition.findFirst({
        where: { businessId, rewardGoalEligible: true, active: true },
        select: { id: true },
      }),
      this.prisma.commerceStore.findUnique({
        where: { businessId },
        select: { status: true },
      }),
    ]);
    const commerceStatus = store?.status ?? CommerceStatus.DISABLED;
    return {
      benefits: { enabled: settings?.benefitsEnabled ?? false },
      pass: {
        enabled: Boolean(settings?.rewardGoalsEnabled && reward),
      },
      commerce: {
        enabled: isModuleEnabled(commerceStatus),
        status: commerceStatus,
      },
    };
  }
}
