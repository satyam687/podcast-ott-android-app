import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
} from 'node:crypto';
import { config } from './config.js';

function b64urlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function b64urlDecode(input) {
  const padLen = (4 - (input.length % 4)) % 4;
  const normalized = input.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(padLen);
  return Buffer.from(normalized, 'base64');
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return timingSafeEqual(derived, storedBuf);
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function signToken(payload, secret = config.jwtSecret, ttlSec = config.accessTokenTtlSec) {
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const nowSec = Math.floor(Date.now() / 1000);
  const body = b64urlEncode(JSON.stringify({ ...payload, iat: nowSec, exp: nowSec + ttlSec }));
  const data = `${header}.${body}`;
  const sig = createHmac('sha256', secret).update(data).digest();
  return `${data}.${b64urlEncode(sig)}`;
}

export function verifyToken(token, secret = config.jwtSecret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const data = `${header}.${body}`;
  const expected = createHmac('sha256', secret).update(data).digest();
  const actual = b64urlDecode(sig);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }
  try {
    const payload = JSON.parse(b64urlDecode(body).toString('utf8'));
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function createSignedStreamUrl(baseUrl, { episodeId, userId, storageKey, ttlSec = config.streamUrlTtlSec }) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sigPayload = `${episodeId}|${userId || 'guest'}|${storageKey}|${exp}`;
  const sig = b64urlEncode(createHmac('sha256', config.urlSignSecret).update(sigPayload).digest());
  const params = new URLSearchParams({
    uid: userId || 'guest',
    key: storageKey,
    exp: String(exp),
    sig,
  });
  return {
    url: `${baseUrl}/v1/media/stream/${encodeURIComponent(episodeId)}?${params.toString()}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifySignedStreamParams({ episodeId, userId, storageKey, expStr, sig }) {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (!sig) return false;
  const sigPayload = `${episodeId}|${userId || 'guest'}|${storageKey}|${exp}`;
  const expected = createHmac('sha256', config.urlSignSecret).update(sigPayload).digest();
  const actual = b64urlDecode(sig);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function deriveEpisodeContentKey(userId, episodeId) {
  return createHmac('sha256', config.leaseSignSecret)
    .update(`content-key:${userId}:${episodeId}`)
    .digest('base64');
}

export function safeEqualString(a, b) {
  const ab = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
