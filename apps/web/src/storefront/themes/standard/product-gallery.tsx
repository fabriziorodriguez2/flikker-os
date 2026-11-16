"use client";

import { useRef, useState } from "react";
import type { StoreImage } from "../../contract";
import StoreImg from "./store-image";

/**
 * Galería: en el celular se desliza (scroll-snap, sin librerías); en
 * escritorio, foto grande con miniaturas. Sin fotos, un fondo con el color
 * del comercio (nunca una foto inventada).
 */
export default function ProductGallery({ images, name }: { images: StoreImage[]; name: string }) {
  const [active, setActive] = useState(0);
  const track = useRef<HTMLDivElement>(null);

  if (images.length === 0) {
    return (
      <div
        aria-hidden="true"
        className="flex aspect-square w-full items-center justify-center rounded-[28px] bg-[var(--sf-accent-soft)] font-[family-name:var(--sf-font-display)] text-[96px] font-semibold text-[var(--sf-accent-ink)] opacity-50"
      >
        {name.trim().charAt(0).toUpperCase()}
      </div>
    );
  }

  const go = (index: number) => {
    setActive(index);
    const el = track.current;
    if (el) el.scrollTo({ left: el.clientWidth * index, behavior: "smooth" });
  };

  return (
    <div className="min-w-0">
      <div
        ref={track}
        onScroll={(e) => {
          const el = e.currentTarget;
          const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
          if (i !== active) setActive(i);
        }}
        className="sf-scroll flex snap-x snap-mandatory overflow-x-auto rounded-[28px] bg-[var(--sf-accent-soft)]"
        aria-label={`Fotos de ${name}`}
        role="region"
        tabIndex={0}
      >
        {images.map((img, i) => (
          <div key={img.id} className="aspect-square w-full shrink-0 snap-center">
            <StoreImg
              image={img}
              alt={img.alt ?? (images.length > 1 ? `${name}, foto ${i + 1} de ${images.length}` : name)}
              sizes="(min-width: 1024px) 600px, 100vw"
              eager={i === 0}
              className="h-full w-full object-cover"
            />
          </div>
        ))}
      </div>
      {images.length > 1 ? (
        <div className="mt-3 flex items-center gap-2" role="group" aria-label="Elegir foto">
          {images.map((img, i) => (
            <button
              key={img.id}
              type="button"
              onClick={() => go(i)}
              aria-label={`Ver foto ${i + 1}`}
              aria-current={i === active ? "true" : undefined}
              className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-[14px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 ${
                i === active ? "ring-2 ring-[var(--sf-accent)] ring-offset-2 ring-offset-[#fbfaf8]" : "opacity-70 hover:opacity-100"
              }`}
            >
              {img.thumbUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- miniatura ya generada (200 px).
                <img src={img.thumbUrl} alt="" width={64} height={64} loading="lazy" className="h-full w-full object-cover" />
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
