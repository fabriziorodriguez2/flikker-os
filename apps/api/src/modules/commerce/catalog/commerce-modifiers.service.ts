import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CommerceModifierGroup, CommerceModifierOption } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  CATALOG_LIMITS,
  type CatalogLimits,
  moneyString,
} from './catalog-rules';
import { modifierGroupView } from './catalog-views';
import type {
  ModifierGroupInputDto,
  UpdateModifierGroupDto,
} from './catalog.dto';
import { CommerceCatalogService } from './commerce-catalog.service';
import {
  groupConfigProblem,
  nameKey,
  quoteSelection,
  type Selection,
} from './pricing';

/** "40.00" → "40,00", como lo lee el dueño. */
const uy = (amount: string) => amount.replace('.', ',');

const CONCURRENT_EDIT =
  'Alguien más modificó esto mientras lo editabas. Recargá para ver los cambios.';

type GroupWithOptions = CommerceModifierGroup & {
  options: CommerceModifierOption[];
};

interface PreparedOption {
  id: string | null;
  name: string;
  nameKey: string;
  priceDelta: string;
  enabled: boolean;
}

export interface GroupImpact {
  /** Cambia precios, disponibilidad o reglas de elección. */
  sensitive: boolean;
  changes: string[];
  affectedProducts: { id: string; name: string; status: string }[];
  /** Hay que confirmar antes de guardar (grupo usado por 2 o más productos). */
  requiresConfirmation: boolean;
}

/**
 * Grupos de adicionales reutilizables (C2.3). Un grupo pertenece a una
 * tienda y se asocia a productos de esa misma tienda. Los IDs de grupos y
 * opciones son estables: editar no recrea opciones, y quitar una opción la
 * archiva (un pedido futuro puede referenciarla).
 */
@Injectable()
export class CommerceModifiersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CommerceCatalogService,
    @Inject(CATALOG_LIMITS) private readonly limits: CatalogLimits,
  ) {}

  async list(businessId: string, includeArchived = false) {
    const store = await this.catalog.store(businessId);
    const groups = await this.prisma.commerceModifierGroup.findMany({
      where: {
        storeId: store.id,
        businessId,
        ...(includeArchived ? {} : { archivedAt: null }),
      },
      orderBy: [
        { archivedAt: 'asc' },
        { position: 'asc' },
        { createdAt: 'asc' },
      ],
      include: {
        options: { where: { archivedAt: null }, orderBy: { position: 'asc' } },
        products: {
          include: {
            product: { select: { id: true, name: true, status: true } },
          },
        },
      },
    });
    return groups.map((g) => ({
      ...modifierGroupView(g),
      usedByCount: g.products.length,
      usedBy: g.products.map((p) => p.product),
    }));
  }

  async get(businessId: string, id: string) {
    const store = await this.catalog.store(businessId);
    const g = await this.prisma.commerceModifierGroup.findFirst({
      where: { id, businessId, storeId: store.id },
      include: {
        options: { where: { archivedAt: null }, orderBy: { position: 'asc' } },
        products: {
          include: {
            product: { select: { id: true, name: true, status: true } },
          },
        },
      },
    });
    if (!g) throw new NotFoundException('Grupo no encontrado');
    return {
      ...modifierGroupView(g),
      usedByCount: g.products.length,
      usedBy: g.products.map((p) => p.product),
    };
  }

  async create(businessId: string, userId: string, dto: ModifierGroupInputDto) {
    const store = await this.catalog.store(businessId);
    const count = await this.prisma.commerceModifierGroup.count({
      where: { storeId: store.id, archivedAt: null },
    });
    if (count >= this.limits.maxGroupsPerStore) {
      throw new ConflictException(
        `Podés tener hasta ${this.limits.maxGroupsPerStore} grupos de adicionales.`,
      );
    }
    const name = this.catalog.cleanName(dto.name, 60);
    await this.assertNameFree(store.id, nameKey(name));
    const options = this.prepareOptions(dto.options, new Map());
    this.assertConfig(dto, options.length);
    const position = await this.prisma.commerceModifierGroup.aggregate({
      where: { storeId: store.id, archivedAt: null },
      _max: { position: true },
    });
    const group = await this.prisma.commerceModifierGroup.create({
      data: {
        businessId,
        storeId: store.id,
        name,
        nameKey: nameKey(name),
        description: this.catalog.cleanText(dto.description, 300) ?? null,
        multiple: dto.multiple,
        minSelect: dto.minSelect,
        maxSelect: dto.maxSelect,
        position: (position._max.position ?? -1) + 1,
        options: {
          create: options.map((o, i) => ({
            businessId,
            name: o.name,
            nameKey: o.nameKey,
            priceDelta: o.priceDelta,
            enabled: o.enabled,
            position: i,
          })),
        },
      },
      include: { options: true },
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_MODIFIER_GROUP_CREATED',
      'CommerceModifierGroup',
      group.id,
      {
        name,
        minSelect: dto.minSelect,
        maxSelect: dto.maxSelect,
        options: options.length,
      },
    );
    return { ...modifierGroupView(group), usedByCount: 0, usedBy: [] };
  }

  /** Qué pasaría si se guarda este cambio: lo muestra el panel antes de confirmar. */
  async preview(
    businessId: string,
    id: string,
    dto: UpdateModifierGroupDto,
  ): Promise<GroupImpact> {
    const store = await this.catalog.store(businessId);
    const group = await this.requireGroup(store.id, businessId, id);
    const options = this.prepareOptions(
      dto.options,
      new Map(group.options.map((o) => [o.id, o])),
    );
    return this.impact(group, dto, options);
  }

  async update(
    businessId: string,
    userId: string,
    id: string,
    dto: UpdateModifierGroupDto,
  ) {
    const store = await this.catalog.store(businessId);
    const group = await this.requireGroup(store.id, businessId, id);
    if (group.archivedAt)
      throw new ConflictException('Restaurá el grupo para editarlo.');
    const name = this.catalog.cleanName(dto.name, 60);
    if (nameKey(name) !== group.nameKey)
      await this.assertNameFree(store.id, nameKey(name), id);
    const live = new Map(
      group.options.filter((o) => !o.archivedAt).map((o) => [o.id, o]),
    );
    const options = this.prepareOptions(dto.options, live);
    this.assertConfig(dto, options.length);
    const impact = await this.impact(group, dto, options);
    if (impact.requiresConfirmation && !dto.confirmImpact) {
      throw new ConflictException(
        `Este grupo lo usan ${impact.affectedProducts.length} productos y el cambio afecta precios, disponibilidad o reglas. Confirmá para guardarlo.`,
      );
    }

    const keep = new Set(options.filter((o) => o.id).map((o) => o.id!));
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.commerceModifierGroup.updateMany({
        where: { id, businessId, version: dto.version, archivedAt: null },
        data: {
          name,
          nameKey: nameKey(name),
          description: this.catalog.cleanText(dto.description, 300) ?? null,
          multiple: dto.multiple,
          minSelect: dto.minSelect,
          maxSelect: dto.maxSelect,
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) throw new ConflictException(CONCURRENT_EDIT);
      // Quitadas: se archivan (el ID sigue existiendo para pedidos futuros).
      await tx.commerceModifierOption.updateMany({
        where: { groupId: id, archivedAt: null, id: { notIn: [...keep] } },
        data: { archivedAt: new Date() },
      });
      for (const [position, o] of options.entries()) {
        if (o.id) {
          await tx.commerceModifierOption.update({
            where: { id: o.id },
            data: {
              name: o.name,
              nameKey: o.nameKey,
              priceDelta: o.priceDelta,
              enabled: o.enabled,
              position,
            },
          });
        } else {
          await tx.commerceModifierOption.create({
            data: {
              businessId,
              groupId: id,
              name: o.name,
              nameKey: o.nameKey,
              priceDelta: o.priceDelta,
              enabled: o.enabled,
              position,
            },
          });
        }
      }
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_MODIFIER_GROUP_UPDATED',
      'CommerceModifierGroup',
      id,
      {
        changes: impact.changes,
        affectedProducts: impact.affectedProducts.map((p) => p.id),
      },
    );
    return this.get(businessId, id);
  }

  async archive(
    businessId: string,
    userId: string,
    id: string,
    confirmImpact: boolean,
  ) {
    const store = await this.catalog.store(businessId);
    const group = await this.requireGroup(store.id, businessId, id);
    if (group.archivedAt) return this.get(businessId, id);
    const used = await this.prisma.commerceProductModifierGroup.count({
      where: { groupId: id },
    });
    if (used > 0 && !confirmImpact) {
      throw new ConflictException(
        `Este grupo lo usan ${used} productos: al archivarlo deja de ofrecerse en todos. Confirmá para seguir.`,
      );
    }
    await this.prisma.commerceModifierGroup.update({
      where: { id },
      data: { archivedAt: new Date(), version: { increment: 1 } },
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_MODIFIER_GROUP_ARCHIVED',
      'CommerceModifierGroup',
      id,
      { usedBy: used },
    );
    return this.get(businessId, id);
  }

  async restore(businessId: string, userId: string, id: string) {
    const store = await this.catalog.store(businessId);
    const group = await this.requireGroup(store.id, businessId, id);
    if (!group.archivedAt) return this.get(businessId, id);
    await this.assertNameFree(store.id, group.nameKey, id);
    await this.prisma.commerceModifierGroup.update({
      where: { id },
      data: { archivedAt: null, version: { increment: 1 } },
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_MODIFIER_GROUP_RESTORED',
      'CommerceModifierGroup',
      id,
    );
    return this.get(businessId, id);
  }

  async reorder(businessId: string, ids: string[]) {
    const store = await this.catalog.store(businessId);
    const current = await this.prisma.commerceModifierGroup.findMany({
      where: { storeId: store.id, archivedAt: null },
      select: { id: true },
    });
    this.catalog.assertSamePermutation(
      current.map((g) => g.id),
      ids,
      'grupos',
    );
    await this.prisma.$transaction(
      ids.map((id, position) =>
        this.prisma.commerceModifierGroup.update({
          where: { id },
          data: { position },
        }),
      ),
    );
    return this.list(businessId);
  }

  /** Grupos de un producto, en orden. Solo grupos de la misma tienda. */
  async setProductGroups(
    businessId: string,
    userId: string,
    productId: string,
    version: number,
    groupIds: string[],
  ) {
    const store = await this.catalog.store(businessId);
    const product = await this.catalog.requireProduct(
      store.id,
      businessId,
      productId,
    );
    if (product.archivedAt)
      throw new ConflictException('Restaurá el producto para editarlo.');
    if (new Set(groupIds).size !== groupIds.length)
      throw new BadRequestException('Un grupo está repetido.');
    if (groupIds.length > this.limits.maxGroupsPerProduct) {
      throw new ConflictException(
        `Cada producto admite hasta ${this.limits.maxGroupsPerProduct} grupos.`,
      );
    }
    const [groups, current] = await Promise.all([
      this.prisma.commerceModifierGroup.findMany({
        where: { id: { in: groupIds }, businessId, storeId: store.id },
        select: { id: true, archivedAt: true },
      }),
      this.prisma.commerceProductModifierGroup.findMany({
        where: { productId },
        select: { groupId: true },
      }),
    ]);
    if (groups.length !== groupIds.length)
      throw new NotFoundException('Grupo no encontrado');
    const already = new Set(current.map((c) => c.groupId));
    if (groups.some((g) => g.archivedAt && !already.has(g.id))) {
      throw new ConflictException(
        'Ese grupo está archivado: restauralo para usarlo.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const bumped = await tx.commerceProduct.updateMany({
        where: { id: productId, businessId, version, archivedAt: null },
        data: { version: { increment: 1 }, updatedById: userId },
      });
      if (bumped.count === 0) throw new ConflictException(CONCURRENT_EDIT);
      await tx.commerceProductModifierGroup.deleteMany({
        where: { productId },
      });
      if (groupIds.length) {
        await tx.commerceProductModifierGroup.createMany({
          data: groupIds.map((groupId, position) => ({
            productId,
            groupId,
            businessId,
            position,
          })),
        });
      }
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_MODIFIER_GROUPS_SET',
      'CommerceProduct',
      productId,
      {
        groupIds,
      },
    );
    return this.catalog.getProduct(businessId, productId);
  }

  /**
   * Precio de una selección, calculado en el backend con el catálogo actual.
   * El resultado trae `snapshot`: lo que C3 va a guardar en cada pedido.
   */
  async quote(businessId: string, productId: string, selection: Selection) {
    const store = await this.catalog.store(businessId);
    const product = await this.catalog.requireProduct(
      store.id,
      businessId,
      productId,
    );
    const [variants, attachments] = await Promise.all([
      this.prisma.commerceProductVariant.findMany({
        where: { productId, businessId },
        orderBy: { position: 'asc' },
      }),
      this.prisma.commerceProductModifierGroup.findMany({
        where: { productId, businessId },
        orderBy: { position: 'asc' },
        include: {
          group: { include: { options: { orderBy: { position: 'asc' } } } },
        },
      }),
    ]);
    return quoteSelection(
      product,
      variants,
      attachments.map((a) => a.group),
      selection,
    );
  }

  // ── Helpers ──

  private async requireGroup(
    storeId: string,
    businessId: string,
    id: string,
  ): Promise<GroupWithOptions> {
    const g = await this.prisma.commerceModifierGroup.findFirst({
      where: { id, businessId, storeId },
      include: { options: { orderBy: { position: 'asc' } } },
    });
    if (!g) throw new NotFoundException('Grupo no encontrado');
    return g;
  }

  private async assertNameFree(
    storeId: string,
    key: string,
    exceptId?: string,
  ) {
    const taken = await this.prisma.commerceModifierGroup.findFirst({
      where: {
        storeId,
        nameKey: key,
        archivedAt: null,
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException(
        'Ya tenés un grupo con ese nombre: usá ese mismo en este producto.',
      );
    }
  }

  private assertConfig(
    dto: { multiple: boolean; minSelect: number; maxSelect: number },
    optionCount: number,
  ) {
    if (optionCount > this.limits.maxOptionsPerGroup) {
      throw new BadRequestException(
        `Cada grupo admite hasta ${this.limits.maxOptionsPerGroup} opciones.`,
      );
    }
    const problem = groupConfigProblem({ ...dto, optionCount });
    if (problem) throw new BadRequestException(problem);
  }

  /** Valida opciones: nombres únicos en el grupo, precio exacto >= 0, ids propios del grupo. */
  private prepareOptions(
    input: {
      id?: string;
      name: string;
      priceDelta: string;
      enabled?: boolean;
    }[],
    existing: Map<string, CommerceModifierOption>,
  ): PreparedOption[] {
    const out = input.map((o) => {
      if (o.id && !existing.has(o.id))
        throw new NotFoundException('Opción no encontrada en este grupo');
      const name = this.catalog.cleanName(o.name, 60);
      return {
        id: o.id ?? null,
        name,
        nameKey: nameKey(name),
        priceDelta: this.catalog.requireMoney(
          o.priceDelta,
          'El precio adicional',
        ),
        enabled: o.enabled ?? true,
      };
    });
    const keys = out.map((o) => o.nameKey);
    if (new Set(keys).size !== keys.length)
      throw new BadRequestException('Hay dos opciones con el mismo nombre.');
    const ids = out.filter((o) => o.id).map((o) => o.id);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException('Una opción está repetida.');
    return out;
  }

  private async impact(
    group: GroupWithOptions,
    dto: { multiple: boolean; minSelect: number; maxSelect: number },
    next: PreparedOption[],
  ): Promise<GroupImpact> {
    const changes: string[] = [];
    if (
      dto.minSelect !== group.minSelect ||
      dto.maxSelect !== group.maxSelect ||
      dto.multiple !== group.multiple
    ) {
      changes.push('Cambian las reglas de elección.');
    }
    const live = group.options.filter((o) => !o.archivedAt);
    const byId = new Map(live.map((o) => [o.id, o]));
    for (const o of next) {
      if (!o.id) {
        changes.push(`Nueva opción "${o.name}".`);
        continue;
      }
      const before = byId.get(o.id)!;
      if (moneyString(before.priceDelta) !== o.priceDelta) {
        changes.push(
          `"${o.name}" pasa de ${uy(moneyString(before.priceDelta)!)} a ${uy(o.priceDelta)}.`,
        );
      }
      if (before.enabled !== o.enabled)
        changes.push(
          `"${o.name}" ${o.enabled ? 'vuelve a ofrecerse' : 'deja de ofrecerse'}.`,
        );
    }
    const kept = new Set(next.map((o) => o.id));
    for (const o of live)
      if (!kept.has(o.id)) changes.push(`Se quita "${o.name}".`);

    const products = await this.prisma.commerceProductModifierGroup.findMany({
      where: { groupId: group.id },
      include: { product: { select: { id: true, name: true, status: true } } },
      orderBy: { position: 'asc' },
    });
    const affectedProducts = products.map((p) => p.product);
    const sensitive = changes.length > 0;
    return {
      sensitive,
      changes,
      affectedProducts,
      requiresConfirmation: sensitive && affectedProducts.length > 1,
    };
  }
}
