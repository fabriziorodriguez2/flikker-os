import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PublicMessagingService } from '../public/public-messaging.service';
import {
  FlikkerAccountVerificationsRepository,
  VERIFICATION_MAX_ATTEMPTS,
} from './flikker-account-verifications.repository';
import { FlikkerAccountSessionsRepository } from './flikker-account-sessions.repository';
import { FlikkerAccountService } from './flikker-account.service';
import {
  createTestBusiness,
  makeTestSuffix,
} from '../reviews/reviews.test-helpers';

/**
 * C5.3 (tanda 1) — OTP de Mi Flikker endurecido. Antes, `verify` leía,
 * comparaba con `===` y después sumaba el intento y consumía sin condición:
 * N confirmaciones simultáneas podían superar el máximo de intentos y dos
 * confirmaciones correctas emitían dos sesiones. Ahora usa el mismo
 * mecanismo que la tienda (`verifyScoped`). Contra Postgres local.
 */
describe('FlikkerAccountVerificationsRepository — Mi Flikker endurecido (integration)', () => {
  let prisma: PrismaService;
  let repo: FlikkerAccountVerificationsRepository;
  let service: FlikkerAccountService;
  const phones: string[] = [];
  const businessIds: string[] = [];

  function newPhone() {
    const p = `+598${Math.floor(90_000_000 + Math.random() * 9_999_999)}`;
    phones.push(p);
    return p;
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PrismaService,
        FlikkerAccountVerificationsRepository,
        FlikkerAccountSessionsRepository,
        FlikkerAccountService,
        {
          provide: PublicMessagingService,
          useValue: {
            sendVerificationCode: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();
    prisma = module.get(PrismaService);
    repo = module.get(FlikkerAccountVerificationsRepository);
    service = module.get(FlikkerAccountService);
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.flikkerAccountVerification.deleteMany({
      where: { phoneE164: { in: phones } },
    });
    await prisma.flikkerAccountSession.deleteMany({
      where: { flikkerAccount: { phoneE164: { in: phones } } },
    });
    await prisma.flikkerAccount.deleteMany({
      where: { phoneE164: { in: phones } },
    });
    await prisma.commerceStore.deleteMany({
      where: { businessId: { in: businessIds } },
    });
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
    await prisma.$disconnect();
  });

  function wrong(code: string) {
    return code === '000000' ? '111111' : '000000';
  }

  it('código correcto → true; reutilizado → false', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    expect(await repo.verify(phone, code!)).toBe(true);
    expect(await repo.verify(phone, code!)).toBe(false);
  });

  it('código incorrecto → false y suma un intento', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    expect(await repo.verify(phone, wrong(code!))).toBe(false);
    const row = await prisma.flikkerAccountVerification.findFirstOrThrow({
      where: { phoneE164: phone },
    });
    expect(row.attempts).toBe(1);
    expect(row.consumedAt).toBeNull();
    expect(await repo.verify(phone, code!)).toBe(true);
  });

  it('vencido → false aunque el código sea correcto', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    const later = new Date(Date.now() + 11 * 60_000);
    expect(await repo.verify(phone, code!, later)).toBe(false);
  });

  it('agotados los intentos, el código correcto ya no sirve', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    for (let i = 0; i < VERIFICATION_MAX_ATTEMPTS; i++) {
      expect(await repo.verify(phone, wrong(code!))).toBe(false);
    }
    expect(await repo.verify(phone, code!)).toBe(false);
  });

  it('12 intentos incorrectos en paralelo nunca superan el máximo', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => repo.verify(phone, wrong(code!))),
    );
    expect(results.every((r) => r === false)).toBe(true);
    const row = await prisma.flikkerAccountVerification.findFirstOrThrow({
      where: { phoneE164: phone },
    });
    expect(row.attempts).toBe(VERIFICATION_MAX_ATTEMPTS);
    expect(await repo.verify(phone, code!)).toBe(false);
  });

  it('10 confirmaciones correctas en paralelo → una sola gana', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => repo.verify(phone, code!)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('servicio: dos confirmaciones simultáneas emiten UNA sesión', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    const settled = await Promise.allSettled([
      service.verifyAndIssueSession(phone, code!),
      service.verifyAndIssueSession(phone, code!),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const rejected = settled.find((s) => s.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(
      UnauthorizedException,
    );
    expect(
      await prisma.flikkerAccountSession.count({
        where: { flikkerAccount: { phoneE164: phone } },
      }),
    ).toBe(1);
  });

  it('formato inválido → false sin consumir intentos', async () => {
    const phone = newPhone();
    const { code } = await repo.start(phone);
    expect(await repo.verify(phone, '12ab56')).toBe(false);
    expect(await repo.verify(phone, `${code!}0`)).toBe(false);
    const row = await prisma.flikkerAccountVerification.findFirstOrThrow({
      where: { phoneE164: phone },
    });
    expect(row.attempts).toBe(0);
  });

  describe('separación central / tienda', () => {
    let storeId: string;

    beforeAll(async () => {
      const business = await createTestBusiness(
        prisma,
        `otp-${makeTestSuffix()}`,
      );
      businessIds.push(business.id);
      const store = await prisma.commerceStore.create({
        data: { businessId: business.id },
      });
      storeId = store.id;
    });

    it('un código de tienda no abre Mi Flikker', async () => {
      const phone = newPhone();
      const { code } = await repo.startForStore(phone, storeId);
      expect(await repo.verify(phone, code!)).toBe(false);
      expect(await repo.verifyForStore(phone, storeId, code!)).toBe(true);
    });

    it('un código de Mi Flikker no abre una tienda', async () => {
      const phone = newPhone();
      const { code } = await repo.start(phone);
      expect(await repo.verifyForStore(phone, storeId, code!)).toBe(false);
      expect(await repo.verify(phone, code!)).toBe(true);
    });
  });
});
