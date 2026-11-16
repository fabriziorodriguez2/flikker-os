import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { quoteHref } from "../../contract";
import { formatMoney, priceLabel } from "../../format";
import type { ProductProps } from "../types";
import { OpenBadge } from "./store-info";
import ProductGallery from "./product-gallery";
import SelectionPanel from "./selection-panel";
import StoreShell from "./store-shell";

/** Detalle de producto de la tienda estándar. */
export default function ProductView({ data, links }: ProductProps) {
  const { store, product, category } = data;
  const backHref = category ? `${links.home}${links.home.endsWith("/") ? "" : "/"}?categoria=${encodeURIComponent(category.slug)}` : links.home;
  return (
    <StoreShell store={store} design={data.design} links={links} preview={data.preview} ordering={data.ordering} aside={<OpenBadge store={store} />}>
      <div className="mx-auto max-w-[1200px] px-4 pb-44 pt-5 sm:px-6 lg:pb-0 lg:pt-8">
        <nav aria-label="Ruta" className="mb-5 flex min-w-0 items-center gap-2 text-[13.5px] text-[#6b645c]">
          <Link
            href={backHref}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full font-semibold text-[#3b352e] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {category ? category.name : "Volver a la tienda"}
          </Link>
        </nav>

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-14">
          <div className="lg:sticky lg:top-24 lg:self-start">
            <ProductGallery images={product.images} name={product.name} />
          </div>

          <div className="min-w-0">
            <h1 className="sf-display text-[clamp(1.9rem,4.4vw,2.8rem)] font-semibold leading-[1.05] tracking-[-0.025em] [text-wrap:balance]">
              {product.name}
            </h1>
            <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-[20px] font-semibold tabular-nums">
                {product.hasVariants && product.priceTo ? `Desde ${formatMoney(product.price, product.currency)}` : priceLabel(product)}
              </span>
              {product.compareAtPrice ? (
                <span className="text-[16px] tabular-nums text-[#776f66] line-through">
                  {formatMoney(product.compareAtPrice, product.currency)}
                </span>
              ) : null}
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ${
                  product.available ? "bg-emerald-50 text-emerald-800" : "bg-black/[0.05] text-[#5e574f]"
                }`}
              >
                <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${product.available ? "bg-emerald-500" : "bg-[#a39a90]"}`} />
                {product.available ? "Disponible" : "Agotado por ahora"}
              </span>
            </div>
            {product.description ? (
              <p className="mt-5 max-w-[60ch] whitespace-pre-line text-[15.5px] leading-relaxed text-[#4a443d]">
                {product.description}
              </p>
            ) : null}

            <div className="mt-8">
              <SelectionPanel
                product={product}
                storeName={store.name}
                quoteEndpoint={quoteHref(links, product.slug)}
              />
            </div>
            {data.ordering.cart === "off" ? (
              <p className="mt-4 rounded-[14px] bg-[var(--sf-accent-soft)] px-3.5 py-2.5 text-[13px] leading-snug text-[#3b352e] lg:hidden">
                Los pedidos online de {store.name} van a estar disponibles muy pronto. Por ahora podés ver precios y opciones.
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </StoreShell>
  );
}
