import { Logger } from '@nestjs/common';
import { appendFileSync } from 'fs';

/**
 * C5.2 — Envío del código de login de comprador.
 *
 * En esta fase NO existe un envío real: el proveedor de WhatsApp de Flikker no
 * está validado para autenticación (entrega, latencia, plantillas de OTP), y
 * eso queda documentado como bloqueante para producción. Modos:
 *   - `off` (por defecto): el login de comprador no está disponible; comprar
 *     como invitado sigue funcionando.
 *   - `simulated`: solo tests y desarrollo local. Nunca sale un mensaje. Con
 *     `NODE_ENV=production` se fuerza `off`.
 */
export const BUYER_OTP_SENDER = Symbol('BUYER_OTP_SENDER');

export interface BuyerOtpSender {
  readonly mode: 'simulated';
  send(input: {
    phoneE164: string;
    code: string;
    storeName: string;
  }): Promise<void>;
}

export type BuyerOtpMode = 'off' | 'simulated';

export function buyerOtpModeFromEnv(env: {
  NODE_ENV?: string;
  COMMERCE_BUYER_OTP_MODE?: string;
}): BuyerOtpMode {
  if (env.NODE_ENV === 'production') return 'off';
  return env.COMMERCE_BUYER_OTP_MODE === 'simulated' ? 'simulated' : 'off';
}

/**
 * Guarda los códigos en memoria (los tests los leen con `lastCodeFor`). Para
 * el recorrido local con navegador, `COMMERCE_OTP_SIMULATED_OUTBOX` puede
 * apuntar a un archivo local donde se agrega cada código. Nunca registra el
 * código en los logs.
 */
export class SimulatedBuyerOtpSender implements BuyerOtpSender {
  readonly mode = 'simulated' as const;
  private readonly logger = new Logger('SimulatedBuyerOtpSender');
  readonly sent: Array<{
    phoneE164: string;
    code: string;
    storeName: string;
    at: Date;
  }> = [];

  constructor(private readonly outboxFile: string | null = null) {}

  send(input: { phoneE164: string; code: string; storeName: string }) {
    this.sent.push({ ...input, at: new Date() });
    if (this.sent.length > 200) this.sent.shift();
    if (this.outboxFile) {
      try {
        appendFileSync(
          this.outboxFile,
          `${JSON.stringify({ phone: input.phoneE164, code: input.code, at: new Date().toISOString() })}\n`,
        );
      } catch {
        this.logger.warn(
          'No se pudo escribir el buzón local de códigos simulados.',
        );
      }
    }
    this.logger.log(
      `Código de comprador simulado (sin envío real) para ${maskPhone(input.phoneE164)}`,
    );
    return Promise.resolve();
  }

  lastCodeFor(phoneE164: string): string | null {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      if (this.sent[i].phoneE164 === phoneE164) return this.sent[i].code;
    }
    return null;
  }
}

export function buyerOtpSenderFromEnv(
  env: NodeJS.ProcessEnv,
): BuyerOtpSender | null {
  if (buyerOtpModeFromEnv(env) !== 'simulated') return null;
  const file = env.COMMERCE_OTP_SIMULATED_OUTBOX?.trim() || null;
  return new SimulatedBuyerOtpSender(file);
}

/** "+59899123456" → "+598 9•• ••• 456". */
export function maskPhone(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, '');
  if (digits.length < 7) return '•••';
  const country = phoneE164.startsWith('+598')
    ? '+598'
    : `+${digits.slice(0, digits.length - 8)}`;
  const local = digits.slice(country.length - 1);
  return `${country} ${local.slice(0, 1)}•• ••• ${local.slice(-3)}`;
}
