import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JarvisAuthGuard } from './jarvis-auth.guard';
import { createJarvisToken } from './jarvis-token';

describe('JarvisAuthGuard', () => {
  const pepper = 'p'.repeat(48);
  const generated = createJarvisToken(pepper);
  const credential = {
    id: 'credential-1',
    name: 'Jarvis local',
    tokenPrefix: generated.prefix,
    tokenHash: generated.hash,
    scopes: ['businesses:read'],
    expiresAt: null,
    revokedAt: null,
  };
  let request: any;
  let prisma: any;
  let reflector: Reflector;
  let guard: JarvisAuthGuard;

  beforeEach(() => {
    process.env.JARVIS_INTEGRATION_ENABLED = 'true';
    process.env.JARVIS_TOKEN_PEPPER = pepper;
    request = {
      method: 'GET',
      url: '/integrations/jarvis/v1/businesses',
      originalUrl: '/integrations/jarvis/v1/businesses?search=secret',
      ip: '127.0.0.1',
      headers: { authorization: `Bearer ${generated.token}` },
    };
    prisma = {
      integrationCredential: {
        findUnique: jest.fn().mockResolvedValue(credential),
        update: jest.fn().mockReturnValue(Promise.resolve({})),
      },
      integrationAccessLog: {
        create: jest.fn().mockReturnValue(Promise.resolve({})),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(['businesses:read']),
    } as any;
    guard = new JarvisAuthGuard(prisma, reflector);
  });

  afterAll(() => {
    delete process.env.JARVIS_INTEGRATION_ENABLED;
    delete process.env.JARVIS_TOKEN_PEPPER;
  });

  it('authenticates a valid scoped token and does not persist the token', async () => {
    await expect(guard.canActivate(context(request))).resolves.toBe(true);
    expect(request.jarvisCredential).toEqual({
      id: credential.id,
      name: credential.name,
      scopes: credential.scopes,
    });
    expect(JSON.stringify(prisma.$transaction.mock.calls)).not.toContain(
      generated.token,
    );
  });

  it('rejects an incorrect token', async () => {
    request.headers.authorization =
      'Bearer fkj_0000000000000000_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    prisma.integrationCredential.findUnique.mockResolvedValue(null);
    await expect(guard.canActivate(context(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a revoked token', async () => {
    prisma.integrationCredential.findUnique.mockResolvedValue({
      ...credential,
      revokedAt: new Date(),
    });
    await expect(guard.canActivate(context(request))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects insufficient scopes', async () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue([
      'billing:read',
    ]);
    await expect(guard.canActivate(context(request))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('fails closed when the integration is disabled', async () => {
    process.env.JARVIS_INTEGRATION_ENABLED = 'false';
    await expect(guard.canActivate(context(request))).rejects.toMatchObject({
      status: 503,
    });
  });

  it('stores only the URL path in access audit, excluding query values', async () => {
    await guard.canActivate(context(request));
    const transaction = prisma.$transaction.mock.calls[0][0];
    expect(transaction).toHaveLength(2);
    expect(prisma.integrationAccessLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          path: '/integrations/jarvis/v1/businesses',
        }),
      }),
    );
  });
});

function context(request: any) {
  return {
    switchToHttp: () => ({ getRequest: () => request as unknown }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}
