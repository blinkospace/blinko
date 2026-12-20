import Bowser from 'bowser';
import { getTokenFromRequest } from "@server/lib/helper";
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { ManagedAccess } from './lib/accessTokens';
import { getApiAccessIdentity } from './routerExpress/accessTokenGate';

declare module 'express' {
  interface Request {
    user?: any;
    isAuthenticated?: () => boolean;
    login?: (user: any, callback?: (err: any) => void) => void;
    logout?: (callback?: (err: any) => void) => void;
  }
}

export interface User extends jwt.JwtPayload {
  name: string;
  sub: string;
  role: string;
  id: string;
  exp: number;
  iat: number;
  ip?: string;
  userAgent?: any;
  permissions?: string[];
  managedAccess?: ManagedAccess;
  twoFactorVerified?: boolean;
}

export async function createContext(req: Request, res: Response) {
  if (req?.path?.split(',').some(path => path.replace(/^\//, '').startsWith('accessTokens.'))) {
    res.setHeader('Cache-Control', 'no-store');
  }
  const headers = req?.headers || {};
  const ua = headers['user-agent'] || '';
  const userAgent = ua ? Bowser.parse(ua) : null;
  
  try {
    const token = getApiAccessIdentity(req) ?? await getTokenFromRequest(req as any, { allowScoped: true }) as User;
    if (token?.sub) {
      return { ...token, id: token.sub, ip: req?.ip || '0.0.0.0', userAgent } as User;
    }
  } catch (error) {
    console.error('get token error:', error);
  }
  
  return { userAgent } as User;
}

export type Context = Awaited<ReturnType<typeof createContext>>;