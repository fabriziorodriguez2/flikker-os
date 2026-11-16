import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicStore, isOnStoreHost } from "@/src/storefront/data";
import { publicLinks } from "@/src/storefront/links";
import { NOINDEX } from "@/src/storefront/seo";
import { WithdrawalPage } from "@/src/storefront/tracking/tracking-page";

type Params = { params: Promise<{ subdomain: string }> };

export const dynamic = "force-dynamic";
export const metadata: Metadata = { ...NOINDEX, title: "Botón de arrepentimiento", referrer: "no-referrer" };

/** C3.4 — Botón de arrepentimiento. Se habilita junto con las compras públicas. */
export default async function PublicWithdrawalPage({ params }: Params) {
  const { subdomain } = await params;
  const data = await getPublicStore(subdomain);
  if (!data || data.ordering.cart === "off") notFound();
  return <WithdrawalPage data={data} links={publicLinks(subdomain, await isOnStoreHost(subdomain))} />;
}
