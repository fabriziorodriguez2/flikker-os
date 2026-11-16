import Link from "next/link";
import { productHref, type StorefrontLinks, type StorefrontProductCard } from "../../contract";
import type { ThemeSettings } from "../../design";
import { formatMoney, priceLabel } from "../../format";
import StoreImg from "./store-image";

type CardStyle = ThemeSettings["cards"];
type Layout = ThemeSettings["catalog"]["layout"];

/** Forma de la foto y de la tarjeta según el estilo elegido. */
const STYLE: Record<CardStyle, { image: string; frame: string; name: string; radius: string }> = {
  rounded: {
    image: "aspect-[4/3] rounded-[20px]",
    frame: "rounded-[22px]",
    name: "text-[15px] font-semibold",
    radius: "rounded-[16px]",
  },
  minimal: {
    image: "aspect-square rounded-[4px]",
    frame: "rounded-[6px]",
    name: "text-[14.5px] font-medium",
    radius: "rounded-[4px]",
  },
  editorial: {
    image: "aspect-[4/5] rounded-[2px]",
    frame: "rounded-[4px]",
    name: "sf-display text-[18px] font-semibold leading-tight",
    radius: "rounded-[2px]",
  },
};

function Price({ product }: { product: StorefrontProductCard }) {
  return (
    <>
      <span className="text-[15px] font-semibold tabular-nums text-[#1a1714]">
        {product.hasVariants && product.priceTo ? `Desde ${formatMoney(product.price, product.currency)}` : priceLabel(product)}
      </span>
      {product.compareAtPrice ? (
        <span className="text-[13px] tabular-nums text-[#776f66] line-through">
          {formatMoney(product.compareAtPrice, product.currency)}
        </span>
      ) : null}
      {product.customizable && product.available ? <span className="text-[12px] text-[#6b645c]">· Con opciones</span> : null}
    </>
  );
}

function Badge({ product }: { product: StorefrontProductCard }) {
  if (!product.available)
    return (
      <span className="absolute left-2.5 top-2.5 rounded-full bg-[var(--sf-surface)] px-2.5 py-1 text-[11.5px] font-semibold text-[#3b352e] shadow-sm">
        Agotado
      </span>
    );
  if (product.compareAtPrice)
    return (
      <span className="absolute left-2.5 top-2.5 rounded-full bg-[var(--sf-accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--sf-on-accent)]">
        Oferta
      </span>
    );
  return null;
}

function Placeholder({ name, large }: { name: string; large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-full w-full items-center justify-center sf-display font-semibold text-[var(--sf-accent-ink)] opacity-40 ${large ? "text-[42px]" : "text-[26px]"}`}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/**
 * Tarjeta del catálogo. Estilo (redondeado, minimalista, editorial) y
 * distribución (cuadrícula o lista) son presets: nada de CSS del comercio.
 */
export default function ProductCard({
  product,
  links,
  eager = false,
  cardStyle = "rounded",
  layout = "grid",
  compact = false,
  itemClassName = "",
}: {
  product: StorefrontProductCard;
  links: StorefrontLinks;
  eager?: boolean;
  cardStyle?: CardStyle;
  layout?: Layout;
  compact?: boolean;
  /** Clases extra del <li> (por ejemplo, ancho en un carrusel). */
  itemClassName?: string;
}) {
  const href = productHref(links, product.slug);
  const st = STYLE[cardStyle] ?? STYLE.rounded;
  const dim = product.available ? "" : "opacity-60 grayscale-[35%]";
  const focus =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--sf-bg)]";

  if (layout === "list") {
    // Fila: texto a la izquierda, foto chica a la derecha (cómodo para menús).
    return (
      <li className={`sf-rise min-w-0 ${itemClassName}`}>
        <Link
          href={href}
          className={`group flex items-start gap-4 border-b border-black/[0.07] ${compact ? "py-3" : "py-4"} ${focus}`}
        >
          <div className="min-w-0 flex-1">
            <h3 className={`${st.name} text-[#1a1714] group-hover:underline group-hover:decoration-black/20 group-hover:underline-offset-4`}>
              {product.name}
              {!product.available ? <span className="ml-2 align-middle text-[11.5px] font-semibold text-[#5e574f]">· Agotado</span> : null}
            </h3>
            {product.description ? (
              <p className={`mt-1 text-[13px] leading-snug text-[#6b645c] ${compact ? "line-clamp-1" : "line-clamp-2"}`}>{product.description}</p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <Price product={product} />
            </div>
          </div>
          <div
            className={`relative shrink-0 overflow-hidden bg-[var(--sf-accent-soft)] ${st.radius} ${compact ? "h-16 w-16" : "h-24 w-24 sm:h-28 sm:w-28"}`}
          >
            {product.image ? (
              <StoreImg
                image={product.image}
                alt={product.image.alt ?? product.name}
                sizes="112px"
                eager={eager}
                className={`h-full w-full object-cover ${dim}`}
              />
            ) : (
              <Placeholder name={product.name} />
            )}
          </div>
        </Link>
      </li>
    );
  }

  return (
    <li className={`sf-rise min-w-0 ${itemClassName}`}>
      <Link href={href} className={`group flex h-full flex-col ${st.frame} ${focus}`}>
        <div className={`relative overflow-hidden bg-[var(--sf-accent-soft)] ${st.image}`}>
          {product.image ? (
            <StoreImg
              image={product.image}
              alt={product.image.alt ?? product.name}
              sizes={compact ? "(min-width: 1024px) 220px, (min-width: 640px) 25vw, 50vw" : "(min-width: 1024px) 280px, (min-width: 640px) 33vw, 50vw"}
              eager={eager}
              className={`h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.035] ${dim}`}
            />
          ) : (
            <Placeholder name={product.name} large />
          )}
          <Badge product={product} />
        </div>
        <div className={`flex flex-1 flex-col px-1 pb-1 ${compact ? "pt-2" : "pt-3"}`}>
          <h3 className={`${st.name} leading-snug tracking-[-0.005em] text-[#1a1714] group-hover:underline group-hover:decoration-black/20 group-hover:underline-offset-4`}>
            {product.name}
          </h3>
          {product.description && !compact ? (
            <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-[#6b645c]">{product.description}</p>
          ) : null}
          <div className="mt-auto flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-2">
            <Price product={product} />
          </div>
        </div>
      </Link>
    </li>
  );
}
