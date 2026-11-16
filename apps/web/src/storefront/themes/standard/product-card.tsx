import Link from "next/link";
import { productHref, type StorefrontLinks, type StorefrontProductCard } from "../../contract";
import { formatMoney, priceLabel } from "../../format";
import StoreImg from "./store-image";

/** Tarjeta del catálogo: foto grande, nombre, precio y estado. */
export default function ProductCard({
  product,
  links,
  eager = false,
}: {
  product: StorefrontProductCard;
  links: StorefrontLinks;
  eager?: boolean;
}) {
  const href = productHref(links, product.slug);
  return (
    <li className="sf-rise min-w-0">
      <Link
        href={href}
        className="group flex h-full flex-col rounded-[22px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-4 focus-visible:ring-offset-[#fbfaf8]"
      >
        <div className="relative aspect-[4/3] overflow-hidden rounded-[20px] bg-[var(--sf-accent-soft)]">
          {product.image ? (
            <StoreImg
              image={product.image}
              alt={product.image.alt ?? product.name}
              sizes="(min-width: 1024px) 280px, (min-width: 640px) 33vw, 50vw"
              eager={eager}
              className={`h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.035] ${
                product.available ? "" : "opacity-60 grayscale-[35%]"
              }`}
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-full w-full items-center justify-center font-[family-name:var(--sf-font-display)] text-[42px] font-semibold text-[var(--sf-accent-ink)] opacity-40"
            >
              {product.name.trim().charAt(0).toUpperCase()}
            </span>
          )}
          {!product.available ? (
            <span className="absolute left-2.5 top-2.5 rounded-full bg-white/95 px-2.5 py-1 text-[11.5px] font-semibold text-[#3b352e] shadow-sm">
              Agotado
            </span>
          ) : product.compareAtPrice ? (
            <span className="absolute left-2.5 top-2.5 rounded-full bg-[var(--sf-accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--sf-on-accent)]">
              Oferta
            </span>
          ) : null}
        </div>
        <div className="flex flex-1 flex-col px-1 pb-1 pt-3">
          <h3 className="text-[15px] font-semibold leading-snug tracking-[-0.005em] text-[#1a1714] group-hover:underline group-hover:decoration-black/20 group-hover:underline-offset-4">
            {product.name}
          </h3>
          {product.description ? (
            <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-[#6b645c]">{product.description}</p>
          ) : null}
          <div className="mt-auto flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-2">
            <span className="text-[15px] font-semibold tabular-nums text-[#1a1714]">
              {product.hasVariants && product.priceTo ? `Desde ${formatMoney(product.price, product.currency)}` : priceLabel(product)}
            </span>
            {product.compareAtPrice ? (
              <span className="text-[13px] tabular-nums text-[#a39a90] line-through">
                {formatMoney(product.compareAtPrice, product.currency)}
              </span>
            ) : null}
            {product.customizable && product.available ? (
              <span className="text-[12px] text-[#8a8279]">· Con opciones</span>
            ) : null}
          </div>
        </div>
      </Link>
    </li>
  );
}
