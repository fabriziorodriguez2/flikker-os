import type { ReactNode } from "react";
import { Clock, Store as StoreIcon, Truck } from "lucide-react";
import { brandSrc, type StorefrontData, type StorefrontLinks } from "../../contract";
import type { ThemeSettings } from "../../design";
import { deliveryFromLabel } from "../../format";
import type { HomeProps } from "../types";
import CatalogBrowser from "./catalog-browser";
import ProductCard from "./product-card";
import StoreInfo, { OpenBadge } from "./store-info";
import StoreShell, { StoreLogo } from "./store-shell";

/** Foto de portada o, si no hay, los colores del comercio (nunca una foto inventada). */
export function CoverImage({ src, name, className }: { src: string | null; name: string; className: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- portada del comercio (asset con caché o data URI en la vista previa).
    <img src={src} alt={`Portada de ${name}`} fetchPriority="high" className={`w-full object-cover ${className}`} />
  ) : (
    <div aria-hidden="true" className={`sf-cover-fallback w-full ${className}`} />
  );
}

function Chips({ data }: { data: StorefrontData }) {
  const { store } = data;
  const deliveryFrom = deliveryFromLabel(store);
  const chips: { icon: ReactNode; text: string }[] = [];
  if (store.fulfillment.pickup) chips.push({ icon: <StoreIcon className="h-3.5 w-3.5" />, text: "Retiro en el local" });
  if (store.fulfillment.delivery) chips.push({ icon: <Truck className="h-3.5 w-3.5" />, text: deliveryFrom ?? "Envío a domicilio" });
  if (store.fulfillment.prepTimeMinutes)
    chips.push({ icon: <Clock className="h-3.5 w-3.5" />, text: `Listo en ~${store.fulfillment.prepTimeMinutes} min` });
  if (!chips.length) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Modalidades">
      {chips.map((c) => (
        <li
          key={c.text}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--sf-surface)] px-3 py-1.5 text-[13px] font-medium text-[#3b352e] ring-1 ring-black/[0.07]"
        >
          <span aria-hidden="true" className="text-[var(--sf-accent-ink)]">
            {c.icon}
          </span>
          {c.text}
        </li>
      ))}
    </ul>
  );
}

/** Nombre, descripción y modalidades (siempre visibles: el nombre y cómo se compra no se ocultan). */
function Intro({ data, center, showAbout }: { data: StorefrontData; center: boolean; showAbout: boolean }) {
  const { store } = data;
  return (
    <div className={`min-w-0 ${center ? "flex flex-col items-center text-center" : ""}`}>
      <h1 className="sf-display text-[clamp(2rem,6vw,3.4rem)] font-semibold leading-[1.04] tracking-[-0.03em] [text-wrap:balance]">
        {store.name}
      </h1>
      {showAbout && store.description ? (
        <p className="mt-3 max-w-[60ch] text-[15.5px] leading-relaxed text-[#5e574f] sm:text-[16.5px]">{store.description}</p>
      ) : null}
      <div className={`mt-5 ${center ? "flex justify-center" : ""}`}>
        <Chips data={data} />
      </div>
    </div>
  );
}

/** Portada en tres composiciones preparadas; si se oculta, queda un encabezado sobrio. */
export function Hero({ data, links, settings }: { data: StorefrontData; links: StorefrontLinks; settings: ThemeSettings }) {
  const { store } = data;
  const cover = brandSrc(links, "cover", store.cover);
  const center = settings.hero.align === "center";
  const showAbout = settings.sections.about;
  const logoRing = "shadow-[0_10px_30px_-12px_rgba(0,0,0,0.35)] ring-4 ring-[var(--sf-bg)]";

  if (!settings.sections.hero || settings.hero.layout === "minimal") {
    return (
      <div className={`mx-auto max-w-[1200px] px-4 pt-10 sm:px-6 sm:pt-14 ${center ? "flex flex-col items-center" : ""}`}>
        <StoreLogo store={store} links={links} size={72} className="mb-5" />
        <Intro data={data} center={center} showAbout={showAbout} />
      </div>
    );
  }

  if (settings.hero.layout === "split") {
    return (
      <div className="mx-auto grid max-w-[1200px] items-center gap-6 px-4 pt-6 sm:px-6 md:grid-cols-2 md:gap-12 md:pt-10">
        <div className={`order-2 min-w-0 md:order-1 ${center ? "flex flex-col items-center" : ""}`}>
          <StoreLogo store={store} links={links} size={64} className="mb-5" />
          <Intro data={data} center={center} showAbout={showAbout} />
        </div>
        <div className="order-1 overflow-hidden rounded-[28px] md:order-2">
          <CoverImage src={cover} name={store.name} className="aspect-[4/3] md:aspect-[5/4]" />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 pt-4 sm:px-6 sm:pt-6">
      <div className="overflow-hidden rounded-[26px] sm:rounded-[32px]">
        <CoverImage src={cover} name={store.name} className={cover ? "aspect-[16/10] sm:aspect-[21/8]" : "aspect-[16/7] sm:aspect-[21/6]"} />
      </div>
      <div className={`relative -mt-10 flex flex-col gap-5 px-1 sm:-mt-14 sm:px-4 ${center ? "items-center" : ""}`}>
        <StoreLogo store={store} links={links} size={88} className={`${logoRing} sm:h-[104px] sm:w-[104px]`} />
        <Intro data={data} center={center} showAbout={showAbout} />
      </div>
    </div>
  );
}

/** Destacados: solo los que eligió el comercio, en su orden. Sin destacados, no hay sección. */
export function Featured({ data, links, settings }: { data: StorefrontData; links: StorefrontLinks; settings: ThemeSettings }) {
  if (!settings.sections.featured || data.featured.length === 0) return null;
  return (
    <section aria-labelledby="destacados" className="mx-auto mt-12 max-w-[1200px] px-4 sm:px-6">
      <h2 id="destacados" className="sf-display text-[24px] font-semibold tracking-[-0.02em] sm:text-[28px]">
        Destacados
      </h2>
      <ul className="sf-scroll -mx-4 mt-5 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-3 sm:gap-5 sm:overflow-visible sm:px-0 lg:grid-cols-4">
        {data.featured.map((p, i) => (
          <ProductCard
            key={p.id}
            product={p}
            links={links}
            eager={i < 2}
            cardStyle={settings.cards}
            itemClassName="w-[70%] shrink-0 snap-start sm:w-auto"
          />
        ))}
      </ul>
    </section>
  );
}

export function EmptyCatalog({ name, preview }: { name: string; preview: boolean }) {
  return (
    <section className="mx-auto mt-12 max-w-[1200px] px-4 sm:px-6">
      <div className="rounded-[28px] border border-dashed border-black/[0.12] bg-[var(--sf-surface)] px-6 py-16 text-center">
        <p className="sf-display text-[24px] font-semibold tracking-[-0.01em]">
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
  const { store, design } = data;
  const settings = design.settings;
  return (
    <StoreShell store={store} design={design} links={links} preview={data.preview} ordering={data.ordering} aside={<OpenBadge store={store} />}>
      <Hero data={data} links={links} settings={settings} />
      <Featured data={data} links={links} settings={settings} />
      {data.products.length ? (
        <CatalogBrowser categories={data.categories} products={data.products} links={links} settings={settings} />
      ) : (
        <EmptyCatalog name={store.name} preview={data.mode === "preview"} />
      )}
      <StoreInfo store={store} showContact={settings.sections.contact} />
    </StoreShell>
  );
}
