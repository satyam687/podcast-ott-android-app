import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { hashPassword } from './security.js';
import { ensureSampleAudioFiles } from './audio.js';

export function openDatabase(dbPath = config.dbPath) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  initSchema(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      display_name TEXT NOT NULL,
      auth_provider TEXT NOT NULL DEFAULT 'email',
      role TEXT NOT NULL DEFAULT 'listener',
      has_used_trial INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS shows (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      host TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cover_url TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      is_featured INTEGER NOT NULL DEFAULT 0,
      is_published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS show_categories (
      show_id TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      PRIMARY KEY (show_id, category_id)
    );

    CREATE TABLE IF NOT EXISTS episodes (
      id TEXT PRIMARY KEY,
      show_id TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
      season_no INTEGER NOT NULL DEFAULT 1,
      episode_no INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      duration_sec INTEGER NOT NULL,
      audio_storage_key TEXT NOT NULL,
      preview_storage_key TEXT,
      access_tier TEXT NOT NULL DEFAULT 'FREE' CHECK (access_tier IN ('FREE', 'LOCKED')),
      play_count INTEGER NOT NULL DEFAULT 0,
      published_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_plans (
      id TEXT PRIMARY KEY,
      play_product_id TEXT NOT NULL,
      play_base_plan_id TEXT NOT NULL,
      play_offer_id TEXT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      billing_period TEXT NOT NULL,
      trial_days INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES subscription_plans(id),
      play_purchase_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('FREE_TRIAL','ACTIVE','GRACE_PERIOD','CANCELLED_PENDING_END','EXPIRED','REVOKED')),
      is_trial INTEGER NOT NULL DEFAULT 0,
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      auto_renew INTEGER NOT NULL DEFAULT 1,
      last_rtdn_event_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS playlist_items (
      playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      PRIMARY KEY (playlist_id, episode_id)
    );

    CREATE TABLE IF NOT EXISTS favourites (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('SHOW', 'EPISODE')),
      entity_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, entity_type, entity_id)
    );

    CREATE TABLE IF NOT EXISTS follows (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      show_id TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, show_id)
    );

    CREATE TABLE IF NOT EXISTS download_records (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      lease_token_id TEXT NOT NULL,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, episode_id, device_id)
    );

    CREATE TABLE IF NOT EXISTS playback_progress (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
      position_sec INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, episode_id)
    );

    CREATE TABLE IF NOT EXISTS rtdn_events (
      event_id TEXT PRIMARY KEY,
      purchase_token TEXT,
      notification_type INTEGER,
      payload_json TEXT NOT NULL,
      processed_at TEXT NOT NULL
    );
  `);
}

export function seedDatabase(db, storageDir = config.storageDir) {
  const existingShowCount = db.prepare('SELECT COUNT(*) AS count FROM shows').get().count;
  if (existingShowCount > 0) return;

  const now = new Date();
  const daysAgo = (d) => new Date(now.getTime() - d * 86400 * 1000).toISOString();

  // Plans
  const insertPlan = db.prepare(`
    INSERT INTO subscription_plans
      (id, play_product_id, play_base_plan_id, play_offer_id, name, description, price_cents, currency, billing_period, trial_days, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  insertPlan.run(
    'all_access_monthly',
    'ott_all_access',
    'monthly-auto',
    'free-trial-7d',
    'All-Access Monthly',
    'Unlock every locked show, ad-free streaming, and offline downloads. Includes 7-day free trial for new subscribers.',
    499,
    'USD',
    'P1M',
    7,
  );
  insertPlan.run(
    'all_access_annual',
    'ott_all_access',
    'annual-auto',
    'free-trial-14d',
    'All-Access Annual',
    'Save 33% yearly with full access to every locked episode and offline listening. Includes 14-day free trial.',
    3999,
    'USD',
    'P1Y',
    14,
  );

  // Demo Users
  const insertUser = db.prepare(`
    INSERT INTO users (id, email, password_hash, display_name, auth_provider, role, has_used_trial, created_at)
    VALUES (?, ?, ?, ?, 'email', ?, ?, ?)
  `);
  const adminId = 'usr-admin-001';
  const freeUserId = 'usr-free-001';
  const subUserId = 'usr-sub-001';

  insertUser.run(adminId, 'admin@soundwave.ott', hashPassword('admin1234'), 'Studio Admin', 'admin', 0, daysAgo(60));
  insertUser.run(freeUserId, 'listener@soundwave.ott', hashPassword('listen1234'), 'Maya Patel', 'listener', 0, daysAgo(20));
  insertUser.run(subUserId, 'vip@soundwave.ott', hashPassword('vip1234'), 'Arjun Rao', 'listener', 1, daysAgo(45));

  // Give VIP user an active subscription
  db.prepare(`
    INSERT INTO subscriptions
      (id, user_id, plan_id, play_purchase_token, status, is_trial, current_period_start, current_period_end, auto_renew, created_at, updated_at)
    VALUES (?, ?, 'all_access_monthly', 'tok_seed_vip_active', 'ACTIVE', 0, ?, ?, 1, ?, ?)
  `).run(
    randomUUID(),
    subUserId,
    daysAgo(5),
    new Date(now.getTime() + 25 * 86400 * 1000).toISOString(),
    daysAgo(5),
    daysAgo(5),
  );

  // Categories
  const categories = [
    ['cat-tech', 'technology', 'Technology', 1],
    ['cat-crime', 'true-crime', 'True Crime', 2],
    ['cat-biz', 'business', 'Business', 3],
    ['cat-well', 'wellness', 'Wellness', 4],
    ['cat-hist', 'history', 'History', 5],
  ];
  const insertCat = db.prepare('INSERT INTO categories (id, slug, name, sort_order) VALUES (?, ?, ?, ?)');
  for (const c of categories) insertCat.run(...c);

  // Shows
  const shows = [
    {
      id: 'show-signal',
      title: 'Signal & Noise',
      host: 'Elena Navarro',
      description: 'Deep dives into AI engineering, mobile systems, and the builders shaping tomorrow.',
      coverUrl: 'https://picsum.photos/seed/signal-noise/600/600',
      isFeatured: 1,
      categories: ['cat-tech', 'cat-biz'],
    },
    {
      id: 'show-midnight',
      title: 'Midnight Ledger',
      host: 'David Chen',
      description: 'Investigative true-crime stories about forgotten financial mysteries and cold cases.',
      coverUrl: 'https://picsum.photos/seed/midnight-ledger/600/600',
      isFeatured: 1,
      categories: ['cat-crime', 'cat-hist'],
    },
    {
      id: 'show-calm',
      title: 'Quiet Hours',
      host: 'Dr. Kavita Mehta',
      description: 'Evidence-based focus routines, sleep science, and practical mindfulness for busy minds.',
      coverUrl: 'https://picsum.photos/seed/quiet-hours/600/600',
      isFeatured: 0,
      categories: ['cat-well'],
    },
    {
      id: 'show-founders',
      title: 'First Hundred Days',
      host: 'Samir Kulkarni',
      description: 'Candid conversations with founders navigating product-market fit, pricing, and hiring.',
      coverUrl: 'https://picsum.photos/seed/first-hundred/600/600',
      isFeatured: 1,
      categories: ['cat-biz', 'cat-tech'],
    },
  ];
  const insertShow = db.prepare(`
    INSERT INTO shows (id, title, host, description, cover_url, language, is_featured, is_published, created_at)
    VALUES (?, ?, ?, ?, ?, 'en', ?, 1, ?)
  `);
  const insertShowCat = db.prepare('INSERT INTO show_categories (show_id, category_id) VALUES (?, ?)');
  for (const s of shows) {
    insertShow.run(s.id, s.title, s.host, s.description, s.coverUrl, s.isFeatured, daysAgo(40));
    for (const cid of s.categories) insertShowCat.run(s.id, cid);
  }

  // Episodes + procedural playable audio files
  const episodes = [
    {
      id: 'ep-signal-1',
      showId: 'show-signal',
      seasonNo: 1,
      episodeNo: 1,
      title: 'Designing Offline-First Audio Apps',
      description: 'How Media3 caching, Room state, and graceful retries keep podcasts playing underground.',
      durationSec: 1840,
      key: 'ep-signal-1.wav',
      tier: 'FREE',
      plays: 1420,
      daysAgo: 12,
      freq: 261.63,
    },
    {
      id: 'ep-signal-2',
      showId: 'show-signal',
      seasonNo: 1,
      episodeNo: 2,
      title: 'Bonus: Encrypted Downloads & Lease Tokens',
      description: 'Subscriber deep-dive on protecting locked audio offline without breaking listener UX.',
      durationSec: 2150,
      key: 'ep-signal-2.wav',
      previewKey: 'ep-signal-2-preview.wav',
      tier: 'LOCKED',
      plays: 860,
      daysAgo: 5,
      freq: 293.66,
    },
    {
      id: 'ep-midnight-1',
      showId: 'show-midnight',
      seasonNo: 1,
      episodeNo: 1,
      title: 'The Missing Cargo Manifest',
      description: 'In 1998, a freight ship docked in Rotterdam with half a vault missing.',
      durationSec: 2520,
      key: 'ep-midnight-1.wav',
      tier: 'FREE',
      plays: 3120,
      daysAgo: 18,
      freq: 220.0,
    },
    {
      id: 'ep-midnight-2',
      showId: 'show-midnight',
      seasonNo: 1,
      episodeNo: 2,
      title: 'Part 2: The Harbor Master Tape (Locked)',
      description: 'Subscribers hear the restored audio transcript and exclusive investigator commentary.',
      durationSec: 2890,
      key: 'ep-midnight-2.wav',
      previewKey: 'ep-midnight-2-preview.wav',
      tier: 'LOCKED',
      plays: 1940,
      daysAgo: 9,
      freq: 246.94,
    },
    {
      id: 'ep-midnight-3',
      showId: 'show-midnight',
      seasonNo: 1,
      episodeNo: 3,
      title: 'Finale: Who Signed the Ledger?',
      description: 'The final twist connecting three shell companies across two continents.',
      durationSec: 3100,
      key: 'ep-midnight-3.wav',
      previewKey: 'ep-midnight-3-preview.wav',
      tier: 'LOCKED',
      plays: 2280,
      daysAgo: 2,
      freq: 207.65,
    },
    {
      id: 'ep-calm-1',
      showId: 'show-calm',
      seasonNo: 1,
      episodeNo: 1,
      title: 'Ten Minutes Before Sleep',
      description: 'A gentle guided audio wind-down to drop cortisol after late screen time.',
      durationSec: 640,
      key: 'ep-calm-1.wav',
      tier: 'FREE',
      plays: 4210,
      daysAgo: 15,
      freq: 196.0,
    },
    {
      id: 'ep-founders-1',
      showId: 'show-founders',
      seasonNo: 1,
      episodeNo: 1,
      title: 'Converting Free Trials Into Loyal Listeners',
      description: 'Pricing experiments, paywall copy, and why transparent cancellation builds trust.',
      durationSec: 1980,
      key: 'ep-founders-1.wav',
      tier: 'FREE',
      plays: 1650,
      daysAgo: 7,
      freq: 329.63,
    },
    {
      id: 'ep-founders-2',
      showId: 'show-founders',
      seasonNo: 1,
      episodeNo: 2,
      title: 'Unit Economics of Audio Streaming (Locked)',
      description: 'Bandwidth, CDN egress, retention cohorts, and creator revenue sharing math.',
      durationSec: 2340,
      key: 'ep-founders-2.wav',
      previewKey: 'ep-founders-2-preview.wav',
      tier: 'LOCKED',
      plays: 980,
      daysAgo: 1,
      freq: 349.23,
    },
  ];

  const insertEp = db.prepare(`
    INSERT INTO episodes
      (id, show_id, season_no, episode_no, title, description, duration_sec, audio_storage_key, preview_storage_key, access_tier, play_count, published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const audioSpecs = [];
  for (const ep of episodes) {
    insertEp.run(
      ep.id,
      ep.showId,
      ep.seasonNo,
      ep.episodeNo,
      ep.title,
      ep.description,
      ep.durationSec,
      ep.key,
      ep.previewKey || null,
      ep.tier,
      ep.plays,
      daysAgo(ep.daysAgo),
    );
    audioSpecs.push({ key: ep.key, durationSec: 5, freq: ep.freq });
    if (ep.previewKey) {
      audioSpecs.push({ key: ep.previewKey, durationSec: 2.5, freq: ep.freq * 1.1 });
    }
  }
  ensureSampleAudioFiles(storageDir, audioSpecs);

  // Sample playlist & favourite for free user
  const plId = 'pl-commute-001';
  db.prepare(`
    INSERT INTO playlists (id, user_id, name, description, created_at, updated_at)
    VALUES (?, ?, 'Morning Commute', 'Quick tech and focus episodes for the train.', ?, ?)
  `).run(plId, freeUserId, daysAgo(6), daysAgo(6));
  db.prepare('INSERT INTO playlist_items (playlist_id, episode_id, sort_order, added_at) VALUES (?, ?, 0, ?)').run(plId, 'ep-signal-1', daysAgo(6));
  db.prepare('INSERT INTO playlist_items (playlist_id, episode_id, sort_order, added_at) VALUES (?, ?, 1, ?)').run(plId, 'ep-calm-1', daysAgo(5));
  db.prepare(`INSERT INTO favourites (user_id, entity_type, entity_id, created_at) VALUES (?, 'EPISODE', ?, ?)`).run(freeUserId, 'ep-midnight-1', daysAgo(4));
  db.prepare(`INSERT INTO playback_progress (user_id, episode_id, position_sec, completed, updated_at) VALUES (?, 'ep-signal-1', 420, 0, ?)`).run(freeUserId, daysAgo(1));
}
