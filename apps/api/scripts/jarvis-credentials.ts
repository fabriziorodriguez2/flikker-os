import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { JARVIS_SCOPES } from '../src/modules/integrations/jarvis/jarvis.constants';
import { createJarvisToken } from '../src/modules/integrations/jarvis/jarvis-token';

async function main() {
  const connectionString = process.env.DATABASE_URL;
  const pepper = process.env.JARVIS_TOKEN_PEPPER?.trim();
  if (!connectionString) throw new Error('DATABASE_URL is required');
  if (!pepper || pepper.length < 32)
    throw new Error('JARVIS_TOKEN_PEPPER must contain at least 32 characters');

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'create') {
      const name = option(args, '--name');
      if (!name) throw new Error('--name is required');
      const tokenFile = option(args, '--token-file');
      if (!tokenFile)
        throw new Error(
          '--token-file is required so the token is never printed to logs',
        );
      const requested = (option(args, '--scopes') ?? JARVIS_SCOPES.join(','))
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean);
      const invalid = requested.filter(
        (scope) =>
          !JARVIS_SCOPES.includes(scope as (typeof JARVIS_SCOPES)[number]),
      );
      if (invalid.length)
        throw new Error(`Unknown scopes: ${invalid.join(', ')}`);
      const expires = option(args, '--expires-at');
      const expiresAt = expires ? new Date(expires) : null;
      if (expiresAt && !Number.isFinite(expiresAt.getTime()))
        throw new Error('--expires-at must be an ISO-8601 date');
      if (expiresAt && expiresAt <= new Date())
        throw new Error('--expires-at must be in the future');
      const generated = createJarvisToken(pepper);
      const credential = await prisma.integrationCredential.create({
        data: {
          name,
          tokenPrefix: generated.prefix,
          tokenHash: generated.hash,
          scopes: requested,
          expiresAt,
        },
        select: { id: true, name: true, scopes: true, expiresAt: true },
      });
      try {
        writeFileSync(resolve(tokenFile), generated.token, {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        });
        process.stdout.write(
          `${JSON.stringify(credential, null, 2)}\n` +
            'Credential created; token written once to the requested file.\n',
        );
      } catch (error) {
        await prisma.integrationCredential.update({
          where: { id: credential.id },
          data: { revokedAt: new Date() },
        });
        throw new Error(
          `Token file could not be created; the new credential was revoked: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return;
    }
    if (command === 'revoke') {
      const id = option(args, '--id');
      if (!id) throw new Error('--id is required');
      const result = await prisma.integrationCredential.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!result.count) throw new Error('Active credential not found');
      process.stdout.write(`Revoked credential ${id}\n`);
      return;
    }
    if (command === 'list') {
      const rows = await prisma.integrationCredential.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          tokenPrefix: true,
          scopes: true,
          expiresAt: true,
          revokedAt: true,
          lastUsedAt: true,
          createdAt: true,
        },
      });
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
      return;
    }
    throw new Error(
      'Usage: jarvis:credentials -- create --name NAME [--scopes a,b] [--expires-at ISO] [--token-file PATH] | revoke --id ID | list',
    );
  } finally {
    await prisma.$disconnect();
  }
}

function option(args: string[], name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
