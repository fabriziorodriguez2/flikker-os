import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

const TOKEN_PATTERN = /^(fkj_[a-f0-9]{16})_([A-Za-z0-9_-]{43})$/;

export function createJarvisToken(pepper: string) {
  const prefix = `fkj_${randomBytes(8).toString('hex')}`;
  const token = `${prefix}_${randomBytes(32).toString('base64url')}`;
  return { token, prefix, hash: hashJarvisToken(token, pepper) };
}

export function parseJarvisToken(token: string) {
  const match = TOKEN_PATTERN.exec(token);
  return match ? { prefix: match[1] } : null;
}

export function hashJarvisToken(token: string, pepper: string) {
  return createHmac('sha256', pepper).update(token, 'utf8').digest('hex');
}

export function safeHashEqual(actual: string, expected: string) {
  const left = Buffer.from(actual, 'hex');
  const right = Buffer.from(expected, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
