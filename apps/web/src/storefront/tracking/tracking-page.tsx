import type { CSSProperties } from "react";
import type { StorefrontData, StorefrontLinks } from "../contract";
import { storeTheme, themeStyle } from "../brand";
import StoreShell from "../themes/standard/store-shell";
import TrackingViewClient from "./tracking-view";
import WithdrawalView from "./withdrawal-view";

/** C3.4 — Seguimiento dentro del marco de la tienda (colores y marca del comercio). */
export function TrackingPage({ data, links, token }: { data: StorefrontData; links: StorefrontLinks; token: string }) {
  return (
    <StoreShell store={data.store} design={data.design} links={links} preview={data.preview} ordering={data.ordering}>
      <TrackingViewClient token={token} links={links} timeZone={data.store.timezone || undefined} storeName={data.store.name} />
    </StoreShell>
  );
}

/** C3.4 — Botón de arrepentimiento dentro del marco de la tienda. */
export function WithdrawalPage({ data, links }: { data: StorefrontData; links: StorefrontLinks }) {
  return (
    <StoreShell store={data.store} design={data.design} links={links} preview={data.preview} ordering={data.ordering}>
      <WithdrawalView links={links} storeName={data.store.name} preview={Boolean(data.preview)} />
    </StoreShell>
  );
}

/**
 * C3.5 — Seguimiento cuando la tienda ya no está publicada (despublicada,
 * pausada o con Commerce apagado): el comprador sigue viendo su pedido, sin
 * el marco de la tienda (que ya no es público) ni enlaces a ella.
 */
export function StandaloneTrackingPage({ links, token }: { links: StorefrontLinks; token: string }) {
  const style = themeStyle(storeTheme({ primary: null, secondary: null })) as CSSProperties;
  return (
    <div style={style} className="sf-root min-h-screen bg-[var(--sf-bg)] font-[family-name:var(--sf-font-body)] text-[#1a1714] antialiased">
      <main id="contenido">
        <TrackingViewClient token={token} links={links} standalone />
      </main>
    </div>
  );
}
