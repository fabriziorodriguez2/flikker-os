import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CircleCheck, CircleX } from "lucide-react";
import { getSession } from "@/lib/auth";
import Card from "@/components/ui/card";
import { callbackOutcome } from "../../mercadopago-model";

export const metadata: Metadata = { title: "Mercado Pago", referrer: "no-referrer" };

/** C4.1 — Resultado de la vinculación. Solo recibe un código de resultado, nunca el `code` de OAuth. */
export default async function MercadoPagoResultPage({ searchParams }: { searchParams: Promise<{ r?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { r } = await searchParams;
  const outcome = callbackOutcome(r ?? "ERROR");
  const ok = outcome.kind === "connected";
  const Icon = ok ? CircleCheck : CircleX;
  return (
    <div className="mx-auto w-full max-w-[640px] py-8">
      <Card className="grid gap-3" role={ok ? "status" : "alert"}>
        <h1 className="flex items-center gap-2 text-lg font-bold text-[color:var(--panel-text)]">
          <Icon className={`h-5 w-5 ${ok ? "text-[color:var(--panel-success-text)]" : "text-[color:var(--panel-danger-text)]"}`} aria-hidden="true" />
          {outcome.title}
        </h1>
        <p className="text-sm text-[color:var(--panel-text-secondary)]">{outcome.text}</p>
        <div>
          <Link
            href="/dashboard/commerce/pagos"
            className="inline-flex h-10 items-center rounded-[var(--panel-radius-control)] bg-[color:var(--panel-accent)] px-4 text-sm font-semibold text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
          >
            Volver a Pagos
          </Link>
        </div>
      </Card>
    </div>
  );
}
