import { ArrowRight, ExternalLink, ShoppingBag, Stamp, Truck } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import {
  COMMERCE_DEMO_STORE_URL,
  COMMERCE_INTRO_VIDEO,
} from "@/src/config/commerce";
import IntroVideo from "./intro-video";
import { formatOffer, type CommerceOffer } from "./commerce-view";

const ADVANTAGES = [
  {
    icon: ShoppingBag,
    title: "Tu propia tienda online",
    text: "Con tu marca, tus colores y una dirección propia para compartir con tus clientes.",
  },
  {
    icon: Truck,
    title: "Pedidos y entregas desde Flikker",
    text: "Retiro en el local o delivery con tus repartidores, con las zonas y tarifas que definas.",
  },
  {
    icon: Stamp,
    title: "Compras conectadas a sellos y beneficios",
    text: "Cada compra online cuenta para tu programa, igual que una visita al local.",
  },
] as const;

/**
 * Presentación comercial de Flikker Commerce. Es lo primero que ve un
 * dueño que todavía no lo activó: explica qué es antes de pedir datos.
 */
export default function CommercePresentation({
  offer,
  starting,
  error,
  onStart,
}: {
  /** Precio o upgrade según el plan. null = todavía no se muestra. */
  offer: CommerceOffer | null;
  starting: boolean;
  error: string | null;
  onStart: () => void;
}) {
  return (
    <div className="space-y-8">
      <section className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[color:var(--panel-accent)]">
            Flikker Commerce
            <span className="rounded-full bg-[color:var(--panel-accent-soft)] px-2 py-0.5 text-[10px] tracking-wide">
              Nuevo
            </span>
          </p>
          <h1 className="mt-3 text-balance text-[28px] font-bold leading-tight text-[color:var(--panel-text)] sm:text-[34px]">
            Tu negocio, ahora también online.
          </h1>
          <p className="mt-3 max-w-[52ch] text-[15px] leading-7 text-[color:var(--panel-text-secondary)]">
            Creá tu propia tienda, recibí pedidos directamente y premiá a tus
            clientes por cada compra.
          </p>

          {offer ? (
            <p className="mt-4 text-sm text-[color:var(--panel-text-secondary)]">
              {offer.label}:{" "}
              <span className="font-semibold text-[color:var(--panel-text)]">
                {formatOffer(offer)}
              </span>
            </p>
          ) : null}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              onClick={onStart}
              loading={starting}
              loadingLabel="Preparando…"
              className="h-11 px-5 text-[15px]"
            >
              Crear mi tienda
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
            {COMMERCE_DEMO_STORE_URL ? (
              <a
                href={COMMERCE_DEMO_STORE_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
              >
                Ver tienda de ejemplo
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : null}
          </div>
          {error ? (
            <p role="alert" className="mt-3 text-sm text-[color:var(--panel-danger-text)]">
              {error}
            </p>
          ) : null}
          <p className="mt-4 text-xs leading-5 text-[color:var(--panel-text-muted)]">
            Configurarla lleva unos minutos y podés hacerlo en partes. Tu tienda
            no se publica hasta que esté lista para vender.
          </p>
        </div>

        <IntroVideo
          src={COMMERCE_INTRO_VIDEO.src}
          poster={COMMERCE_INTRO_VIDEO.poster}
          captions={COMMERCE_INTRO_VIDEO.captions}
        />
      </section>

      <section aria-label="Ventajas de Flikker Commerce" className="grid gap-4 md:grid-cols-3">
        {ADVANTAGES.map(({ icon: Icon, title, text }) => (
          <Card key={title} className="flex flex-col gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]">
              <Icon className="h-5 w-5" aria-hidden="true" />
            </span>
            <h2 className="text-[15px] font-semibold text-[color:var(--panel-text)]">
              {title}
            </h2>
            <p className="text-sm leading-6 text-[color:var(--panel-text-secondary)]">
              {text}
            </p>
          </Card>
        ))}
      </section>
    </div>
  );
}
