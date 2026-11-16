import { brandSrc } from "../../contract";
import type { HomeProps } from "../types";
import CatalogBrowser from "../standard/catalog-browser";
import { CoverImage, EmptyCatalog, Featured } from "../standard/store-home";
import StoreInfo, { OpenBadge } from "../standard/store-info";
import StoreShell, { StoreLogo } from "../standard/store-shell";

/**
 * Atelier — ejemplo de tema a medida (C2.5). Reutiliza los componentes del
 * estándar (catálogo, tarjetas, selector de opciones, información) y solo
 * cambia la composición: portada a sangre completa con el nombre encima,
 * centrado, y el texto del negocio como una nota editorial. Mismo contrato
 * de datos: variantes, adicionales y la compra futura funcionan igual.
 */
export default function AtelierHome({ data, links }: HomeProps) {
  const { store, design } = data;
  const settings = design.settings;
  const cover = brandSrc(links, "cover", store.cover);
  return (
    <StoreShell store={store} design={design} links={links} preview={data.preview} ordering={data.ordering} aside={<OpenBadge store={store} />}>
      {settings.sections.hero ? (
        <div className="relative isolate">
          <CoverImage src={cover} name={store.name} className="aspect-[4/5] max-h-[78vh] sm:aspect-[21/9]" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 mx-auto flex max-w-[900px] flex-col items-center px-6 pb-10 text-center text-white sm:pb-16">
            <StoreLogo store={store} links={links} size={64} className="mb-5 ring-2 ring-white/70" />
            <h1 className="sf-display text-[clamp(2.4rem,7vw,4.6rem)] font-semibold leading-[0.98] tracking-[-0.03em] [text-wrap:balance]">
              {store.name}
            </h1>
          </div>
        </div>
      ) : (
        <h1 className="sf-display mx-auto max-w-[900px] px-6 pt-14 text-center text-[clamp(2.4rem,7vw,4.2rem)] font-semibold leading-[1] tracking-[-0.03em]">
          {store.name}
        </h1>
      )}
      {settings.sections.about && store.description ? (
        <p className="mx-auto mt-10 max-w-[56ch] px-6 text-center sf-display text-[19px] leading-relaxed text-[#3b352e] sm:text-[22px]">
          {store.description}
        </p>
      ) : null}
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
