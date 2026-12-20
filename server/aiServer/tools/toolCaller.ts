import { userCaller } from '@server/routerTrpc/_app';
import { verifyToken } from '@server/lib/helper';
import { authenticateAccessToken, isManagedToken } from '../../lib/accessTokens';

type RuntimeContextLike = { get: (key: string) => unknown } | undefined;

/**
 * Builds the tRPC caller used inside an AI/MCP tool.
 *
 * The caller inherits the real `role` and `permissions` of the token that made the request, so a
 * restricted (low permission) token keeps its scopes here instead of acting as a super admin.
 * Requests coming from the internal AI runtime carry no token and stay unrestricted.
 */
export const createToolCaller = async ({
  token,
  runtimeContext,
  fallbackName = 'admin',
}: {
  token?: string;
  runtimeContext?: RuntimeContextLike;
  fallbackName?: string;
}) => {
  const accountId = runtimeContext?.get('accountId');
  if (token !== undefined) {
    const user = isManagedToken(token)
      ? await authenticateAccessToken(token)
      : await verifyToken(token, { allowScoped: true });
    if (user?.managedAccess && !user.managedAccess.channels.includes('mcp')) {
      throw new Error('Forbidden');
    }
    if (!user?.sub || !user.name || ('requiresTwoFactor' in user && user.requiresTwoFactor)) {
      throw new Error('Unauthorized');
    }
    if (accountId && String(accountId) !== String(user.sub)) throw new Error('Unauthorized');
    return userCaller({ ...user, id: String(user.sub) });
  }

  if (!accountId) throw new Error('Unauthorized');
  return userCaller({
    id: String(accountId),
    sub: String(accountId),
    exp: 0,
    iat: 0,
    role: 'user',
    name: fallbackName,
  });
};
