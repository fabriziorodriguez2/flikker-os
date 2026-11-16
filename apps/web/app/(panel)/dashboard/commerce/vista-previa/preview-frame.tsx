"use client";

import { useRef, useState } from "react";
import { ExternalLink, Monitor, RotateCw, Smartphone } from "lucide-react";

type Device = "desktop" | "mobile";

/**
 * La tienda tal como la vería el público, dentro de un marco con ancho de
 * escritorio o de celular. La página interna (`/vista-previa-tienda`) usa la
 * misma sesión del panel (mismo dominio): no hay enlaces compartibles ni
 * tokens que viajen a otro dominio. Nunca se publica nada desde acá.
 */
export default function PreviewFrame() {
  const [device, setDevice] = useState<Device>("desktop");
  const frame = useRef<HTMLIFrameElement>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-[var(--panel-radius-card,16px)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[color:var(--panel-text)]">
            Vista previa · Tu tienda todavía no está publicada
          </p>
          <p className="mt-0.5 text-xs text-[color:var(--panel-text-muted)]">
            Solo vos la ves. Muestra los productos a la venta, con sus fotos, precios y disponibilidad de hoy. No se puede comprar.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div role="group" aria-label="Tamaño de pantalla" className="hidden rounded-[10px] border border-[color:var(--panel-border)] p-0.5 sm:inline-flex">
            {(
              [
                { key: "desktop", label: "Escritorio", icon: Monitor },
                { key: "mobile", label: "Celular", icon: Smartphone },
              ] as const
            ).map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                aria-pressed={device === key}
                onClick={() => setDevice(key)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                  device === key
                    ? "bg-[color:var(--panel-accent)] text-white"
                    : "text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)]"
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => frame.current?.contentWindow?.location.reload()}
            aria-label="Recargar vista previa"
            className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] border border-[color:var(--panel-border)] text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
          </button>
          <a
            href="/vista-previa-tienda"
            target="_blank"
            rel="noopener"
            className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-[color:var(--panel-border)] px-3 text-sm font-semibold text-[color:var(--panel-text)] hover:border-[color:var(--panel-border-strong)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            Abrir en pestaña
          </a>
        </div>
      </div>

      <div className="flex justify-center rounded-[20px] bg-[color:var(--panel-surface-muted,#eef0f6)] p-2 sm:p-4">
        <div
          className={`w-full overflow-hidden bg-white transition-[max-width] duration-300 ${
            device === "mobile"
              ? "max-w-[390px] rounded-[34px] border-[10px] border-[#1a1714] shadow-xl"
              : "max-w-full rounded-[14px] border border-[color:var(--panel-border)] shadow-sm"
          }`}
        >
          <iframe
            ref={frame}
            src="/vista-previa-tienda"
            title="Vista previa de tu tienda"
            className={`block w-full ${device === "mobile" ? "h-[760px]" : "h-[calc(100vh-260px)] min-h-[620px]"}`}
          />
        </div>
      </div>
    </div>
  );
}
