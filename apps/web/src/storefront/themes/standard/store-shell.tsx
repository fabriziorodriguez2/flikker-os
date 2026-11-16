import Link from "next/link";
import type { ReactNode } from "react";
import PoweredByFlikker from "@/components/ui/powered-by-flikker";
import { initials, storeTheme, themeStyle } from "../../brand";
import { BACKGROUNDS } from "../../design";
import {
  brandSrc,
  type StorefrontDesign,
  type StorefrontLinks,
  type StorefrontOrdering,
  type StorefrontPreviewInfo,
  type StorefrontStore,
} from "../../contract";
import { CartProvider } from "../../cart/cart-context";
import { CartButton, CartSheet } from "../../cart/cart-sheet";

/** Logo del comercio o, si no tiene, sus iniciales sobre su color. */
export function StoreLogo({
  store,
  links,
  size = 40,
  className = "",
}: {
  store: StorefrontStore;
  links: StorefrontLinks;
  size?: number;
  className?: string;
}) {
  const src = brandSrc(links, "logo", store.logo);
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[30%] bg-[var(--sf-surface)] ring-1 ring-black/[0.06] ${className}`}
      style={{ width: size, height: size }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- logo del comercio (data URI en la vista previa o asset con caché).
        <img src={src} alt="" width={size} height={size} className="h-full w-full object-contain" />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-full w-full items-center justify-center bg-[var(--sf-accent)] sf-display font-semibold text-[var(--sf-on-accent)]"
          style={{ fontSize: size * 0.38 }}
        >
          {initials(store.name)}
        </span>
      )}
    </span>
  );
}

function PreviewBanner({ preview }: { preview: StorefrontPreviewInfo }) {
  const hidden = preview.hiddenProducts.draft + preview.hiddenProducts.inactive;
  return (
    <div role="status" className="bg-[#16130f] text-[13px] text-white/90">
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 sm:px-6">
        <span className="inline-flex items-center gap-2 font-semibold text-white">
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />
          {preview.published ? "Vista previa" : "Vista previa · Tu tienda todavía no está publicada"}
        </span>
        <span className="text-white/70">
          Solo vos la ves. Los pedidos que confirmes acá son de prueba: no se cobran ni se le avisa a nadie.
          {hidden > 0
            ? ` ${hidden} ${hidden === 1 ? "producto no aparece" : "productos no aparecen"} porque ${hidden === 1 ? "está" : "están"} en borrador o en pausa.`
            : ""}
        </span>
      </div>
    </div>
  );
}

/**
 * Marco de la tienda estándar: colores del comercio, encabezado con su marca
 * y un pie donde Flikker aparece discreto. La franja de vista previa solo
 * existe en la vista previa del dueño.
 */
export default function StoreShell({
  store,
  design,
  links,
  preview,
  children,
  aside,
  ordering,
}: {
  store: StorefrontStore;
  /** C2.5 — fondo y tipografía elegidos por el comercio. */
  design: StorefrontDesign;
  links: StorefrontLinks;
  preview: StorefrontPreviewInfo | null;
  children: ReactNode;
  /** Algo fijo arriba a la derecha del encabezado (por ejemplo, abierto/cerrado). */
  aside?: ReactNode;
  /** C3.1 — Con `cart` distinto de "off", la tienda tiene carrito (en C3.1, solo de demostración). */
  ordering?: StorefrontOrdering;
}) {
  const cartOn = Boolean(ordering && ordering.cart !== "off");
  const theme = storeTheme(store.colors, BACKGROUNDS[design.settings.background] ?? BACKGROUNDS.cream);
  const shell = (
    <div
      style={themeStyle(theme, design.settings.typography)}
      data-theme-key={design.theme.key}
      data-cards={design.settings.cards}
      className="sf-root flex min-h-screen flex-col bg-[var(--sf-bg)] font-[family-name:var(--sf-font-body)] text-[#1a1714] antialiased"
    >
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-[var(--sf-surface)] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-lg"
      >
        Ir al contenido
      </a>
      {preview ? <PreviewBanner preview={preview} /> : null}
      <header className="sticky top-0 z-30 border-b border-black/[0.06] bg-[var(--sf-bg)]/85 backdrop-blur-md supports-[backdrop-filter]:bg-[var(--sf-bg)]/70">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-6">
          <Link
            href={links.home}
            className="flex min-w-0 items-center gap-3 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2"
          >
            <StoreLogo store={store} links={links} size={38} />
            <span className="truncate sf-display text-[17px] font-semibold tracking-[-0.01em]">
              {store.name}
            </span>
          </Link>
          <div className="flex shrink-0 items-center gap-2">
            {aside}
            {cartOn ? <CartButton /> : null}
          </div>
        </div>
      </header>
      <main id="contenido" className="flex-1">
        {children}
      </main>
      <footer className="mt-16 border-t border-black/[0.06]">
        <div className="mx-auto flex max-w-[1200px] flex-col gap-3 px-4 py-8 text-[13px] text-[#6b645c] sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>
            © {new Date().getFullYear()} {store.name}
          </p>
          {cartOn ? (
            // C3.4 — Botón de arrepentimiento: siempre visible donde se puede comprar.
            <Link href={links.withdrawal} className="font-semibold text-[#3d3731] underline underline-offset-2 hover:text-[#1a1714]">
              Botón de arrepentimiento
            </Link>
          ) : null}
          <PoweredByFlikker className="text-[12px] text-[#6b645c]" />
        </div>
      </footer>
      {cartOn ? <CartSheet /> : null}
    </div>
  );
  if (!cartOn || !ordering) return shell;
  return (
    <CartProvider scope={ordering.cartScope} endpoint={links.cartQuote} demo={ordering.cart === "demo"} productBase={links.productBase} checkoutHref={links.checkout}>
      {shell}
    </CartProvider>
  );
}
