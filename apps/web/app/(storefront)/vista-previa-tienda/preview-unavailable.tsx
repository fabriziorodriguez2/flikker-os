import Link from "next/link";
import type { PreviewResult } from "@/src/storefront/data";

type Failure = Extract<PreviewResult<unknown>, { ok: false }>;

const COPY: Record<Failure["reason"], { title: string; text: string }> = {
  unauthenticated: { title: "Iniciá sesión", text: "La vista previa de la tienda es solo para su dueño." },
  forbidden: {
    title: "Solo para el dueño o un administrador",
    text: "Tu usuario no puede ver la vista previa de esta tienda.",
  },
  disabled: { title: "Flikker Commerce está desactivado", text: "Activalo para ver cómo va a quedar tu tienda." },
  "not-found": { title: "Esto no está en tu tienda", text: "El producto no existe o no está a la venta." },
  error: { title: "No pudimos cargar la vista previa", text: "Probá de nuevo en unos segundos." },
};

/** Estado claro cuando la vista previa no se puede mostrar (sin datos de ninguna tienda). */
export default function PreviewUnavailable({ failure }: { failure: Failure }) {
  const copy = COPY[failure.reason];
  return (
    <div className="flex min-h-screen flex-1 flex-col items-center justify-center bg-[#fbfaf8] px-6 text-center font-[family-name:var(--sf-font-body)] text-[#1a1714]">
      <h1 className="font-[family-name:var(--sf-font-display)] text-[26px] font-semibold tracking-[-0.02em]">{copy.title}</h1>
      <p className="mt-2 max-w-[44ch] text-[15px] text-[#6b645c]">{failure.message ?? copy.text}</p>
      <Link
        href={failure.reason === "unauthenticated" ? "/login" : "/dashboard/commerce"}
        target="_top"
        className="mt-6 rounded-full bg-[#1a1714] px-5 py-2.5 text-[14px] font-semibold text-white"
      >
        {failure.reason === "unauthenticated" ? "Iniciar sesión" : "Volver a Commerce"}
      </Link>
    </div>
  );
}
