"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "./confirm-dialog";

/**
 * ¿Este clic sale de la página hacia otra sección del panel? Solo enlaces
 * internos, clic normal, misma pestaña. Lo demás (otra pestaña, descarga,
 * otro sitio, ancla de la misma página) sigue su curso: si sale del sitio,
 * lo cubre `beforeunload`.
 */
export function internalDestination(event: MouseEvent, location: Location): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const target = event.target as Element | null;
  const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!anchor) return null;
  if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, location.href);
  } catch {
    return null;
  }
  if (url.origin !== location.origin) return null;
  if (url.pathname === location.pathname && url.search === location.search) return null;
  return url.pathname + url.search + url.hash;
}

/**
 * Aviso de cambios sin guardar, en todo el panel:
 *  - cerrar o recargar la pestaña, o irse a otro sitio → aviso del navegador;
 *  - ir a otra sección del panel (menú, pestañas, enlaces) → confirmación
 *    propia antes de navegar.
 * Devuelve el diálogo para montarlo en el editor.
 */
export function useUnsavedChangesGuard(dirty: boolean, what = "estos cambios") {
  const router = useRouter();
  const [destination, setDestination] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    // En captura, antes que el <Link> de Next: el clic no llega a navegar.
    const onClick = (event: MouseEvent) => {
      const next = internalDestination(event, window.location);
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      setDestination(next);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  const cancel = useCallback(() => setDestination(null), []);
  const leave = useCallback(() => {
    const next = destination;
    setDestination(null);
    if (next) router.push(next);
  }, [destination, router]);

  return (
    <ConfirmDialog
      request={
        destination
          ? {
              title: "¿Salir sin guardar?",
              description: `Tenés ${what} sin guardar. Si salís ahora, se pierden.`,
              confirmLabel: "Salir sin guardar",
              tone: "danger",
              onConfirm: leave,
            }
          : null
      }
      busy={false}
      onConfirm={leave}
      onCancel={cancel}
    />
  );
}
