import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHmac } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { JARVIS_SCOPES_KEY, type JarvisScope } from './jarvis.constants';
import {
  hashJarvisToken,
  parseJarvisToken,
  safeHashEqual,
} from './jarvis-token';
import type { JarvisRequest } from './jarvis.types';

@Injectable()
export class JarvisAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<JarvisRequest>();
    const pepper = process.env.JARVIS_TOKEN_PEPPER?.trim();
    if (
      process.env.JARVIS_INTEGRATION_ENABLED !== 'true' ||
      !pepper ||
      pepper.length < 32
    ) {
      await this.audit(request, null, 'DISABLED', 503, pepper);
      throw new ServiceUnavailableException('Jarvis integration is disabled');
    }

    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7).trim()
      : '';
    const parsed = parseJarvisToken(token);
    if (!parsed) {
      await this.audit(request, null, 'INVALID_TOKEN', 401, pepper);
      throw new UnauthorizedException('Invalid integration credential');
    }

    const credential = await this.prisma.integrationCredential.findUnique({
      where: { tokenPrefix: parsed.prefix },
    });
    const hash = hashJarvisToken(token, pepper);
    if (!credential || !safeHashEqual(hash, credential.tokenHash)) {
      await this.audit(
        request,
        credential?.id ?? null,
        'INVALID_TOKEN',
        401,
        pepper,
      );
      throw new UnauthorizedException('Invalid integration credential');
    }
    const now = new Date();
    if (credential.revokedAt) {
      await this.audit(request, credential.id, 'REVOKED', 401, pepper);
      throw new UnauthorizedException('Integration credential revoked');
    }
    if (credential.expiresAt && credential.expiresAt <= now) {
      await this.audit(request, credential.id, 'EXPIRED', 401, pepper);
      throw new UnauthorizedException('Integration credential expired');
    }

    const required =
      this.reflector.getAllAndOverride<JarvisScope[]>(JARVIS_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (required.some((scope) => !credential.scopes.includes(scope))) {
      await this.audit(
        request,
        credential.id,
        'INSUFFICIENT_SCOPE',
        403,
        pepper,
      );
      throw new ForbiddenException('Insufficient integration scope');
    }

    request.jarvisCredential = {
      id: credential.id,
      name: credential.name,
      scopes: credential.scopes,
    };
    await this.prisma.$transaction([
      this.prisma.integrationCredential.update({
        where: { id: credential.id },
        data: { lastUsedAt: now },
      }),
      this.prisma.integrationAccessLog.create({
        data: {
          credentialId: credential.id,
          method: request.method,
          path: this.safePath(request),
          outcome: 'ALLOWED',
          ipHash: this.ipHash(request.ip, pepper),
        },
      }),
    ]);
    return true;
  }

  private async audit(
    request: JarvisRequest,
    credentialId: string | null,
    outcome: string,
    statusCode: number,
    pepper?: string,
  ) {
    try {
      await this.prisma.integrationAccessLog.create({
        data: {
          credentialId,
          method: request.method,
          path: this.safePath(request),
          outcome,
          statusCode,
          ipHash: pepper ? this.ipHash(request.ip, pepper) : null,
        },
      });
    } catch {
      // Authentication must fail closed even if its audit sink is unavailable.
    }
  }

  private safePath(request: JarvisRequest) {
    return (request.originalUrl || request.url || '')
      .split('?')[0]
      .slice(0, 500);
  }

  private ipHash(ip: string | undefined, pepper: string) {
    return ip
      ? createHmac('sha256', pepper).update(ip, 'utf8').digest('hex')
      : null;
  }
}
