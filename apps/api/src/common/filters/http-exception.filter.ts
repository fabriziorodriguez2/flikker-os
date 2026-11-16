import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? this.resolveMessage(exception)
        : 'Internal server error';

    const requestId = request.headers['x-request-id'] as string | undefined;
    const extra =
      exception instanceof HttpException ? this.resolveExtra(exception) : {};

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} → ${status}` +
          (requestId ? ` rid=${requestId}` : ''),
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json({
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
      ...extra,
      ...(requestId && { requestId }),
    });
  }

  /**
   * Datos estructurados que el cliente necesita para resolver un conflicto
   * (p. ej. el pedido con el precio nuevo). Solo dos claves, explícitas:
   * `code` (texto) y `details` (objeto). Nada más pasa del error al cliente.
   */
  private resolveExtra(exception: HttpException): {
    code?: string;
    details?: Record<string, unknown>;
  } {
    const response = exception.getResponse();
    if (typeof response !== 'object' || response === null) return {};
    const r = response as Record<string, unknown>;
    const details = r['details'];
    return {
      ...(typeof r['code'] === 'string' && { code: r['code'] }),
      ...(details !== null &&
        typeof details === 'object' &&
        !Array.isArray(details) && {
          details: details as Record<string, unknown>,
        }),
    };
  }

  private resolveMessage(exception: HttpException): string | string[] {
    const response = exception.getResponse();
    if (typeof response === 'string') return response;
    if (typeof response === 'object' && response !== null) {
      const r = response as Record<string, unknown>;
      if (Array.isArray(r['message'])) return r['message'] as string[];
      if (typeof r['message'] === 'string') return r['message'];
    }
    return exception.message;
  }
}
