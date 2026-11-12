import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CommercePresentation from "./commerce-presentation";
import IntroVideo from "./intro-video";
import {
  commerceScreen,
  setupProgress,
  statusLabel,
} from "./commerce-view";

const render = (props: Partial<React.ComponentProps<typeof CommercePresentation>> = {}) =>
  renderToStaticMarkup(
    <CommercePresentation
      offer={null}
      starting={false}
      error={null}
      onStart={() => undefined}
      {...props}
    />,
  );

describe("Commerce — qué pantalla ve el dueño", () => {
  it("desactivada: presentación, nunca un formulario directo", () => {
    expect(commerceScreen("DISABLED")).toBe("presentation");
  });

  it("en configuración retoma el onboarding; configurada abre la administración", () => {
    expect(commerceScreen("SETUP_IN_PROGRESS")).toBe("setup");
    expect(commerceScreen("CONFIGURED_UNPUBLISHED")).toBe("admin");
    expect(statusLabel("CONFIGURED_UNPUBLISHED")).toBe(
      "Configurada · Pendiente de publicación",
    );
  });

  it("progreso del onboarding acotado a 6 pasos", () => {
    expect(setupProgress(1)).toMatchObject({ current: 1, percent: 0, label: "Paso 1 de 6" });
    expect(setupProgress(4)).toMatchObject({ current: 4, percent: 50 });
    expect(setupProgress(99)).toMatchObject({ current: 6 });
  });
});

describe("Presentación comercial de Commerce", () => {
  it("título, descripción, tres ventajas y el CTA", () => {
    const html = render();
    expect(html).toContain("Tu negocio, ahora también online.");
    expect(html).toContain(
      "Creá tu propia tienda, recibí pedidos directamente y premiá a tus clientes por cada compra.",
    );
    expect(html).toContain("Tu propia tienda online");
    expect(html).toContain("Pedidos y entregas desde Flikker");
    expect(html).toContain("Compras conectadas a sellos y beneficios");
    expect(html).toContain("Crear mi tienda");
  });

  it("sin demo navegable real no ofrece \"Ver tienda de ejemplo\"", () => {
    expect(render()).not.toContain("Ver tienda de ejemplo");
  });

  it("sin precio definido no inventa uno; con oferta la muestra", () => {
    expect(render()).not.toContain("UYU");
    expect(
      render({ offer: { label: "Incluido en tu plan", priceAmount: 990, currency: "UYU" } }),
    ).toContain("UYU 990");
  });
});

describe("Video de presentación", () => {
  it("con archivo: controles, sin autoplay ni audio automático, con subtítulos", () => {
    const html = renderToStaticMarkup(
      <IntroVideo src="/commerce.mp4" poster="/poster.jpg" captions="/es.vtt" />,
    );
    expect(html).toContain("controls");
    expect(html).not.toContain("autoplay");
    expect(html).toContain('kind="captions"');
    expect(html).toContain('poster="/poster.jpg"');
  });

  it("sin archivo: portada honesta, sin simular un reproductor", () => {
    const html = renderToStaticMarkup(<IntroVideo src={null} poster={null} captions={null} />);
    expect(html).not.toContain("<video");
    expect(html).toContain("Video en preparación");
    expect(html).not.toMatch(/play/i);
  });
});
