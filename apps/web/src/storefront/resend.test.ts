import { retryAfterOf, waitText } from "./resend";

describe("espera para pedir otro código", () => {
  it("sale del servidor: cuerpo del 200, detalle del 429 o Retry-After; nada inventado", () => {
    expect(retryAfterOf(200, { retryAfterSeconds: 60 }, null)).toBe(60);
    expect(retryAfterOf(429, { details: { retryAfterSeconds: 3000 } }, "5")).toBe(3000);
    expect(retryAfterOf(429, { message: "ThrottlerException" }, "540")).toBe(540);
    expect(retryAfterOf(429, null, null)).toBeNull();
    expect(retryAfterOf(200, { retryAfterSeconds: "x" }, "9")).toBeNull();
    expect(retryAfterOf(200, { retryAfterSeconds: -1 }, null)).toBeNull();
  });
  it("texto", () => {
    expect(waitText(45)).toBe("45 s");
    expect(waitText(60)).toBe("1:00");
    expect(waitText(3000)).toBe("50 minutos");
  });
});
