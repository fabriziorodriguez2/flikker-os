import { Clock, MapPin, Phone, Mail, Store as StoreIcon, Truck, Info } from "lucide-react";
import type { StorefrontStore } from "../../contract";
import {
  addressLine,
  closedDateLabel,
  deliveryFromLabel,
  etaLabel,
  formatMoney,
  hoursRows,
  mapsUrl,
  telHref,
} from "../../format";

/** Abierto / cerrado según el horario de pedidos (sin horario, no se muestra nada). */
export function OpenBadge({ store }: { store: StorefrontStore }) {
  if (store.hours.openNow === null) return null;
  const open = store.hours.openNow;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold ${
        open ? "bg-emerald-50 text-emerald-800" : "bg-black/[0.05] text-[#5e574f]"
      }`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${open ? "bg-emerald-500" : "bg-[#a39a90]"}`} />
      {open ? "Abierto ahora" : "Cerrado ahora"}
    </span>
  );
}

function Block({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-[22px] bg-[var(--sf-surface)] p-5 ring-1 ring-black/[0.05] sm:p-6">
      <h3 className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.08em] text-[#6b645c]">
        <span aria-hidden="true" className="text-[var(--sf-accent-ink)]">
          {icon}
        </span>
        {title}
      </h3>
      <div className="mt-4 space-y-3 text-[14.5px] leading-relaxed text-[#2b2620]">{children}</div>
    </section>
  );
}

function HoursTable({ title, hours }: { title?: string; hours: NonNullable<StorefrontStore["hours"]["order"]> }) {
  return (
    <div>
      {title ? <p className="mb-1.5 text-[13px] font-semibold text-[#5e574f]">{title}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {hoursRows(hours).map((r) => (
          <div key={r.day} className="contents">
            <dt className="text-[#6b645c]">{r.label}</dt>
            <dd className={`text-right tabular-nums ${r.text === "Cerrado" ? "text-[#776f66]" : ""}`}>{r.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Horarios, cómo comprar y contacto. Solo lo que el comercio configuró. */
export default function StoreInfo({ store, showContact = true }: { store: StorefrontStore; showContact?: boolean }) {
  const address = addressLine(store);
  const map = mapsUrl(store);
  const tel = store.contact.phone ? telHref(store.contact.phone) : null;
  const deliveryFrom = deliveryFromLabel(store);
  const hasHours = Boolean(store.hours.order || store.hours.pickup || store.hours.delivery);
  // Contacto se puede ocultar (C2.5); horarios y condiciones de compra, no.
  const hasContact = showContact && Boolean(address || store.contact.phone || store.contact.email);
  const hasFulfillment =
    store.fulfillment.pickup || store.fulfillment.delivery || Boolean(store.policies.cancellationPolicy);
  if (!hasHours && !hasContact && !hasFulfillment) return null;

  return (
    <section aria-labelledby="sobre-el-local" className="mx-auto mt-16 max-w-[1200px] px-4 sm:px-6">
      <h2
        id="sobre-el-local"
        className="sf-display text-[26px] font-semibold tracking-[-0.02em] sm:text-[30px]"
      >
        Sobre {store.name}
      </h2>
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {hasHours ? (
          <Block icon={<Clock className="h-4 w-4" />} title="Horarios">
            {store.hours.order ? <HoursTable hours={store.hours.order} /> : null}
            {store.hours.pickup && JSON.stringify(store.hours.pickup) !== JSON.stringify(store.hours.order) ? (
              <HoursTable title="Retiro" hours={store.hours.pickup} />
            ) : null}
            {store.hours.delivery && JSON.stringify(store.hours.delivery) !== JSON.stringify(store.hours.order) ? (
              <HoursTable title="Envíos" hours={store.hours.delivery} />
            ) : null}
            {store.hours.closedDates.length ? (
              <p className="text-[13.5px] text-[#6b645c]">
                Cerrado el {store.hours.closedDates.slice(0, 3).map(closedDateLabel).join(", ")}.
              </p>
            ) : null}
          </Block>
        ) : null}

        {hasFulfillment ? (
          <Block icon={<StoreIcon className="h-4 w-4" />} title="Cómo comprar">
            {store.fulfillment.pickup ? (
              <p className="flex gap-2.5">
                <StoreIcon aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-[#6b645c]" />
                <span>
                  <strong className="font-semibold">Retiro en el local</strong>
                  {store.fulfillment.prepTimeMinutes ? (
                    <span className="block text-[13.5px] text-[#6b645c]">
                      Listo en unos {store.fulfillment.prepTimeMinutes} minutos.
                    </span>
                  ) : null}
                </span>
              </p>
            ) : null}
            {store.fulfillment.delivery ? (
              <div className="flex gap-2.5">
                <Truck aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-[#6b645c]" />
                <div className="min-w-0">
                  <strong className="font-semibold">Envío a domicilio</strong>
                  {deliveryFrom ? <span className="block text-[13.5px] text-[#6b645c]">{deliveryFrom}</span> : null}
                  {store.fulfillment.zones.length ? (
                    <details className="group mt-1.5">
                      <summary className="cursor-pointer list-none text-[13.5px] font-semibold text-[var(--sf-accent-ink)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]">
                        Ver zonas ({store.fulfillment.zones.length})
                      </summary>
                      <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-1 text-[13.5px]">
                        {store.fulfillment.zones.map((z) => (
                          <li key={z.name} className="flex justify-between gap-3">
                            <span className="min-w-0 truncate">{z.name}</span>
                            <span className="shrink-0 tabular-nums text-[#6b645c]">
                              {/[1-9]/.test(z.fee) ? formatMoney(z.fee, store.currency) : "Sin costo"}
                              {etaLabel(z.etaMinMinutes, z.etaMaxMinutes) ? ` · ${etaLabel(z.etaMinMinutes, z.etaMaxMinutes)}` : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              </div>
            ) : null}
            {store.fulfillment.minOrderAmount && /[1-9]/.test(store.fulfillment.minOrderAmount) ? (
              <p className="text-[13.5px] text-[#6b645c]">
                Pedido mínimo: {formatMoney(store.fulfillment.minOrderAmount, store.currency)}
              </p>
            ) : null}
            {store.policies.cancellationPolicy ? (
              <p className="border-t border-black/[0.06] pt-3 text-[13px] text-[#6b645c]">
                <span className="font-semibold text-[#5e574f]">Cancelaciones: </span>
                <span className="whitespace-pre-line">{store.policies.cancellationPolicy}</span>
              </p>
            ) : null}
            {store.policies.buyerInstructions ? (
              <p className="flex gap-2.5 text-[13.5px] text-[#5e574f]">
                <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#6b645c]" />
                <span className="min-w-0 whitespace-pre-line break-words">{store.policies.buyerInstructions}</span>
              </p>
            ) : null}
          </Block>
        ) : null}

        {hasContact ? (
          <Block icon={<MapPin className="h-4 w-4" />} title="Contacto">
            {address ? (
              <p className="flex gap-2.5">
                <MapPin aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-[#6b645c]" />
                <span className="min-w-0 break-words">
                  {address}
                  {map ? (
                    <a
                      href={map}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-[13.5px] font-semibold text-[var(--sf-accent-ink)] underline-offset-4 hover:underline"
                    >
                      Cómo llegar
                    </a>
                  ) : null}
                </span>
              </p>
            ) : null}
            {store.contact.phone ? (
              <p className="flex gap-2.5">
                <Phone aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-[#6b645c]" />
                {tel ? (
                  <a href={tel} className="underline-offset-4 hover:underline">
                    {store.contact.phone}
                  </a>
                ) : (
                  <span>{store.contact.phone}</span>
                )}
              </p>
            ) : null}
            {store.contact.email ? (
              <p className="flex gap-2.5">
                <Mail aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-[#6b645c]" />
                <a href={`mailto:${store.contact.email}`} className="min-w-0 break-all underline-offset-4 hover:underline">
                  {store.contact.email}
                </a>
              </p>
            ) : null}
          </Block>
        ) : null}
      </div>
    </section>
  );
}
