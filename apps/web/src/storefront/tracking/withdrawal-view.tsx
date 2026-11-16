"use client";

import { useId, useState } from "react";
import { Check } from "lucide-react";
import type { RequestReceipt, StorefrontLinks } from "../contract";

const field =
  "h-12 w-full rounded-[14px] bg-[var(--sf-surface)] px-3.5 text-[15px] ring-1 ring-black/15 focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]";

/**
 * C3.4 — Botón de arrepentimiento (Ley 20.531, art. 108, desde el
 * 1/1/2027; antes, Ley 17.250 art. 16). No exige cuenta ni motivo. Solo crea
 * la solicitud si el número y el contacto coinciden con un pedido real de
 * esta tienda; el comprobante sale con fecha y hora. Nunca se rechaza solo:
 * la decide una persona del comercio.
 */
export default function WithdrawalView({ links, storeName, preview }: { links: StorefrontLinks; storeName: string; preview: boolean }) {
  const id = useId();
  const [number, setNumber] = useState("");
  const [contact, setContact] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RequestReceipt | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{1,8}$/.test(number.trim()) || contact.trim().length < 6) {
      setError("Completá el número de pedido y el celular o email con que compraste.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(links.withdrawalApi, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
        body: JSON.stringify({ number: Number(number.trim()), contact: contact.trim(), ...(message.trim() ? { message: message.trim() } : {}) }),
      });
      const data = (await res.json().catch(() => null)) as { receipt?: RequestReceipt; message?: string } | null;
      if (res.ok && data?.receipt) setReceipt(data.receipt);
      else setError(res.status === 429 ? "Demasiados intentos. Esperá un minuto." : (data?.message ?? "No pudimos registrar tu solicitud."));
    } catch {
      setError("Sin conexión. Probá de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[620px] px-4 pb-12 pt-8 sm:px-6">
      <h1 className="sf-display text-[28px] font-semibold tracking-[-0.02em] sm:text-[32px]">Botón de arrepentimiento</h1>
      <p className="mt-2 text-[15px] text-[#3d3731]">
        Si compraste en {storeName}, podés arrepentirte de la compra. No necesitás cuenta ni explicar el motivo: completá los datos de tu pedido y te damos un comprobante con fecha y hora.
      </p>
      <p className="mt-2 text-[13.5px] text-[#5e574f]">
        Desde el 1.º de enero de 2027 el plazo es de 10 días corridos (Ley 20.531, art. 108); para compras anteriores rige el plazo de 5 días hábiles. Si el plazo pasó o el producto tiene una excepción legal, igual podés enviarla: la revisa una persona del comercio.
      </p>
      {preview ? <p className="mt-3 rounded-[12px] bg-amber-100 px-3 py-2 text-[13px] text-amber-900">Vista previa: funciona con los pedidos de prueba.</p> : null}

      {receipt ? (
        <section role="status" className="mt-6 rounded-[18px] bg-[#eaf6ef] p-5 text-[15px] text-[#1d5b3a]">
          <p className="flex items-center gap-2 font-semibold">
            <Check className="h-5 w-5" aria-hidden="true" />
            Recibimos tu solicitud
          </p>
          <p className="mt-2">
            Comprobante <strong className="tabular-nums">{receipt.receiptNumber}</strong>
          </p>
          <p>{new Date(receipt.createdAt).toLocaleString("es-UY")}</p>
          <p className="mt-2 text-[14px]">Guardá este número. El comercio te va a responder.</p>
        </section>
      ) : (
        <form onSubmit={submit} className="mt-6 grid gap-4" noValidate>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-n`} className="text-[14px] font-semibold">
              Número de pedido
            </label>
            <input id={`${id}-n`} inputMode="numeric" autoComplete="off" className={field} value={number} onChange={(e) => setNumber(e.target.value.replace(/[^\d]/g, ""))} placeholder="Por ejemplo, 1043" />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-c`} className="text-[14px] font-semibold">
              Celular o email con que compraste
            </label>
            <input id={`${id}-c`} autoComplete="off" className={field} value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-m`} className="text-[14px] font-semibold">
              Mensaje (opcional)
            </label>
            <textarea id={`${id}-m`} rows={3} maxLength={500} className={`${field} h-auto py-2`} value={message} onChange={(e) => setMessage(e.target.value)} />
          </div>
          {error ? (
            <p role="alert" className="text-[14px] font-medium text-[#9a3412]">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy}
            className="inline-flex h-12 items-center justify-center rounded-full bg-[var(--sf-accent)] px-6 text-[15px] font-semibold text-[var(--sf-on-accent)] hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 disabled:opacity-45"
          >
            {busy ? "Enviando…" : "Enviar mi arrepentimiento"}
          </button>
        </form>
      )}
    </div>
  );
}
