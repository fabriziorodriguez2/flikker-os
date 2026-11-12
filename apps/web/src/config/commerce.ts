/**
 * Flikker Commerce — lo que se puede cambiar sin tocar las pantallas.
 *
 * Video de presentación: se reemplaza cambiando la variable de entorno (o
 * esta constante), nunca la página. Sin URL se muestra una portada, sin
 * simular un reproductor que no reproduce nada.
 *
 * Tienda de ejemplo: el link aparece solo si existe una demo navegable real.
 */
function env(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export const COMMERCE_INTRO_VIDEO = {
  src: env(process.env.NEXT_PUBLIC_COMMERCE_INTRO_VIDEO_URL),
  poster: env(process.env.NEXT_PUBLIC_COMMERCE_INTRO_VIDEO_POSTER_URL),
  /** WebVTT en español. Sin subtítulos el video igual se muestra. */
  captions: env(process.env.NEXT_PUBLIC_COMMERCE_INTRO_VIDEO_CAPTIONS_URL),
};

export const COMMERCE_DEMO_STORE_URL = env(
  process.env.NEXT_PUBLIC_COMMERCE_DEMO_STORE_URL,
);

/**
 * Dominio base de las tiendas (`mitienda.<dominio>`). Solo se muestra: la
 * validación del subdominio y su reserva viven en la API.
 */
export const COMMERCE_STORE_DOMAIN =
  env(process.env.NEXT_PUBLIC_COMMERCE_STORE_DOMAIN) ?? "flikker.uy";
