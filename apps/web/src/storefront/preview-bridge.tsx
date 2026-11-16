"use client";

import { useEffect, useState } from "react";
import type { StorefrontData, StorefrontLinks, StorefrontProductData } from "./contract";
import {
  applyDraft,
  applyDraftToProduct,
  isDraftMessage,
  READY_MESSAGE,
  type DesignDraft,
} from "./design-draft";
import { getStorefrontTheme } from "./themes/registry";

/**
 * Vista previa (C2.5): dibuja la tienda con lo GUARDADO y, si el editor de
 * Diseño (la ventana padre, mismo origen) manda cambios en edición, los
 * aplica al instante sin guardarlos. Mensajes de cualquier otro origen o
 * ventana se ignoran. Abierta sola (sin editor), muestra lo guardado.
 */
type Props =
  | { kind: "home"; data: StorefrontData; links: StorefrontLinks }
  | { kind: "product"; data: StorefrontProductData; links: StorefrontLinks };

export default function PreviewBridge(props: Props) {
  const [draft, setDraft] = useState<DesignDraft | null>(null);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== window.parent || window.parent === window) return;
      if (isDraftMessage(event.data)) setDraft(event.data.draft);
    }
    window.addEventListener("message", onMessage);
    // Avisar al editor que la página está lista (también al navegar dentro de la vista previa).
    if (window.parent !== window) window.parent.postMessage({ type: READY_MESSAGE }, window.location.origin);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (props.kind === "home") {
    const data = draft ? applyDraft(props.data, draft) : props.data;
    const theme = getStorefrontTheme(data.design.theme.key);
    return <theme.Home data={data} links={props.links} />;
  }
  const data = draft ? applyDraftToProduct(props.data, draft) : props.data;
  const theme = getStorefrontTheme(data.design.theme.key);
  return <theme.Product data={data} links={props.links} />;
}
