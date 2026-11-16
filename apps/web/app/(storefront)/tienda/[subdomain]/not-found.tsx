import type { Metadata } from "next";
import PoweredByFlikker from "@/components/ui/powered-by-flikker";

export const metadata: Metadata = { robots: { index: false, follow: false }, title: "No disponible" };

/**
 * Tienda inexistente, no publicada o producto que no está a la venta: la
 * misma respuesta, sin decir cuál de los casos es ni mostrar nada privado.
 */
export default function StoreNotFound() {
  return (
    <div className="flex min-h-screen flex-1 flex-col items-center justify-center bg-[#fbfaf8] px-6 text-center font-[family-name:var(--sf-font-body)] text-[#1a1714]">
      <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#8a8279]">404</p>
      <h1 className="mt-3 font-[family-name:var(--sf-font-display)] text-[30px] font-semibold tracking-[-0.02em]">
        Esto no está disponible
      </h1>
      <p className="mt-2 max-w-[42ch] text-[15px] leading-relaxed text-[#6b645c]">
        La tienda o el producto que buscás no existe o todavía no está publicado.
      </p>
      <PoweredByFlikker className="mt-10 text-[12px] text-[#8a8279]" />
    </div>
  );
}
