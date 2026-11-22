/** C5.1 — Commerce → Fidelización: tipos y textos (sin React, para testear). */

export interface LoyaltyReview {
  id: string;
  reason: "REWARD_ALREADY_UNLOCKED" | "REWARD_ALREADY_REDEEMED" | string | null;
  reversalReason: string;
  reversedAt: string | null;
  localDay: string | null;
  order: { id: string; number: number; total: string };
  customer: { id: string; name: string } | null;
}

export interface LoyaltyView {
  store: { stampsEnabled: boolean; minAmount: string | null; currency: string | null } | null;
  pass: { active: boolean; rewardName: string | null };
  reviews: LoyaltyReview[];
}

export const REVIEW_COPY: Record<string, { title: string; text: string }> = {
  REWARD_ALREADY_UNLOCKED: {
    title: "Premio desbloqueado con una compra devuelta",
    text: "La compra que completó la tarjeta se devolvió. El premio sigue disponible: decidí si lo entregás igual.",
  },
  REWARD_ALREADY_REDEEMED: {
    title: "Premio ya canjeado con una compra devuelta",
    text: "El cliente ya canjeó el premio que ayudó a desbloquear una compra devuelta. Solo queda registrado.",
  },
};

export function reviewCopy(reason: string | null) {
  return (
    REVIEW_COPY[reason ?? ""] ?? {
      title: "Compra devuelta para revisar",
      text: "Una compra que sumó un sello se devolvió.",
    }
  );
}

export const REVERSAL_TEXT: Record<string, string> = {
  FULL_REFUND: "Devolución total",
  PARTIAL_REFUND_BELOW_MINIMUM: "Devolución parcial: quedó debajo del mínimo",
};

/** "250", "250,5", "250.50" → "250.50". Vacío → null. Inválido → undefined. */
export function parseMinAmount(raw: string): string | null | undefined {
  const value = raw.trim().replace(",", ".");
  if (value === "") return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) return undefined;
  const [int, frac = ""] = value.split(".");
  return `${Number(int)}.${(frac + "00").slice(0, 2)}`;
}

export function money(amount: string, currency: string | null) {
  const n = Number(amount);
  const formatted = Number.isFinite(n)
    ? n.toLocaleString("es-UY", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })
    : amount;
  return currency ? `${currency} ${formatted}` : formatted;
}

export function dayLabel(localDay: string | null) {
  if (!localDay) return "";
  const [y, m, d] = localDay.split("-");
  return `${d}/${m}/${y}`;
}
