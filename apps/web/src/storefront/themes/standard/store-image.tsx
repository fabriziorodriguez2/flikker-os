import type { StoreImage } from "../../contract";

/**
 * Foto responsive: el navegador elige el tamaño ya generado al subir
 * (400/800/1600 px, WebP) según el ancho real. Sin reprocesar en Next y con
 * ancho y alto declarados para que la página no salte al cargar.
 */
export default function StoreImg({
  image,
  alt,
  sizes,
  eager = false,
  className = "",
}: {
  image: StoreImage;
  alt: string;
  sizes: string;
  eager?: boolean;
  className?: string;
}) {
  const ordered = [...image.sizes].sort((a, b) => a.width - b.width);
  const fallback = ordered[Math.min(1, ordered.length - 1)] ?? null;
  const src = fallback?.url ?? image.thumbUrl;
  if (!src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- tamaños ya generados al subir; next/image los reprocesaría.
    <img
      src={src}
      srcSet={ordered.length ? ordered.map((s) => `${s.url} ${s.width}w`).join(", ") : undefined}
      sizes={sizes}
      alt={alt}
      width={fallback?.width ?? image.width ?? undefined}
      height={fallback?.height ?? image.height ?? undefined}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : undefined}
      decoding="async"
      className={className}
    />
  );
}
