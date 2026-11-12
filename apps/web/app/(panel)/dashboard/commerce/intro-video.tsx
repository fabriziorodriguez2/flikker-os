import { Clapperboard, ShoppingBag, Stamp, Truck } from "lucide-react";

/**
 * Video de presentación de Commerce (35–45 s). Nunca arranca solo ni con
 * audio: el dueño decide darle play. Sin archivo configurado se muestra una
 * portada que dice la verdad ("en preparación") en vez de un botón de play
 * que no hace nada.
 */
export default function IntroVideo({
  src,
  poster,
  captions,
}: {
  src: string | null;
  poster: string | null;
  captions: string | null;
}) {
  return (
    <div className="relative aspect-video w-full max-w-full overflow-hidden rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-muted)] shadow-[var(--panel-card-shadow)]">
      {src ? (
        <video
          className="h-full w-full bg-black object-cover"
          controls
          preload="metadata"
          playsInline
          poster={poster ?? undefined}
          aria-label="Video: cómo funciona Flikker Commerce"
        >
          <source src={src} />
          {captions ? (
            <track
              kind="captions"
              src={captions}
              srcLang="es"
              label="Español"
              default
            />
          ) : null}
          Tu navegador no puede reproducir este video.
        </video>
      ) : (
        <VideoCover />
      )}
    </div>
  );
}

function VideoCover() {
  return (
    <div
      role="img"
      aria-label="Portada de Flikker Commerce: tienda online, pedidos y sellos conectados. El video está en preparación."
      className="relative flex h-full w-full flex-col justify-between bg-[linear-gradient(135deg,#5C6BC0_0%,#7E57C2_55%,#9C7BDB_100%)] p-5 text-white sm:p-7"
    >
      <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-white/18 px-3 py-1 text-[11px] font-semibold backdrop-blur-sm">
        <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
        Video en preparación
      </span>
      <div className="flex flex-wrap items-end gap-2.5 sm:gap-3">
        {[
          { icon: ShoppingBag, text: "Tu tienda" },
          { icon: Truck, text: "Pedidos y entregas" },
          { icon: Stamp, text: "Sellos por compra" },
        ].map(({ icon: Icon, text }) => (
          <span
            key={text}
            className="inline-flex items-center gap-2 rounded-[12px] bg-white/95 px-3 py-2 text-xs font-semibold text-[#3B3F7A] shadow-[0_6px_18px_rgba(30,20,70,0.18)]"
          >
            <Icon className="h-4 w-4 text-[#5C6BC0]" aria-hidden="true" />
            {text}
          </span>
        ))}
      </div>
    </div>
  );
}
