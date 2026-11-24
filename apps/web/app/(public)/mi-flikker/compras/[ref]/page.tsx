import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isPurchaseRef } from "@/lib/mi-flikker-purchases";
import PurchaseDetailClient from "./purchase-detail-client";

export const metadata: Metadata = { title: "Tu compra · Mi Flikker", robots: { index: false, follow: false }, referrer: "same-origin" };

export default async function PurchasePage({ params, searchParams }: { params: Promise<{ ref: string }>; searchParams: Promise<{ seguimiento?: string | string[] }> }) {
  const { ref } = await params;
  if (!isPurchaseRef(ref)) notFound();
  const { seguimiento } = await searchParams;
  const notice = typeof seguimiento === "string" && /^[A-Z_]{2,20}$/.test(seguimiento) ? seguimiento : null;
  return <PurchaseDetailClient purchaseRef={ref} trackingNotice={notice} />;
}
