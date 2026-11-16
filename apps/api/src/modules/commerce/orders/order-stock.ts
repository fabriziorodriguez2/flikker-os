import { Prisma } from '@prisma/client';

/**
 * C3.3 — Stock de los pedidos (docs/commerce-c3-design.md §5).
 *
 * - Solo se controla lo que tiene `trackStock`: un producto sin control no
 *   inventa unidades (no se reserva nada).
 * - Producto con variantes → stock de la variante; sin variantes → del producto.
 * - La demanda se SUMA por artículo: dos líneas del mismo café con
 *   adicionales distintos consumen el mismo stock.
 * - Descuento con escritura condicional atómica (`stock_quantity >= q`): dos
 *   compradores nunca se llevan la última unidad. Los artículos se bloquean
 *   siempre en el mismo orden para que dos pedidos no se traben entre sí.
 * - Liberación exactamente una vez: primero se marca la reserva (condicional
 *   por estado) y SOLO si esa escritura cambió una fila se devuelve el stock.
 */

export interface StockLine {
  productId: string;
  variantId: string | null;
  quantity: number;
}

export interface StockItem {
  /** `p:{productId}` o `v:{variantId}`. */
  key: string;
  productId: string;
  variantId: string | null;
  quantity: number;
}

export interface TrackingInfo {
  product: { id: string; hasVariants: boolean; trackStock: boolean };
  variant: { id: string; trackStock: boolean } | null;
}

/** Demanda total por artículo con stock controlado, en orden estable. */
export function stockDemand(lines: (StockLine & TrackingInfo)[]): StockItem[] {
  const demand = new Map<string, StockItem>();
  for (const line of lines) {
    let key: string | null = null;
    if (line.product.hasVariants) {
      if (line.variant?.trackStock) key = `v:${line.variant.id}`;
    } else if (line.product.trackStock) {
      key = `p:${line.product.id}`;
    }
    if (!key) continue;
    const item = demand.get(key) ?? {
      key,
      productId: line.productId,
      variantId: key.startsWith('v:') ? line.variantId : null,
      quantity: 0,
    };
    item.quantity += line.quantity;
    demand.set(key, item);
  }
  return [...demand.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Descuenta una unidad de demanda. Devuelve false si no alcanza (o si el
 * artículo dejó de controlar stock entre la lectura y la escritura, en cuyo
 * caso no se descuenta nada y tampoco es error: devuelve 'untracked').
 */
export async function decrementStock(
  tx: Prisma.TransactionClient,
  storeId: string,
  item: StockItem,
): Promise<'ok' | 'insufficient' | 'untracked'> {
  const updated = item.variantId
    ? await tx.$executeRaw`
        UPDATE commerce_product_variants
           SET stock_quantity = stock_quantity - ${item.quantity}, version = version + 1, updated_at = now()
         WHERE id = ${item.variantId} AND store_id = ${storeId}
           AND track_stock AND stock_quantity >= ${item.quantity}`
    : await tx.$executeRaw`
        UPDATE commerce_products
           SET stock_quantity = stock_quantity - ${item.quantity}, version = version + 1, updated_at = now()
         WHERE id = ${item.productId} AND store_id = ${storeId}
           AND track_stock AND stock_quantity >= ${item.quantity}`;
  if (updated === 1) return 'ok';
  const rows = item.variantId
    ? await tx.$queryRaw<{ track_stock: boolean }[]>`
        SELECT track_stock FROM commerce_product_variants WHERE id = ${item.variantId}`
    : await tx.$queryRaw<{ track_stock: boolean }[]>`
        SELECT track_stock FROM commerce_products WHERE id = ${item.productId}`;
  return rows[0]?.track_stock ? 'insufficient' : 'untracked';
}

export type ReleaseReason = 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'RECONCILED';

/**
 * Devuelve al stock las reservas del pedido que sigan en alguno de los
 * estados indicados. Exactamente una vez: la reserva pasa a RELEASED con
 * una escritura condicional y el stock se suma solo por las filas que esta
 * llamada cambió. Un reintento, un job doble o una cancelación simultánea
 * con un vencimiento no devuelven dos veces.
 */
export async function releaseReservations(
  tx: Prisma.TransactionClient,
  orderId: string,
  reason: ReleaseReason,
  fromStatuses: ('ACTIVE' | 'CONSUMED')[] = ['ACTIVE'],
  at = new Date(),
): Promise<{ released: number; units: number }> {
  const statuses = Prisma.join(
    fromStatuses.map((s) => Prisma.sql`${s}::"CommerceReservationStatus"`),
  );
  const rows = await tx.$queryRaw<
    {
      id: string;
      product_id: string;
      variant_id: string | null;
      quantity: number;
    }[]
  >`
    UPDATE commerce_stock_reservations
       SET status = 'RELEASED', released_at = ${at}, release_reason = ${reason}, updated_at = ${at}
     WHERE order_id = ${orderId} AND status IN (${statuses})
     RETURNING id, product_id, variant_id, quantity`;
  let units = 0;
  for (const r of [...rows].sort((a, b) =>
    (a.variant_id ?? a.product_id).localeCompare(b.variant_id ?? b.product_id),
  )) {
    // Si el artículo dejó de controlar stock, no se inventan unidades.
    if (r.variant_id) {
      await tx.$executeRaw`
        UPDATE commerce_product_variants
           SET stock_quantity = COALESCE(stock_quantity, 0) + ${r.quantity}, version = version + 1, updated_at = now()
         WHERE id = ${r.variant_id} AND track_stock`;
    } else {
      await tx.$executeRaw`
        UPDATE commerce_products
           SET stock_quantity = COALESCE(stock_quantity, 0) + ${r.quantity}, version = version + 1, updated_at = now()
         WHERE id = ${r.product_id} AND track_stock`;
    }
    units += r.quantity;
  }
  return { released: rows.length, units };
}

/** Al aceptar, las unidades pasan a ser del pedido (ya no vencen). */
export async function consumeReservations(
  tx: Prisma.TransactionClient,
  orderId: string,
  at = new Date(),
): Promise<number> {
  return tx.$executeRaw`
    UPDATE commerce_stock_reservations
       SET status = 'CONSUMED', consumed_at = ${at}, expires_at = NULL, updated_at = ${at}
     WHERE order_id = ${orderId} AND status = 'ACTIVE'`;
}
