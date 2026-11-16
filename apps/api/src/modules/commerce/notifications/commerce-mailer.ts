import { Logger } from '@nestjs/common';
import { EmailService } from '../../../jobs/email.service';

/**
 * C3.4 — Abstracción de emails transaccionales de Commerce.
 *
 * - `simulated` (por defecto, y siempre fuera de producción salvo pedido
 *   explícito): no envía nada; guarda en memoria una copia SIN el enlace de
 *   seguimiento ("bandeja de pruebas") para revisar en desarrollo y tests.
 * - `resend`: reutiliza el `EmailService` que ya usa Flikker. Solo con
 *   `COMMERCE_EMAIL_PROVIDER=resend`; en C3.4 no se activa en ningún entorno.
 *
 * El proveedor recibe una clave de idempotencia (el id de la notificación):
 * un reintento después de un corte no manda dos emails si el proveedor la
 * respeta (Resend lo hace con el encabezado Idempotency-Key).
 */

export const COMMERCE_MAILER = Symbol('COMMERCE_MAILER');

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
}

export interface MailResult {
  provider: string;
  providerMessageId: string | null;
}

/** Error que vale la pena reintentar (proveedor caído, límite, red). */
export class TransientMailError extends Error {
  constructor(readonly errorClass: string) {
    super(errorClass);
  }
}

export interface CommerceMailer {
  readonly name: string;
  send(message: MailMessage): Promise<MailResult>;
}

export interface SimulatedMail {
  to: string;
  subject: string;
  /** Texto con el enlace de seguimiento reemplazado: nunca se guarda el token. */
  text: string;
  idempotencyKey: string;
  at: Date;
}

export class SimulatedMailer implements CommerceMailer {
  readonly name = 'simulated';
  readonly inbox: SimulatedMail[] = [];
  /** Para tests: hace fallar los próximos envíos (proveedor caído). */
  failNext = 0;
  failPermanently = false;

  send(message: MailMessage): Promise<MailResult> {
    if (this.failPermanently) return Promise.reject(new Error('rejected'));
    if (this.failNext > 0) {
      this.failNext--;
      return Promise.reject(new TransientMailError('PROVIDER_UNAVAILABLE'));
    }
    // Idempotente como un proveedor real: misma clave, un solo mensaje.
    if (!this.inbox.some((m) => m.idempotencyKey === message.idempotencyKey)) {
      this.inbox.push({
        to: message.to,
        subject: message.subject,
        text: message.text.replace(
          /\/pedido\/[A-Za-z0-9_-]+/g,
          '/pedido/[enlace]',
        ),
        idempotencyKey: message.idempotencyKey,
        at: new Date(),
      });
      if (this.inbox.length > 200) this.inbox.shift();
    }
    return Promise.resolve({
      provider: this.name,
      providerMessageId: `sim-${message.idempotencyKey}`,
    });
  }
}

export class ResendMailer implements CommerceMailer {
  readonly name = 'resend';
  constructor(private readonly email: EmailService) {}

  async send(message: MailMessage): Promise<MailResult> {
    if (!this.email.isAvailable())
      throw new TransientMailError('PROVIDER_NOT_CONFIGURED');
    try {
      const payload = (await this.email.send({
        to: message.to,
        subject: message.subject,
        html: message.html,
      })) as { id?: string } | null;
      return { provider: this.name, providerMessageId: payload?.id ?? null };
    } catch (error) {
      const text = String((error as Error).message ?? '');
      // 429 y 5xx: transitorio. 4xx: el destinatario o el contenido no sirven.
      if (
        /\((429|5\d\d)\)/.test(text) ||
        /fetch failed|ECONN|ETIMEDOUT/i.test(text)
      ) {
        throw new TransientMailError('PROVIDER_UNAVAILABLE');
      }
      throw new Error('PROVIDER_REJECTED');
    }
  }
}

export function commerceMailerFromEnv(
  env: NodeJS.ProcessEnv,
  email: EmailService,
): CommerceMailer {
  if (env.COMMERCE_EMAIL_PROVIDER === 'resend') {
    new Logger('CommerceMailer').warn(
      'Emails de Commerce con Resend: envíos reales habilitados.',
    );
    return new ResendMailer(email);
  }
  return new SimulatedMailer();
}
