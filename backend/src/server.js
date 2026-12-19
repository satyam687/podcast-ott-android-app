import http from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join, extname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes } from 'node:crypto';
import { config, ROOT_DIR } from './config.js';
import { openDatabase, seedDatabase } from './db.js';
import {
  hashPassword,
  verifyPassword,
  sha256Hex,
  signToken,
  verifyToken,
  createSignedStreamUrl,
  verifySignedStreamParams,
  safeEqualString,
} from './security.js';
import {
  getUserEntitlement,
  evaluateEpisodeAccess,
  computeOfflineLease,
  applyVerifiedPurchase,
  applyRtdnEvent,
} from './entitlement.js';
import { generateSampleWav } from './audio.js';
import { renderShowCoverSvg } from './covers.js';

const PUBLIC_DIR = join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-RTDN-Secret',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  });
  res.end(payload);
}

function sendError(res, status, error, message, details = undefined) {
  sendJson(res, status, details ? { error, message, details } : { error, message });
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 2 * 1024 * 1024) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON body');
    err.statusCode = 400;
    err.code = 'INVALID_JSON';
    throw err;
  }
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers.host || `${config.host}:${config.port}`;
  return `${proto}://${host}`;
}

function getAuthUser(db, req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  const payload = verifyToken(token, config.jwtSecret);
  if (!payload || payload.typ !== 'access' || !payload.sub) return null;
  const user = db.prepare('SELECT id, email, display_name, role, has_used_trial, created_at FROM users WHERE id = ?').get(payload.sub);
  return user || null;
}

function requireAuth(db, req, res) {
  const user = getAuthUser(db, req);
  if (!user) {
    sendError(res, 401, 'UNAUTHORIZED', 'Valid bearer token required');
    return null;
  }
  return user;
}

function requireAdmin(db, req, res) {
  const user = requireAuth(db, req, res);
  if (!user) return null;
  if (user.role !== 'admin') {
    sendError(res, 403, 'FORBIDDEN', 'Admin role required');
    return null;
  }
  return user;
}

function issueTokenPair(db, user) {
  const accessToken = signToken(
    { typ: 'access', sub: user.id, role: user.role },
    config.jwtSecret,
    config.accessTokenTtlSec,
  );
  const refreshRaw = randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.refreshTokenTtlSec * 1000).toISOString();
  db.prepare(`
    INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(randomUUID(), user.id, sha256Hex(refreshRaw), expiresAt, now.toISOString());

  return {
    accessToken,
    refreshToken: refreshRaw,
    expiresInSec: config.accessTokenTtlSec,
  };
}

function serializeShow(db, row, followedIds = new Set(), favShowIds = new Set()) {
  const cats = db.prepare(`
    SELECT c.slug, c.name
    FROM categories c
    JOIN show_categories sc ON sc.category_id = c.id
    WHERE sc.show_id = ?
    ORDER BY c.sort_order ASC
  `).all(row.id);
  const epStats = db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN access_tier = \'LOCKED\' THEN 1 ELSE 0 END) AS locked FROM episodes WHERE show_id = ?').get(row.id);
  return {
    id: row.id,
    title: row.title,
    host: row.host,
    description: row.description,
    coverUrl: `/v1/covers/${encodeURIComponent(row.id)}.svg`,
    language: row.language,
    isFeatured: Boolean(row.is_featured),
    isPublished: Boolean(row.is_published),
    categories: cats.map((c) => c.slug),
    categoryNames: cats.map((c) => c.name),
    episodeCount: epStats.total || 0,
    lockedEpisodeCount: epStats.locked || 0,
    isFollowing: followedIds.has(row.id),
    isFavourite: favShowIds.has(row.id),
    createdAt: row.created_at,
  };
}

function serializeEpisode(row, entitlement, baseUrl, ctx = {}) {
  const access = evaluateEpisodeAccess(row, entitlement);
  const favSet = ctx.favEpisodeIds || new Set();
  const progressMap = ctx.progressMap || new Map();
  const prog = progressMap.get(row.id);
  let previewUrl = null;
  if (row.preview_storage_key && !access.canPlay) {
    previewUrl = createSignedStreamUrl(baseUrl, {
      episodeId: row.id,
      userId: ctx.userId || 'guest',
      storageKey: row.preview_storage_key,
      ttlSec: 3600,
    }).url;
  }
  return {
    id: row.id,
    showId: row.show_id,
    showTitle: row.show_title || undefined,
    showCoverUrl: row.show_id ? `/v1/covers/${encodeURIComponent(row.show_id)}.svg` : row.show_cover_url || undefined,
    seasonNo: row.season_no,
    episodeNo: row.episode_no,
    title: row.title,
    description: row.description,
    durationSec: row.duration_sec,
    accessTier: row.access_tier,
    playCount: row.play_count,
    publishedAt: row.published_at,
    canPlay: access.canPlay,
    canDownload: access.canDownload,
    lockReason: access.lockReason,
    previewUrl,
    isFavourite: favSet.has(row.id),
    positionSec: prog ? prog.position_sec : 0,
    completed: prog ? Boolean(prog.completed) : false,
  };
}

function loadUserContext(db, userId) {
  if (!userId) {
    return { userId: null, favShowIds: new Set(), favEpisodeIds: new Set(), followedIds: new Set(), progressMap: new Map() };
  }
  const favs = db.prepare('SELECT entity_type, entity_id FROM favourites WHERE user_id = ?').all(userId);
  const follows = db.prepare('SELECT show_id FROM follows WHERE user_id = ?').all(userId);
  const prog = db.prepare('SELECT episode_id, position_sec, completed FROM playback_progress WHERE user_id = ?').all(userId);
  return {
    userId,
    favShowIds: new Set(favs.filter((f) => f.entity_type === 'SHOW').map((f) => f.entity_id)),
    favEpisodeIds: new Set(favs.filter((f) => f.entity_type === 'EPISODE').map((f) => f.entity_id)),
    followedIds: new Set(follows.map((f) => f.show_id)),
    progressMap: new Map(prog.map((p) => [p.episode_id, p])),
  };
}

function streamAudioFile(req, res, filePath) {
  if (!existsSync(filePath)) {
    sendError(res, 404, 'MEDIA_NOT_FOUND', 'Audio file not found');
    return;
  }
  const stat = statSync(filePath);
  const contentType = MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'private, max-age=300',
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=300',
  });
  createReadStream(filePath).pipe(res);
}

function serveStaticFile(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = resolve(PUBLIC_DIR, `.${safePath}`);
  if (!fullPath.startsWith(PUBLIC_DIR) || !existsSync(fullPath) || statSync(fullPath).isDirectory()) {
    return false;
  }
  const ext = extname(fullPath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  res.end(readFileSync(fullPath));
  return true;
}

export function createAppServer({ dbPath = config.dbPath, storageDir = config.storageDir } = {}) {
  const db = openDatabase(dbPath);
  seedDatabase(db, storageDir);

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-RTDN-Secret',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        });
        res.end();
        return;
      }

      const url = new URL(req.url, getBaseUrl(req));
      const path = url.pathname;
      const method = req.method;
      const baseUrl = getBaseUrl(req);

      // Local crisp SVG cover artwork
      const coverMatch = /^\/v1\/covers\/([^/]+)\.svg$/.exec(path);
      if (method === 'GET' && coverMatch) {
        const showId = decodeURIComponent(coverMatch[1]);
        const row = db.prepare('SELECT title FROM shows WHERE id = ?').get(showId);
        const svg = renderShowCoverSvg(showId, row?.title || 'SoundWave');
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
        });
        res.end(svg);
        return;
      }

      // Following shows list
      if (method === 'GET' && path === '/v1/following') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const ctx = loadUserContext(db, user.id);
        const rows = db.prepare(`
          SELECT s.* FROM follows fl
          JOIN shows s ON s.id = fl.show_id
          WHERE fl.user_id = ?
          ORDER BY fl.created_at DESC
        `).all(user.id);
        sendJson(res, 200, { shows: rows.map((s) => serializeShow(db, s, ctx.followedIds, ctx.favShowIds)) });
        return;
      }

      // Delete offline download record
      const dlDelMatch = /^\/v1\/downloads\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && dlDelMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const episodeId = decodeURIComponent(dlDelMatch[1]);
        db.prepare('DELETE FROM download_records WHERE user_id = ? AND episode_id = ?').run(user.id, episodeId);
        sendJson(res, 200, { deleted: true, episodeId });
        return;
      }

      // Dev-only subscription lifecycle simulator (mirrors RTDN webhook events)
      if (method === 'POST' && path === '/v1/subscription/simulate-event') {
        if (!config.enableDevBillingSandbox) {
          sendError(res, 403, 'SANDBOX_DISABLED', 'Simulator disabled in production');
          return;
        }
        const user = requireAuth(db, req, res);
        if (!user) return;
        const body = await readJsonBody(req);
        const action = String(body.action || '').toUpperCase();
        const sub = db.prepare('SELECT play_purchase_token FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1').get(user.id);
        if (!sub) {
          sendError(res, 400, 'NO_SUBSCRIPTION', 'Start a trial or subscription first');
          return;
        }
        const map = { RENEW: 2, CANCEL: 3, GRACE: 6, REVOKE: 12, EXPIRE: 13 };
        const notificationType = map[action];
        if (!notificationType) {
          sendError(res, 400, 'INVALID_ACTION', 'action must be RENEW, CANCEL, GRACE, REVOKE, or EXPIRE');
          return;
        }
        applyRtdnEvent(db, {
          eventId: `sim-${randomUUID()}`,
          purchaseToken: sub.play_purchase_token,
          notificationType,
          rawPayload: { simulated: true, action },
        });
        sendJson(res, 200, { ok: true, action, entitlement: getUserEntitlement(db, user.id) });
        return;
      }

      // Admin analytics overview
      if (method === 'GET' && path === '/v1/admin/analytics') {
        if (!requireAdmin(db, req, res)) return;
        const stats = {
          shows: db.prepare('SELECT COUNT(*) AS c FROM shows').get().c,
          episodes: db.prepare('SELECT COUNT(*) AS c FROM episodes').get().c,
          freeEpisodes: db.prepare(`SELECT COUNT(*) AS c FROM episodes WHERE access_tier = 'FREE'`).get().c,
          lockedEpisodes: db.prepare(`SELECT COUNT(*) AS c FROM episodes WHERE access_tier = 'LOCKED'`).get().c,
          totalPlays: db.prepare('SELECT COALESCE(SUM(play_count), 0) AS c FROM episodes').get().c,
          users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
          activeSubscribers: db.prepare(`SELECT COUNT(*) AS c FROM subscriptions WHERE status IN ('ACTIVE','GRACE_PERIOD','CANCELLED_PENDING_END')`).get().c,
          trialUsers: db.prepare(`SELECT COUNT(*) AS c FROM subscriptions WHERE status = 'FREE_TRIAL'`).get().c,
          downloads: db.prepare('SELECT COUNT(*) AS c FROM download_records').get().c,
        };
        sendJson(res, 200, { stats });
        return;
      }

      // Health
      if (method === 'GET' && path === '/health') {
        sendJson(res, 200, { status: 'ok', service: 'podcast-ott-backend', timestamp: new Date().toISOString() });
        return;
      }

      // Auth: Register
      if (method === 'POST' && path === '/v1/auth/register') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const displayName = String(body.displayName || email.split('@')[0] || 'Listener').trim();
        if (!email.includes('@') || password.length < 6) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Valid email and password (min 6 chars) are required');
          return;
        }
        const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
        if (exists) {
          sendError(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists');
          return;
        }
        const id = randomUUID();
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO users (id, email, password_hash, display_name, auth_provider, role, has_used_trial, created_at)
          VALUES (?, ?, ?, ?, 'email', 'listener', 0, ?)
        `).run(id, email, hashPassword(password), displayName, now);

        const user = db.prepare('SELECT id, email, display_name, role, has_used_trial, created_at FROM users WHERE id = ?').get(id);
        const tokens = issueTokenPair(db, user);
        sendJson(res, 201, {
          ...tokens,
          user: {
            id: user.id,
            email: user.email,
            displayName: user.display_name,
            role: user.role,
            hasUsedTrial: Boolean(user.has_used_trial),
            entitlement: getUserEntitlement(db, user.id),
          },
        });
        return;
      }

      // Auth: Login
      if (method === 'POST' && path === '/v1/auth/login') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
        if (!user || !verifyPassword(password, user.password_hash)) {
          sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
          return;
        }
        const tokens = issueTokenPair(db, user);
        sendJson(res, 200, {
          ...tokens,
          user: {
            id: user.id,
            email: user.email,
            displayName: user.display_name,
            role: user.role,
            hasUsedTrial: Boolean(user.has_used_trial),
            entitlement: getUserEntitlement(db, user.id),
          },
        });
        return;
      }

      // Auth: Refresh
      if (method === 'POST' && path === '/v1/auth/refresh') {
        const body = await readJsonBody(req);
        const raw = String(body.refreshToken || '');
        if (!raw) {
          sendError(res, 400, 'VALIDATION_ERROR', 'refreshToken is required');
          return;
        }
        const tokenHash = sha256Hex(raw);
        const record = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(tokenHash);
        if (!record || record.revoked_at || Date.parse(record.expires_at) <= Date.now()) {
          sendError(res, 401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
          return;
        }
        db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), record.id);
        const user = db.prepare('SELECT id, email, display_name, role, has_used_trial FROM users WHERE id = ?').get(record.user_id);
        const tokens = issueTokenPair(db, user);
        sendJson(res, 200, tokens);
        return;
      }

      // Current User
      if (method === 'GET' && path === '/v1/me') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        sendJson(res, 200, {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          role: user.role,
          hasUsedTrial: Boolean(user.has_used_trial),
          entitlement: getUserEntitlement(db, user.id),
        });
        return;
      }

      // Categories
      if (method === 'GET' && path === '/v1/categories') {
        const cats = db.prepare('SELECT id, slug, name, sort_order FROM categories ORDER BY sort_order ASC').all();
        sendJson(res, 200, { categories: cats });
        return;
      }

      // Home Feed
      if (method === 'GET' && path === '/v1/home') {
        const user = getAuthUser(db, req);
        const entitlement = getUserEntitlement(db, user?.id);
        const ctx = loadUserContext(db, user?.id);

        const categories = db.prepare('SELECT id, slug, name FROM categories ORDER BY sort_order ASC').all();
        const featuredRows = db.prepare('SELECT * FROM shows WHERE is_published = 1 AND is_featured = 1 ORDER BY created_at DESC LIMIT 6').all();
        const trendingRows = db.prepare('SELECT * FROM shows WHERE is_published = 1 ORDER BY created_at DESC LIMIT 10').all();
        const latestEpRows = db.prepare(`
          SELECT e.*, s.title AS show_title, s.cover_url AS show_cover_url
          FROM episodes e
          JOIN shows s ON s.id = e.show_id
          WHERE s.is_published = 1
          ORDER BY e.published_at DESC
          LIMIT 10
        `).all();

        let continueListening = [];
        if (user) {
          const contRows = db.prepare(`
            SELECT e.*, s.title AS show_title, s.cover_url AS show_cover_url
            FROM playback_progress p
            JOIN episodes e ON e.id = p.episode_id
            JOIN shows s ON s.id = e.show_id
            WHERE p.user_id = ? AND p.completed = 0 AND p.position_sec > 0
            ORDER BY p.updated_at DESC
            LIMIT 6
          `).all(user.id);
          continueListening = contRows.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx));
        }

        sendJson(res, 200, {
          entitlement,
          categories,
          continueListening,
          featuredShows: featuredRows.map((s) => serializeShow(db, s, ctx.followedIds, ctx.favShowIds)),
          trendingShows: trendingRows.map((s) => serializeShow(db, s, ctx.followedIds, ctx.favShowIds)),
          latestEpisodes: latestEpRows.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx)),
        });
        return;
      }

      // Browse Shows
      if (method === 'GET' && path === '/v1/shows') {
        const user = getAuthUser(db, req);
        const ctx = loadUserContext(db, user?.id);
        const category = url.searchParams.get('category');
        let rows;
        if (category) {
          rows = db.prepare(`
            SELECT s.*
            FROM shows s
            JOIN show_categories sc ON sc.show_id = s.id
            JOIN categories c ON c.id = sc.category_id
            WHERE s.is_published = 1 AND c.slug = ?
            ORDER BY s.is_featured DESC, s.created_at DESC
          `).all(category);
        } else {
          rows = db.prepare('SELECT * FROM shows WHERE is_published = 1 ORDER BY is_featured DESC, created_at DESC').all();
        }
        sendJson(res, 200, { shows: rows.map((s) => serializeShow(db, s, ctx.followedIds, ctx.favShowIds)) });
        return;
      }

      // Show Detail
      const showMatch = /^\/v1\/shows\/([^/]+)$/.exec(path);
      if (method === 'GET' && showMatch) {
        const showId = decodeURIComponent(showMatch[1]);
        const user = getAuthUser(db, req);
        const entitlement = getUserEntitlement(db, user?.id);
        const ctx = loadUserContext(db, user?.id);
        const show = db.prepare('SELECT * FROM shows WHERE id = ?').get(showId);
        if (!show) {
          sendError(res, 404, 'SHOW_NOT_FOUND', 'Show not found');
          return;
        }
        const eps = db.prepare(`
          SELECT e.*, s.title AS show_title, s.cover_url AS show_cover_url
          FROM episodes e
          JOIN shows s ON s.id = e.show_id
          WHERE e.show_id = ?
          ORDER BY e.season_no ASC, e.episode_no ASC
        `).all(showId);
        sendJson(res, 200, {
          show: serializeShow(db, show, ctx.followedIds, ctx.favShowIds),
          episodes: eps.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx)),
          entitlement,
        });
        return;
      }

      // Follow / Unfollow Show
      const followMatch = /^\/v1\/shows\/([^/]+)\/follow$/.exec(path);
      if (followMatch && (method === 'POST' || method === 'DELETE')) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const showId = decodeURIComponent(followMatch[1]);
        const show = db.prepare('SELECT id FROM shows WHERE id = ?').get(showId);
        if (!show) {
          sendError(res, 404, 'SHOW_NOT_FOUND', 'Show not found');
          return;
        }
        if (method === 'POST') {
          db.prepare('INSERT OR IGNORE INTO follows (user_id, show_id, created_at) VALUES (?, ?, ?)').run(user.id, showId, new Date().toISOString());
          sendJson(res, 200, { following: true, showId });
        } else {
          db.prepare('DELETE FROM follows WHERE user_id = ? AND show_id = ?').run(user.id, showId);
          sendJson(res, 200, { following: false, showId });
        }
        return;
      }

      // Search Shows & Episodes
      if (method === 'GET' && path === '/v1/search') {
        const user = getAuthUser(db, req);
        const entitlement = getUserEntitlement(db, user?.id);
        const ctx = loadUserContext(db, user?.id);
        const q = (url.searchParams.get('q') || '').trim();
        const tier = (url.searchParams.get('tier') || '').toUpperCase();
        const category = (url.searchParams.get('category') || '').trim();
        const sort = (url.searchParams.get('sort') || 'newest').toLowerCase();
        const like = `%${q}%`;

        let showSql = `SELECT DISTINCT s.* FROM shows s`;
        const showParams = [];
        if (category) {
          showSql += ` JOIN show_categories sc ON sc.show_id = s.id JOIN categories c ON c.id = sc.category_id`;
        }
        showSql += ` WHERE s.is_published = 1`;
        if (category) {
          showSql += ` AND c.slug = ?`;
          showParams.push(category);
        }
        if (q) {
          showSql += ` AND (s.title LIKE ? OR s.host LIKE ? OR s.description LIKE ?)`;
          showParams.push(like, like, like);
        }
        showSql += ` ORDER BY s.is_featured DESC, s.created_at DESC LIMIT 25`;
        const shows = db.prepare(showSql).all(...showParams);

        let epSql = `
          SELECT DISTINCT e.*, s.title AS show_title, s.cover_url AS show_cover_url
          FROM episodes e
          JOIN shows s ON s.id = e.show_id
        `;
        const epParams = [];
        if (category) {
          epSql += ` JOIN show_categories sc ON sc.show_id = s.id JOIN categories c ON c.id = sc.category_id`;
        }
        epSql += ` WHERE s.is_published = 1`;
        if (category) {
          epSql += ` AND c.slug = ?`;
          epParams.push(category);
        }
        if (tier === 'FREE' || tier === 'LOCKED') {
          epSql += ` AND e.access_tier = ?`;
          epParams.push(tier);
        }
        if (q) {
          epSql += ` AND (e.title LIKE ? OR e.description LIKE ? OR s.title LIKE ? OR s.host LIKE ?)`;
          epParams.push(like, like, like, like);
        }
        epSql += sort === 'popular' ? ` ORDER BY e.play_count DESC LIMIT 40` : ` ORDER BY e.published_at DESC LIMIT 40`;
        const episodes = db.prepare(epSql).all(...epParams);

        sendJson(res, 200, {
          query: q,
          shows: shows.map((s) => serializeShow(db, s, ctx.followedIds, ctx.favShowIds)),
          episodes: episodes.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx)),
        });
        return;
      }

      // Stream URL (Enforces FREE vs LOCKED + Subscription)
      const streamUrlMatch = /^\/v1\/episodes\/([^/]+)\/stream-url$/.exec(path);
      if (method === 'POST' && streamUrlMatch) {
        const episodeId = decodeURIComponent(streamUrlMatch[1]);
        const user = getAuthUser(db, req);
        const entitlement = getUserEntitlement(db, user?.id);
        const ep = db.prepare('SELECT * FROM episodes WHERE id = ?').get(episodeId);
        if (!ep) {
          sendError(res, 404, 'EPISODE_NOT_FOUND', 'Episode not found');
          return;
        }
        const access = evaluateEpisodeAccess(ep, entitlement);
        if (!access.canPlay) {
          sendError(res, 403, 'PAYWALL_REQUIRED', 'This episode requires an active trial or subscription.', {
            episodeId: ep.id,
            accessTier: ep.access_tier,
            lockReason: access.lockReason,
            trialEligible: entitlement.trialEligible,
          });
          return;
        }
        db.prepare('UPDATE episodes SET play_count = play_count + 1 WHERE id = ?').run(ep.id);
        const signed = createSignedStreamUrl(baseUrl, {
          episodeId: ep.id,
          userId: user?.id || 'guest',
          storageKey: ep.audio_storage_key,
        });
        sendJson(res, 200, {
          episodeId: ep.id,
          accessTier: ep.access_tier,
          streamUrl: signed.url,
          expiresAt: signed.expiresAt,
        });
        return;
      }

      // Actual Signed Media Stream (HTTP Range Supported)
      const mediaStreamMatch = /^\/v1\/media\/stream\/([^/]+)$/.exec(path);
      if (method === 'GET' && mediaStreamMatch) {
        const episodeId = decodeURIComponent(mediaStreamMatch[1]);
        const userId = url.searchParams.get('uid') || 'guest';
        const storageKey = url.searchParams.get('key') || '';
        const expStr = url.searchParams.get('exp') || '';
        const sig = url.searchParams.get('sig') || '';
        if (!verifySignedStreamParams({ episodeId, userId, storageKey, expStr, sig })) {
          sendError(res, 403, 'INVALID_OR_EXPIRED_URL', 'Signed stream URL is invalid or expired');
          return;
        }
        const safeKey = basename(storageKey);
        streamAudioFile(req, res, join(storageDir, safeKey));
        return;
      }

      // Offline Download Lease (Encrypted Content Key + Expiry)
      const downloadLeaseMatch = /^\/v1\/episodes\/([^/]+)\/download-lease$/.exec(path);
      if (method === 'POST' && downloadLeaseMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const body = await readJsonBody(req);
        const deviceId = String(body.deviceId || 'default-android-device').trim();
        const episodeId = decodeURIComponent(downloadLeaseMatch[1]);
        const ep = db.prepare('SELECT * FROM episodes WHERE id = ?').get(episodeId);
        if (!ep) {
          sendError(res, 404, 'EPISODE_NOT_FOUND', 'Episode not found');
          return;
        }
        const entitlement = getUserEntitlement(db, user.id);
        const access = evaluateEpisodeAccess(ep, entitlement);
        if (!access.canDownload) {
          sendError(res, 403, 'PAYWALL_REQUIRED', 'An active trial or subscription is required to download this locked episode.', {
            lockReason: access.lockReason,
            trialEligible: entitlement.trialEligible,
          });
          return;
        }
        const lease = computeOfflineLease(user.id, ep, entitlement);
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO download_records (id, user_id, episode_id, device_id, lease_token_id, lease_expires_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, episode_id, device_id)
          DO UPDATE SET lease_token_id = excluded.lease_token_id, lease_expires_at = excluded.lease_expires_at
        `).run(randomUUID(), user.id, ep.id, deviceId, lease.leaseTokenId, lease.expiresAt, now);

        const signed = createSignedStreamUrl(baseUrl, {
          episodeId: ep.id,
          userId: user.id,
          storageKey: ep.audio_storage_key,
          ttlSec: 1800,
        });
        sendJson(res, 200, {
          episodeId: ep.id,
          accessTier: ep.access_tier,
          downloadUrl: signed.url,
          downloadUrlExpiresAt: signed.expiresAt,
          isEncrypted: lease.isEncrypted,
          encryptionAlgorithm: lease.isEncrypted ? 'AES-256-GCM' : null,
          contentKeyBase64: lease.contentKeyBase64,
          leaseToken: lease.leaseToken,
          leaseExpiresAt: lease.expiresAt,
        });
        return;
      }

      // Playback Progress
      const progressMatch = /^\/v1\/episodes\/([^/]+)\/progress$/.exec(path);
      if (method === 'PUT' && progressMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const episodeId = decodeURIComponent(progressMatch[1]);
        const ep = db.prepare('SELECT id, duration_sec FROM episodes WHERE id = ?').get(episodeId);
        if (!ep) {
          sendError(res, 404, 'EPISODE_NOT_FOUND', 'Episode not found');
          return;
        }
        const body = await readJsonBody(req);
        const positionSec = Math.max(0, Math.min(ep.duration_sec, Math.round(Number(body.positionSec || 0))));
        const completed = Boolean(body.completed || positionSec >= ep.duration_sec - 10);
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO playback_progress (user_id, episode_id, position_sec, completed, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id, episode_id)
          DO UPDATE SET position_sec = excluded.position_sec, completed = excluded.completed, updated_at = excluded.updated_at
        `).run(user.id, episodeId, positionSec, completed ? 1 : 0, now);
        sendJson(res, 200, { episodeId, positionSec, completed, updatedAt: now });
        return;
      }

      if (method === 'GET' && path === '/v1/continue-listening') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const entitlement = getUserEntitlement(db, user.id);
        const ctx = loadUserContext(db, user.id);
        const rows = db.prepare(`
          SELECT e.*, s.title AS show_title, s.cover_url AS show_cover_url
          FROM playback_progress p
          JOIN episodes e ON e.id = p.episode_id
          JOIN shows s ON s.id = e.show_id
          WHERE p.user_id = ? AND p.completed = 0 AND p.position_sec > 0
          ORDER BY p.updated_at DESC
          LIMIT 20
        `).all(user.id);
        sendJson(res, 200, { episodes: rows.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx)) });
        return;
      }

      // Downloads list
      if (method === 'GET' && path === '/v1/downloads') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const rows = db.prepare(`
          SELECT d.*, e.title, e.access_tier, e.duration_sec, s.title AS show_title
          FROM download_records d
          JOIN episodes e ON e.id = d.episode_id
          JOIN shows s ON s.id = e.show_id
          WHERE d.user_id = ?
          ORDER BY d.created_at DESC
        `).all(user.id);
        const nowMs = Date.now();
        sendJson(res, 200, {
          downloads: rows.map((r) => ({
            episodeId: r.episode_id,
            title: r.title,
            showTitle: r.show_title,
            accessTier: r.access_tier,
            durationSec: r.duration_sec,
            deviceId: r.device_id,
            leaseExpiresAt: r.lease_expires_at,
            isLeaseExpired: r.lease_expires_at ? Date.parse(r.lease_expires_at) <= nowMs : false,
          })),
        });
        return;
      }

      // Favourites
      if (method === 'GET' && path === '/v1/favourites') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const entitlement = getUserEntitlement(db, user.id);
        const ctx = loadUserContext(db, user.id);
        const favShows = db.prepare(`
          SELECT s.* FROM favourites f
          JOIN shows s ON s.id = f.entity_id
          WHERE f.user_id = ? AND f.entity_type = 'SHOW'
          ORDER BY f.created_at DESC
        `).all(user.id);
        const favEps = db.prepare(`
          SELECT e.*, s.title AS show_title, s.cover_url AS show_cover_url
          FROM favourites f
          JOIN episodes e ON e.id = f.entity_id
          JOIN shows s ON s.id = e.show_id
          WHERE f.user_id = ? AND f.entity_type = 'EPISODE'
          ORDER BY f.created_at DESC
        `).all(user.id);
        sendJson(res, 200, {
          shows: favShows.map((s) => serializeShow(db, s, ctx.followedIds, ctx.favShowIds)),
          episodes: favEps.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx)),
        });
        return;
      }

      if (method === 'POST' && path === '/v1/favourites') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const body = await readJsonBody(req);
        const entityType = String(body.entityType || '').toUpperCase();
        const entityId = String(body.entityId || '').trim();
        if (!['SHOW', 'EPISODE'].includes(entityType) || !entityId) {
          sendError(res, 400, 'VALIDATION_ERROR', 'entityType (SHOW|EPISODE) and entityId are required');
          return;
        }
        const exists = entityType === 'SHOW'
          ? db.prepare('SELECT id FROM shows WHERE id = ?').get(entityId)
          : db.prepare('SELECT id FROM episodes WHERE id = ?').get(entityId);
        if (!exists) {
          sendError(res, 404, 'ENTITY_NOT_FOUND', `${entityType} not found`);
          return;
        }
        db.prepare('INSERT OR IGNORE INTO favourites (user_id, entity_type, entity_id, created_at) VALUES (?, ?, ?, ?)')
          .run(user.id, entityType, entityId, new Date().toISOString());
        sendJson(res, 201, { entityType, entityId, favourited: true });
        return;
      }

      const favDelMatch = /^\/v1\/favourites\/([^/]+)\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && favDelMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const entityType = decodeURIComponent(favDelMatch[1]).toUpperCase();
        const entityId = decodeURIComponent(favDelMatch[2]);
        db.prepare('DELETE FROM favourites WHERE user_id = ? AND entity_type = ? AND entity_id = ?').run(user.id, entityType, entityId);
        sendJson(res, 200, { entityType, entityId, favourited: false });
        return;
      }

      // Playlists CRUD & Reorder
      if (method === 'GET' && path === '/v1/playlists') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const rows = db.prepare(`
          SELECT p.*, (SELECT COUNT(*) FROM playlist_items pi WHERE pi.playlist_id = p.id) AS episode_count
          FROM playlists p
          WHERE p.user_id = ?
          ORDER BY p.updated_at DESC
        `).all(user.id);
        sendJson(res, 200, {
          playlists: rows.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            episodeCount: p.episode_count,
            createdAt: p.created_at,
            updatedAt: p.updated_at,
          })),
        });
        return;
      }

      if (method === 'POST' && path === '/v1/playlists') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const description = String(body.description || '').trim();
        if (!name) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Playlist name is required');
          return;
        }
        const id = randomUUID();
        const now = new Date().toISOString();
        db.prepare('INSERT INTO playlists (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, user.id, name, description, now, now);
        sendJson(res, 201, { id, name, description, episodeCount: 0, createdAt: now, updatedAt: now });
        return;
      }

      const plDetailMatch = /^\/v1\/playlists\/([^/]+)$/.exec(path);
      if (plDetailMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const playlistId = decodeURIComponent(plDetailMatch[1]);
        const pl = db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ?').get(playlistId, user.id);
        if (!pl) {
          sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found');
          return;
        }
        if (method === 'GET') {
          const entitlement = getUserEntitlement(db, user.id);
          const ctx = loadUserContext(db, user.id);
          const items = db.prepare(`
            SELECT e.*, s.title AS show_title, s.cover_url AS show_cover_url, pi.sort_order
            FROM playlist_items pi
            JOIN episodes e ON e.id = pi.episode_id
            JOIN shows s ON s.id = e.show_id
            WHERE pi.playlist_id = ?
            ORDER BY pi.sort_order ASC, pi.added_at ASC
          `).all(playlistId);
          sendJson(res, 200, {
            id: pl.id,
            name: pl.name,
            description: pl.description,
            episodes: items.map((ep) => serializeEpisode(ep, entitlement, baseUrl, ctx)),
          });
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const name = body.name !== undefined ? String(body.name).trim() : pl.name;
          const description = body.description !== undefined ? String(body.description).trim() : pl.description;
          if (!name) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Playlist name cannot be empty');
            return;
          }
          const now = new Date().toISOString();
          db.prepare('UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(name, description, now, playlistId);
          sendJson(res, 200, { id: playlistId, name, description, updatedAt: now });
          return;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM playlists WHERE id = ?').run(playlistId);
          sendJson(res, 200, { deleted: true, id: playlistId });
          return;
        }
      }

      const plItemsMatch = /^\/v1\/playlists\/([^/]+)\/items$/.exec(path);
      if (method === 'POST' && plItemsMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const playlistId = decodeURIComponent(plItemsMatch[1]);
        const pl = db.prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?').get(playlistId, user.id);
        if (!pl) {
          sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found');
          return;
        }
        const body = await readJsonBody(req);
        const episodeId = String(body.episodeId || '').trim();
        const ep = db.prepare('SELECT id FROM episodes WHERE id = ?').get(episodeId);
        if (!ep) {
          sendError(res, 404, 'EPISODE_NOT_FOUND', 'Episode not found');
          return;
        }
        const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM playlist_items WHERE playlist_id = ?').get(playlistId).m;
        const now = new Date().toISOString();
        db.prepare('INSERT OR IGNORE INTO playlist_items (playlist_id, episode_id, sort_order, added_at) VALUES (?, ?, ?, ?)')
          .run(playlistId, episodeId, maxOrder + 1, now);
        db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
        sendJson(res, 201, { playlistId, episodeId, sortOrder: maxOrder + 1 });
        return;
      }

      const plItemDelMatch = /^\/v1\/playlists\/([^/]+)\/items\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && plItemDelMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const playlistId = decodeURIComponent(plItemDelMatch[1]);
        const episodeId = decodeURIComponent(plItemDelMatch[2]);
        const pl = db.prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?').get(playlistId, user.id);
        if (!pl) {
          sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found');
          return;
        }
        db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND episode_id = ?').run(playlistId, episodeId);
        sendJson(res, 200, { removed: true, playlistId, episodeId });
        return;
      }

      const plReorderMatch = /^\/v1\/playlists\/([^/]+)\/reorder$/.exec(path);
      if (method === 'PUT' && plReorderMatch) {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const playlistId = decodeURIComponent(plReorderMatch[1]);
        const pl = db.prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?').get(playlistId, user.id);
        if (!pl) {
          sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found');
          return;
        }
        const body = await readJsonBody(req);
        const episodeIds = Array.isArray(body.episodeIds) ? body.episodeIds : [];
        const update = db.prepare('UPDATE playlist_items SET sort_order = ? WHERE playlist_id = ? AND episode_id = ?');
        episodeIds.forEach((eid, idx) => update.run(idx, playlistId, String(eid)));
        db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), playlistId);
        sendJson(res, 200, { playlistId, order: episodeIds });
        return;
      }

      // Subscription Plans & Entitlement
      if (method === 'GET' && path === '/v1/subscription/plans') {
        const user = getAuthUser(db, req);
        const entitlement = getUserEntitlement(db, user?.id);
        const plans = db.prepare('SELECT * FROM subscription_plans WHERE is_active = 1 ORDER BY price_cents ASC').all();
        sendJson(res, 200, {
          trialEligible: entitlement.trialEligible,
          plans: plans.map((p) => ({
            id: p.id,
            playProductId: p.play_product_id,
            playBasePlanId: p.play_base_plan_id,
            playOfferId: entitlement.trialEligible ? p.play_offer_id : null,
            name: p.name,
            description: p.description,
            priceCents: p.price_cents,
            currency: p.currency,
            billingPeriod: p.billing_period,
            trialDays: entitlement.trialEligible ? p.trial_days : 0,
          })),
        });
        return;
      }

      if (method === 'GET' && path === '/v1/subscription/status') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        sendJson(res, 200, getUserEntitlement(db, user.id));
        return;
      }

      if (method === 'POST' && path === '/v1/subscription/verify-play-purchase') {
        const user = requireAuth(db, req, res);
        if (!user) return;
        const body = await readJsonBody(req);
        const planId = String(body.planId || 'all_access_monthly');
        const purchaseToken = String(body.purchaseToken || '').trim();
        if (!purchaseToken) {
          sendError(res, 400, 'VALIDATION_ERROR', 'purchaseToken is required');
          return;
        }
        // In production, call Google Play Developer API purchases.subscriptionsv2.get
        // before applying. Here we support sandbox tokens when enabled.
        if (!config.enableDevBillingSandbox && purchaseToken.startsWith('sandbox_')) {
          sendError(res, 403, 'SANDBOX_DISABLED', 'Sandbox tokens disabled in production');
          return;
        }
        const requestTrial = body.requestTrial !== false;
        const entitlement = applyVerifiedPurchase(db, {
          userId: user.id,
          planId,
          purchaseToken,
          requestTrial,
        });
        sendJson(res, 200, { verified: true, entitlement });
        return;
      }

      // Google Play RTDN Pub/Sub Webhook
      if (method === 'POST' && path === '/v1/webhooks/google-play-rtdn') {
        const secret = req.headers['x-rtdn-secret'] || url.searchParams.get('secret') || '';
        if (!safeEqualString(secret, config.rtdnWebhookSecret)) {
          sendError(res, 401, 'INVALID_WEBHOOK_SECRET', 'Invalid RTDN webhook secret');
          return;
        }
        const body = await readJsonBody(req);
        const eventId = String(body.message?.messageId || body.eventId || randomUUID());
        let decoded = body;
        if (body.message?.data) {
          try {
            decoded = JSON.parse(Buffer.from(body.message.data, 'base64').toString('utf8'));
          } catch {
            sendError(res, 400, 'INVALID_RTDN_PAYLOAD', 'Could not decode base64 Pub/Sub message');
            return;
          }
        }
        const subNotif = decoded.subscriptionNotification || decoded;
        const result = applyRtdnEvent(db, {
          eventId,
          purchaseToken: subNotif.purchaseToken,
          notificationType: subNotif.notificationType,
          periodEndIso: subNotif.periodEndIso || null,
          rawPayload: decoded,
        });
        sendJson(res, 200, { ok: true, eventId, ...result });
        return;
      }

      // Admin APIs
      if (method === 'POST' && path === '/v1/admin/shows') {
        if (!requireAdmin(db, req, res)) return;
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const host = String(body.host || '').trim();
        if (!title || !host) {
          sendError(res, 400, 'VALIDATION_ERROR', 'title and host are required');
          return;
        }
        const id = body.id ? String(body.id) : `show-${randomUUID().slice(0, 8)}`;
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO shows (id, title, host, description, cover_url, language, is_featured, is_published, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
        `).run(
          id,
          title,
          host,
          String(body.description || ''),
          body.coverUrl || `https://picsum.photos/seed/${id}/600/600`,
          body.language || 'en',
          body.isFeatured ? 1 : 0,
          now,
        );
        if (Array.isArray(body.categorySlugs)) {
          const findCat = db.prepare('SELECT id FROM categories WHERE slug = ?');
          const link = db.prepare('INSERT OR IGNORE INTO show_categories (show_id, category_id) VALUES (?, ?)');
          for (const slug of body.categorySlugs) {
            const cat = findCat.get(String(slug));
            if (cat) link.run(id, cat.id);
          }
        }
        const show = db.prepare('SELECT * FROM shows WHERE id = ?').get(id);
        sendJson(res, 201, { show: serializeShow(db, show) });
        return;
      }

      if (method === 'POST' && path === '/v1/admin/episodes') {
        if (!requireAdmin(db, req, res)) return;
        const body = await readJsonBody(req);
        const showId = String(body.showId || '');
        const title = String(body.title || '').trim();
        const accessTier = String(body.accessTier || 'FREE').toUpperCase();
        if (!db.prepare('SELECT id FROM shows WHERE id = ?').get(showId)) {
          sendError(res, 404, 'SHOW_NOT_FOUND', 'Target show not found');
          return;
        }
        if (!title || !['FREE', 'LOCKED'].includes(accessTier)) {
          sendError(res, 400, 'VALIDATION_ERROR', 'title and valid accessTier (FREE|LOCKED) required');
          return;
        }
        const id = `ep-${randomUUID().slice(0, 8)}`;
        const key = `${id}.wav`;
        generateSampleWav(join(storageDir, key), { durationSec: 4, baseFreq: accessTier === 'LOCKED' ? 311.13 : 261.63 });
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO episodes (id, show_id, season_no, episode_no, title, description, duration_sec, audio_storage_key, access_tier, play_count, published_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
        `).run(
          id,
          showId,
          Number(body.seasonNo || 1),
          Number(body.episodeNo || 1),
          title,
          String(body.description || ''),
          Math.max(10, Number(body.durationSec || 1200)),
          key,
          accessTier,
          now,
        );
        const ep = db.prepare('SELECT e.*, s.title AS show_title FROM episodes e JOIN shows s ON s.id = e.show_id WHERE e.id = ?').get(id);
        sendJson(res, 201, { episode: serializeEpisode(ep, { status: 'ACTIVE', hasPremiumAccess: true, trialEligible: false }, baseUrl) });
        return;
      }

      const adminEpMatch = /^\/v1\/admin\/episodes\/([^/]+)$/.exec(path);
      if (method === 'PATCH' && adminEpMatch) {
        if (!requireAdmin(db, req, res)) return;
        const episodeId = decodeURIComponent(adminEpMatch[1]);
        const ep = db.prepare('SELECT * FROM episodes WHERE id = ?').get(episodeId);
        if (!ep) {
          sendError(res, 404, 'EPISODE_NOT_FOUND', 'Episode not found');
          return;
        }
        const body = await readJsonBody(req);
        const title = body.title !== undefined ? String(body.title).trim() : ep.title;
        const accessTier = body.accessTier !== undefined ? String(body.accessTier).toUpperCase() : ep.access_tier;
        if (!['FREE', 'LOCKED'].includes(accessTier)) {
          sendError(res, 400, 'VALIDATION_ERROR', 'accessTier must be FREE or LOCKED');
          return;
        }
        db.prepare('UPDATE episodes SET title = ?, access_tier = ? WHERE id = ?').run(title, accessTier, episodeId);
        sendJson(res, 200, { id: episodeId, title, accessTier });
        return;
      }

      // Static Admin & Access Control Preview Console
      if (method === 'GET' && serveStaticFile(res, path)) {
        return;
      }

      sendError(res, 404, 'NOT_FOUND', `Route ${method} ${path} not found`);
    } catch (err) {
      const status = err.statusCode || 500;
      sendError(res, status, err.code || 'INTERNAL_ERROR', err.message || 'Internal server error');
    }
  });

  server.db = db;
  return server;
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  const server = createAppServer();
  server.listen(config.port, config.host, () => {
    console.log(`Podcast OTT backend running at http://${config.host}:${config.port}`);
    console.log(`Demo accounts: listener@soundwave.ott / listen1234 | vip@soundwave.ott / vip1234 | admin@soundwave.ott / admin1234`);
  });
}
