import crypto from 'node:crypto';
import type { Request } from 'express';
import type { AuthUser, QuotaStatus } from '../src/types.ts';

export const DAILY_QUOTA_LIMIT = 4;

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

interface OAuthStateEntry {
  createdAt: number;
}

const oauthStates = new Map<string, OAuthStateEntry>();

export function isGoogleAuthConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_WEB_CLIENT_ID?.trim() &&
      process.env.GOOGLE_WEB_CLIENT_SECRET?.trim()
  );
}

export function getGoogleRedirectUri(): string {
  const explicit = process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
  if (explicit) return explicit;
  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
  return `${appUrl}/api/auth/google/callback`;
}

export function createGoogleAuthUrl(): string {
  const clientId = process.env.GOOGLE_WEB_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error('Google Sign-In is not configured.');
  }

  const now = Date.now();
  for (const [key, entry] of oauthStates.entries()) {
    if (now - entry.createdAt > 10 * 60 * 1000) {
      oauthStates.delete(key);
    }
  }

  const state = crypto.randomBytes(24).toString('hex');
  oauthStates.set(state, { createdAt: now });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleRedirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function verifyAndConsumeOAuthState(state: string): boolean {
  const entry = oauthStates.get(state);
  if (!entry) return false;
  oauthStates.delete(state);
  return Date.now() - entry.createdAt <= 10 * 60 * 1000;
}

export async function exchangeGoogleCodeForUser(code: string): Promise<AuthUser> {
  const clientId = process.env.GOOGLE_WEB_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_WEB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth credentials are not configured.');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: getGoogleRedirectUri(),
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!tokenRes.ok) {
    throw new Error('Failed to exchange Google OAuth authorization code.');
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    throw new Error('No access token returned by Google OAuth.');
  }

  const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
    signal: AbortSignal.timeout(15_000),
  });

  if (!userRes.ok) {
    throw new Error('Failed to retrieve Google user profile.');
  }

  const profile = (await userRes.json()) as {
    sub?: string;
    name?: string;
    email?: string;
    picture?: string;
  };

  if (!profile.sub || !profile.email) {
    throw new Error('Incomplete Google user profile returned.');
  }

  return {
    id: profile.sub,
    name: profile.name || profile.email.split('@')[0],
    email: profile.email,
    picture: profile.picture,
  };
}

interface SignedPayload {
  user: AuthUser;
  exp: number;
}

export function signSessionToken(user: AuthUser): string {
  const payload: SignedPayload = {
    user,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedPayload;
    if (!parsed.exp || Date.now() > parsed.exp || !parsed.user?.id) return null;
    return parsed.user;
  } catch {
    return null;
  }
}

export function getAuthUserFromRequest(req: Request): AuthUser | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return verifySessionToken(authHeader.slice(7).trim());
}

// Server-side daily quota tracker (keyed by signed-in user ID or guest session ID)
const quotaUsageStore = new Map<string, number>();

export function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(date = new Date()): string {
  const next = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0)
  );
  return next.toISOString();
}

export function resolveQuotaActorKey(req: Request): string {
  const user = getAuthUserFromRequest(req);
  if (user) {
    return `user:${user.id}`;
  }
  const rawGuestId = String(req.headers['x-guest-id'] ?? '').trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(rawGuestId)) {
    return `guest:${rawGuestId}`;
  }
  const ip = req.ip || 'anonymous';
  return `ip:${ip}`;
}

export function getQuotaStatus(actorKey: string): QuotaStatus {
  const dateKey = getUtcDateKey();
  const storeKey = `${actorKey}:${dateKey}`;
  const used = quotaUsageStore.get(storeKey) ?? 0;
  return {
    limit: DAILY_QUOTA_LIMIT,
    used,
    remaining: Math.max(0, DAILY_QUOTA_LIMIT - used),
    dateKey,
    resetsAtIso: getNextUtcMidnightIso(),
  };
}

export function consumeQuotaCredit(actorKey: string): QuotaStatus {
  const dateKey = getUtcDateKey();
  const storeKey = `${actorKey}:${dateKey}`;
  const current = quotaUsageStore.get(storeKey) ?? 0;
  if (current >= DAILY_QUOTA_LIMIT) {
    throw new Error(
      `Daily free quota reached (${DAILY_QUOTA_LIMIT} / ${DAILY_QUOTA_LIMIT} videos used today). Your quota resets automatically at midnight UTC.`
    );
  }
  const nextUsed = current + 1;
  quotaUsageStore.set(storeKey, nextUsed);
  return {
    limit: DAILY_QUOTA_LIMIT,
    used: nextUsed,
    remaining: Math.max(0, DAILY_QUOTA_LIMIT - nextUsed),
    dateKey,
    resetsAtIso: getNextUtcMidnightIso(),
  };
}
