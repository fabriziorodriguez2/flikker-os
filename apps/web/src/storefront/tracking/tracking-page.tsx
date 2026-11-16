import type { StorefrontData, StorefrontLinks } from "../contract";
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
