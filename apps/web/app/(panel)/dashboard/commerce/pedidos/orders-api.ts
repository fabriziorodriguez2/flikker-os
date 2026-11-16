"use client";

import { COMMERCE_API } from "../configurar/setup-api";
import type { OrderDetail, OrderSettings, OrdersList, OrderView, StaffAction } from "./orders-model";

/** Error de la API con su código (p. ej. ORDER_CHANGED) para reaccionar en pantalla. */
export class OrdersApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(`${COMMERCE_API}/orders${path}`, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
    signal: init.signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string | string[]; code?: string } | null;
    const message = Array.isArray(data?.message)
      ? data.message.join(" ")
      : data?.message ??
        (res.status === 403 ? "Tu rol no permite hacer esto." : res.status === 404 ? "Pedido no encontrado." : "No pudimos completar la acción.");
    throw new OrdersApiError(message, res.status, data?.code ?? null);
  }
  return (await res.json()) as T;
}

export function listOrders(
  params: { view: OrderView; fulfillment?: "PICKUP" | "DELIVERY" | null; q?: string; cursor?: string | null },
  signal?: AbortSignal,
) {
  const qs = new URLSearchParams({ view: params.view });
  if (params.fulfillment) qs.set("fulfillment", params.fulfillment);
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.cursor) qs.set("cursor", params.cursor);
  return request<OrdersList>(`?${qs.toString()}`, { signal });
}

export const getOrder = (id: string, signal?: AbortSignal) => request<OrderDetail>(`/${id}`, { signal });

export const actOnOrder = (id: string, body: { action: StaffAction; version: number; reason?: string | null; note?: string; restock?: boolean }) =>
  request<OrderDetail>(`/${id}/actions`, { method: "POST", body });

export const confirmCash = (id: string) => request<OrderDetail>(`/${id}/payment/cash`, { method: "POST", body: {} });

export const markRefunded = (id: string, version: number, note?: string) =>
  request<OrderDetail>(`/${id}/payment/refunded`, { method: "POST", body: { version, ...(note ? { note } : {}) } });

export const decideRequest = (
  id: string,
  requestId: string,
  body: { decision: "ACCEPT" | "DECLINE"; version: number; response?: string; legalBasis?: string | null; restock?: boolean },
) => request<OrderDetail>(`/${id}/requests/${requestId}/decision`, { method: "POST", body });

export const updateOrderSettings = (body: Partial<Pick<OrderSettings, "acceptanceTimeoutMinutes" | "attentionAlertMinutes" | "operatorsCanConfirmCash">>) =>
  request<OrderSettings>(`/settings`, { method: "PATCH", body });
