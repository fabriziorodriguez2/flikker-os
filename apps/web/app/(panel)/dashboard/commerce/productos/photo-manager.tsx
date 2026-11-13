"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImagePlus, LoaderCircle, Star, Trash2, TriangleAlert } from "lucide-react";
import { attachPhoto, removePhoto, reorderPhotos, uploadPhoto } from "../_catalogo/catalog-api";
import { ACCEPTED_IMAGE_TYPES, moveItem, photoProblem, type MediaItem } from "../_catalogo/catalog-format";

export interface PhotoItem {
  key: string;
  state: "uploading" | "ready" | "error";
  mediaId?: string;
  preview: string;
  error?: string;
}

function fromMedia(m: MediaItem): PhotoItem {
  return { key: m.id, state: "ready", mediaId: m.id, preview: m.urls?.sm ?? m.urls?.thumb ?? "" };
}

/**
 * Fotos del producto: arrastrar o elegir archivos, ordenar (arrastrando o
 * con las flechas, también desde el teclado), elegir la principal (la
 * primera) y borrar. Sin `productId` (producto nuevo) las fotos se suben y
 * se asocian recién al guardar.
 */
export default function PhotoManager({
  productId,
  initial,
  maxPhotos,
  maxBytes,
  onReadyChange,
  onError,
  onAskRemove,
}: {
  productId: string | null;
  initial: MediaItem[];
  maxPhotos: number;
  maxBytes: number;
  /** Fotos listas en orden, y la vista previa de la principal. */
  onReadyChange?: (mediaIds: string[], primaryPreview: string | null) => void;
  onError: (message: string) => void;
  onAskRemove: (run: () => Promise<void>) => void;
}) {
  const [items, setItems] = useState<PhotoItem[]>(() => initial.filter((m) => m.status === "READY").map(fromMedia));
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [announce, setAnnounce] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const readyIds = items.filter((i) => i.state === "ready" && i.mediaId).map((i) => i.mediaId!);
  const readyKey = readyIds.join(",");
  const primaryPreview = items.find((i) => i.state === "ready")?.preview ?? null;

  useEffect(() => {
    onReadyChange?.(readyKey ? readyKey.split(",") : [], primaryPreview);
  }, [readyKey, primaryPreview, onReadyChange]);

  function update(key: string, patch: Partial<PhotoItem>) {
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  }

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files);
    const free = maxPhotos - items.filter((i) => i.state !== "error").length;
    if (free <= 0) {
      onError(`Cada producto admite hasta ${maxPhotos} fotos.`);
      return;
    }
    if (list.length > free) onError(`Solo se agregan ${free} más (máximo ${maxPhotos}).`);
    for (const file of list.slice(0, free)) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const problem = photoProblem(file, maxBytes);
      const preview = URL.createObjectURL(file);
      if (problem) {
        setItems((current) => [...current, { key, state: "error", preview, error: problem }]);
        continue;
      }
      setItems((current) => [...current, { key, state: "uploading", preview }]);
      try {
        const media = await uploadPhoto(file);
        if (productId) await attachPhoto(media.id, productId);
        update(key, { state: "ready", mediaId: media.id });
        setAnnounce("Foto agregada.");
      } catch (caught) {
        update(key, {
          state: "error",
          error: caught instanceof Error ? caught.message : "No se pudo subir.",
        });
      }
    }
  }

  async function persistOrder(next: PhotoItem[], previous: PhotoItem[]) {
    setItems(next);
    if (!productId) return;
    const ids = next.filter((i) => i.state === "ready" && i.mediaId).map((i) => i.mediaId!);
    try {
      await reorderPhotos(productId, ids);
    } catch (caught) {
      setItems(previous);
      onError(caught instanceof Error ? caught.message : "No se pudo guardar el orden.");
    }
  }

  function move(index: number, to: number) {
    const next = moveItem(items, index, to);
    if (next === items) return;
    void persistOrder(next, items);
    setAnnounce(to === 0 ? "Ahora es la foto principal." : `Foto movida al lugar ${to + 1}.`);
  }

  function remove(item: PhotoItem) {
    const drop = () => setItems((list) => list.filter((i) => i.key !== item.key));
    if (!item.mediaId) {
      drop();
      return;
    }
    const run = async () => {
      await removePhoto(item.mediaId!);
      drop();
      setAnnounce("Foto borrada.");
    };
    if (productId) onAskRemove(run);
    else void run().catch(() => drop());
  }

  const full = items.filter((i) => i.state !== "error").length >= maxPhotos;

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Fotos</h2>
        <span className="text-xs text-[color:var(--panel-text-muted)]">
          {readyIds.length}/{maxPhotos} · la primera es la principal
        </span>
      </div>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>

      <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
        {items.map((item, index) => (
          <li
            key={item.key}
            draggable={item.state === "ready"}
            onDragStart={() => setDragKey(item.key)}
            onDragEnd={() => setDragKey(null)}
            onDragOver={(e) => {
              if (dragKey) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!dragKey) return;
              const from = items.findIndex((i) => i.key === dragKey);
              setDragKey(null);
              move(from, index);
            }}
            className={`group relative aspect-square overflow-hidden rounded-[10px] border bg-[color:var(--panel-surface-muted)] ${
              index === 0 && item.state === "ready"
                ? "border-[color:var(--panel-accent)] ring-1 ring-[color:var(--panel-accent)]"
                : "border-[color:var(--panel-border)]"
            } ${dragKey === item.key ? "opacity-40" : ""}`}
          >
            {item.preview ? (
              // eslint-disable-next-line @next/next/no-img-element -- vista previa local o URL firmada
              <img src={item.preview} alt={`Foto ${index + 1}`} className="h-full w-full object-cover" />
            ) : null}
            {item.state === "uploading" ? (
              <span className="absolute inset-0 flex items-center justify-center bg-[color:var(--panel-surface)]/70">
                <LoaderCircle className="h-5 w-5 animate-spin text-[color:var(--panel-accent)]" aria-label="Subiendo" />
              </span>
            ) : null}
            {item.state === "error" ? (
              <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[color:var(--panel-surface)]/90 p-2 text-center text-[11px] leading-4 text-[color:var(--panel-danger-text)]">
                <TriangleAlert className="h-4 w-4" aria-hidden="true" />
                {item.error}
              </span>
            ) : null}
            {index === 0 && item.state === "ready" ? (
              <span className="absolute left-1 top-1 rounded-full bg-[color:var(--panel-accent)] px-2 py-0.5 text-[10px] font-semibold text-white">
                Principal
              </span>
            ) : null}
            <div className="absolute inset-x-0 bottom-0 flex justify-between bg-gradient-to-t from-black/60 to-transparent p-1">
              {item.state === "ready" ? (
                <span className="flex gap-0.5">
                  <IconButton label="Mover antes" disabled={index === 0} onClick={() => move(index, index - 1)}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </IconButton>
                  <IconButton
                    label="Mover después"
                    disabled={index === items.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </IconButton>
                  {index > 0 ? (
                    <IconButton label="Hacer principal" onClick={() => move(index, 0)}>
                      <Star className="h-3.5 w-3.5" />
                    </IconButton>
                  ) : null}
                </span>
              ) : (
                <span />
              )}
              {item.state !== "uploading" ? (
                <IconButton label="Borrar foto" onClick={() => remove(item)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>
              ) : null}
            </div>
          </li>
        ))}

        {!full ? (
          <li>
            <button
              type="button"
              onClick={() => input.current?.click()}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("Files")) {
                  e.preventDefault();
                  setDropActive(true);
                }
              }}
              onDragLeave={() => setDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDropActive(false);
                if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
              }}
              className={`flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-[10px] border-2 border-dashed text-center text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                dropActive
                  ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]"
                  : "border-[color:var(--panel-border-strong)] text-[color:var(--panel-text-muted)] hover:border-[color:var(--panel-accent)] hover:text-[color:var(--panel-accent)]"
              }`}
            >
              <ImagePlus className="h-5 w-5" aria-hidden="true" />
              <span>
                Agregar fotos
                <span className="hidden font-normal sm:block">o arrastralas acá</span>
              </span>
            </button>
          </li>
        ) : null}
      </ul>
      <input
        ref={input}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(",")}
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void addFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <p className="mt-2 text-xs text-[color:var(--panel-text-muted)]">
        JPG, PNG o WebP de hasta {Math.round(maxBytes / 1024 / 1024)} MB. Les sacamos la ubicación y otros datos
        ocultos antes de guardarlas.
      </p>
    </div>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-30"
    >
      {children}
    </button>
  );
}
