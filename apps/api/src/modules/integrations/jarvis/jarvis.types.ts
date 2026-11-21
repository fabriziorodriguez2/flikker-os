import type { Request } from 'express';

export interface JarvisCredentialContext {
  id: string;
  name: string;
  scopes: string[];
}

export interface JarvisRequest extends Request {
  jarvisCredential?: JarvisCredentialContext;
}
