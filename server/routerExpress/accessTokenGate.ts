import type { RequestHandler } from 'express';
import { authenticateAccessToken, managedCredential, recordAccessTokenUse, tokenCan } from '../lib/accessTokens';

type AccessIdentity = NonNullable<Awaited<ReturnType<typeof authenticateAccessToken>>>;
const identities = new WeakMap<object, AccessIdentity>();

export function getApiAccessIdentity(req: object) {
  return identities.get(req);
}

export const managedApiGate: RequestHandler = async (req, res, next) => {
  const credential = managedCredential(req);
  if (!credential) return next();
  try {
    const identity = await authenticateAccessToken(credential);
    if (!identity) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const access = identity.managedAccess;
    const upload = req.method === 'POST' && /^\/file\/upload\/?$/i.test(req.path) && tokenCan(access, 'upload');
    if (!access.channels.includes('api') || (!upload && !/^\/(trpc|v1)(\/|$)/i.test(req.path))) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    identities.set(req, identity);
    await recordAccessTokenUse(identity.managedAccess, identity.previousUse);
    next();
  } catch (error) {
    next(error);
  }
};
