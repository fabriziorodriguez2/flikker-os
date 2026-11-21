import { SetMetadata } from '@nestjs/common';

export const JARVIS_SCOPES = [
  'health:read',
  'businesses:read',
  'metrics:read',
  'subscriptions:read',
  'billing:read',
  'product:read',
] as const;

export type JarvisScope = (typeof JARVIS_SCOPES)[number];
export const JARVIS_SCOPES_KEY = 'jarvis:scopes';
export const JarvisScopes = (...scopes: JarvisScope[]) =>
  SetMetadata(JARVIS_SCOPES_KEY, scopes);
export const JARVIS_CONTRACT_VERSION = '1.0.0';
