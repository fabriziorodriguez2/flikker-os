import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { INestApplication, RequestMethod } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { JarvisAuthGuard } from './jarvis-auth.guard';
import { JarvisIntegrationController } from './jarvis-integration.controller';
import { JarvisIntegrationService } from './jarvis-integration.service';

describe('JarvisIntegrationController contract', () => {
  it('defines the dedicated 30 requests/minute rate limit', () => {
    expect(
      Reflect.getMetadata(
        'THROTTLER:LIMITdefault',
        JarvisIntegrationController,
      ),
    ).toBe(30);
    expect(
      Reflect.getMetadata('THROTTLER:TTLdefault', JarvisIntegrationController),
    ).toBe(60_000);
  });

  it('rate-limits before authenticating, including invalid-token attempts', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, JarvisIntegrationController),
    ).toEqual([ThrottlerGuard, JarvisAuthGuard]);
  });

  it('exposes no write operations to integration credentials', () => {
    const methods = Object.getOwnPropertyNames(
      JarvisIntegrationController.prototype,
    )
      .filter((name) => name !== 'constructor')
      .map((name) => {
        return Reflect.getMetadata(
          METHOD_METADATA,
          JarvisIntegrationController.prototype[
            name as keyof JarvisIntegrationController
          ],
        ) as RequestMethod | undefined;
      });
    expect(methods).not.toContain(RequestMethod.POST);
    expect(methods).not.toContain(RequestMethod.PUT);
    expect(methods).not.toContain(RequestMethod.PATCH);
    expect(methods).not.toContain(RequestMethod.DELETE);
    expect(methods.every((method) => method === RequestMethod.GET)).toBe(true);
  });

  it('requires both cross-business and metrics scopes for activity', () => {
    const activity = Object.getOwnPropertyDescriptor(
      JarvisIntegrationController.prototype,
      'activity',
    )?.value as object;
    expect(Reflect.getMetadata('jarvis:scopes', activity)).toEqual([
      'businesses:read',
      'metrics:read',
    ]);
  });
});

describe('JarvisIntegrationController rate limiting', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 30 }])],
      controllers: [JarvisIntegrationController],
      providers: [
        {
          provide: JarvisIntegrationService,
          useValue: {
            health: () => ({ status: 'ok' }),
          },
        },
      ],
    })
      .overrideGuard(JarvisAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          context.switchToHttp().getRequest().jarvisCredential = {
            id: 'rate-test-credential',
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => app?.close());

  it('returns 429 after 30 requests from one source IP in a minute', async () => {
    for (let i = 0; i < 30; i++) {
      await request(app.getHttpServer())
        .get('/integrations/jarvis/v1/health')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/integrations/jarvis/v1/health')
      .expect(429);
  });
});
