import { Clock, Store as StoreIcon, Truck } from "lucide-react";
import { brandSrc } from "../../contract";
import { deliveryFromLabel } from "../../format";
import type { HomeProps } from "../types";
import CatalogBrowser from "./catalog-browser";
import StoreInfo, { OpenBadge } from "./store-info";
import StoreShell, { StoreLogo } from "./store-shell";

function Cover({ src, name }: { src: string | null; name: string }) {
  return (
    <div className="relative overflow-hidden rounded-[26px] sm:rounded-[32px]">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- portada del comercio (asset con caché o data URI en la vista previa).
        <img
          src={src}
          alt={`Portada de ${name}`}
          fetchPriority="high"
          className="aspect-[16/10] w-full object-cover sm:aspect-[21/8]"
        />
      ) : (
        // Sin portada: un fondo con los colores del comercio, sin inventar fotos.
        <div
          aria-hidden="true"
          className="sf-cover-fallback aspect-[16/7] w-full sm:aspect-[21/6]"
        />
      )}
    </div>
  );
}

function EmptyCatalog({ name, preview }: { name: string; preview: boolean }) {
  return (
    <section className="mx-auto mt-12 max-w-[1200px] px-4 sm:px-6">
      <div className="rounded-[28px] border border-dashed border-black/[0.12] bg-white px-6 py-16 text-center">
        <p className="font-[family-name:var(--sf-font-display)] text-[24px] font-semibold tracking-[-0.01em]">
          {preview ? "Tu catálogo todavía está vacío" : "Muy pronto, nuevos productos"}
        </p>
        <p className="mx-auto mt-2 max-w-[44ch] text-[14.5px] leading-relaxed text-[#6b645c]">
          {preview
            ? "Cuando pongas productos a la venta desde el panel, van a aparecer acá con sus fotos y precios."
            : `${name} está preparando su tienda online. Mientras tanto, podés ver sus horarios y cómo contactarlos.`}
        </p>
      </div>
    </section>
  );
}

/** Página principal de la tienda estándar. */
export default function StoreHome({ data, links }: HomeProps) {
  const { store } = data;
  const cover = brandSrc(links, "cover", store.cover);
  const deliveryFrom = deliveryFromLabel(store);
  const chips: { icon: React.ReactNode; text: string }[] = [];
  if (store.fulfillment.pickup) chips.push({ icon: <StoreIcon className="h-3.5 w-3.5" />, text: "Retiro en el local" });
  if (store.fulfillment.delivery)
    chips.push({ icon: <Truck className="h-3.5 w-3.5" />, text: deliveryFrom ?? "Envío a domicilio" });
  if (store.fulfillment.prepTimeMinutes)
    chips.push({ icon: <Clock className="h-3.5 w-3.5" />, text: `Listo en ~${store.fulfillment.prepTimeMinutes} min` });

  return (
    <StoreShell store={store} links={links} preview={data.preview} aside={<OpenBadge store={store} />}>
      <div className="mx-auto max-w-[1200px] px-4 pt-4 sm:px-6 sm:pt-6">
        <Cover src={cover} name={store.name} />
        <div className="relative -mt-10 flex flex-col gap-5 px-1 sm:-mt-14 sm:px-4">
          <StoreLogo
            store={store}
            links={links}
            size={88}
            className="shadow-[0_10px_30px_-12px_rgba(0,0,0,0.35)] ring-4 ring-[#fbfaf8] sm:h-[104px] sm:w-[104px]"
          />
          <div className="min-w-0">
            <h1 className="font-[family-name:var(--sf-font-display)] text-[clamp(2rem,6vw,3.4rem)] font-semibold leading-[1.02] tracking-[-0.03em] [text-wrap:balance]">
              {store.name}
            </h1>
            {store.description ? (
              <p className="mt-3 max-w-[60ch] text-[15.5px] leading-relaxed text-[#5e574f] sm:text-[16.5px]">
                {store.description}
              </p>
            ) : null}
            {chips.length ? (
              <ul className="mt-5 flex flex-wrap gap-2" aria-label="Modalidades">
                {chips.map((c) => (
                  <li
                    key={c.text}
                    className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[13px] font-medium text-[#3b352e] ring-1 ring-black/[0.07]"
                  >
                    <span aria-hidden="true" className="text-[var(--sf-accent-ink)]">
                      {c.icon}
                    </span>
                    {c.text}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </div>

      {data.products.length ? (
        <CatalogBrowser categories={data.categories} products={data.products} links={links} />
      ) : (
        <EmptyCatalog name={store.name} preview={data.mode === "preview"} />
      )}

      <StoreInfo store={store} />
    </StoreShell>
  );
}
