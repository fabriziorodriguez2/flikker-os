"use client";

import { commerceRequest } from "../configurar/setup-api";
import { readApiError } from "../commerce-view";
import type { MediaItem } from "./catalog-format";

export { commerceRequest };

export const CATALOG = "/catalog";

interface UploadGrant {
  mediaId: string;
  upload: { url: string; method: "PUT"; headers: Record<string, string> };
}

/**
 * Sube una foto con el flujo de C2.1: permiso firmado → PUT directo al
 * almacenamiento (nunca pasa por el panel) → el backend la revisa y procesa.
 * Devuelve la foto procesada (o el motivo del rechazo).
 */
export async function uploadPhoto(file: File): Promise<MediaItem> {
  const grant = await commerceRequest<UploadGrant>("/media/uploads", {
    method: "POST",
    body: { contentType: file.type, sizeBytes: file.size },
  });
  const put = await fetch(grant.upload.url, {
    method: "PUT",
    headers: grant.upload.headers,
    body: file,
  });
  if (!put.ok) throw new Error("No pudimos subir la foto. Probá de nuevo.");
  const done = await commerceRequest<MediaItem>(`/media/${grant.mediaId}/complete`, { method: "POST" });
  if (done.status === "REJECTED") throw new Error(done.rejectionReason ?? "La foto no se pudo usar.");
  return done;
}

export function attachPhoto(mediaId: string, productId: string) {
  return commerceRequest<MediaItem>(`/media/${mediaId}/attach`, {
    method: "POST",
    body: { ownerType: "PRODUCT", ownerId: productId },
  });
}

export function removePhoto(mediaId: string) {
  return commerceRequest(`/media/${mediaId}`, { method: "DELETE" });
}

export function reorderPhotos(productId: string, mediaIds: string[]) {
  return commerceRequest<MediaItem[]>("/media/reorder", {
    method: "POST",
    body: { ownerType: "PRODUCT", ownerId: productId, mediaIds },
  });
}

export async function maxUploadBytes(): Promise<number> {
  try {
    const usage = await commerceRequest<{ maxUploadBytes: number }>("/media/usage");
    return usage.maxUploadBytes;
  } catch {
    return 10 * 1024 * 1024;
  }
}

export { readApiError };
