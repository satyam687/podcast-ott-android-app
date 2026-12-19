import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../src/server.js';
import { config } from '../src/config.js';

describe('Podcast OTT Backend API', () => {
  let server;
  let baseUrl;
  let tmpStorage;

  before(async () => {
    tmpStorage = mkdtempSync(join(tmpdir(), 'podcast-ott-test-'));
    server = createAppServer({ dbPath: ':memory:', storageDir: tmpStorage });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    server.db.close();
    rmSync(tmpStorage, { recursive: true, force: true });
  });

  async function req(path, { method = 'GET', token = null, body = undefined, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, headers: res.headers, data };
  }

  it('serves health check and home feed for guests', async () => {
    const health = await req('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    const home = await req('/v1/home');
    assert.equal(home.status, 200);
    assert.ok(home.data.featuredShows.length >= 2);
    assert.equal(home.data.entitlement.status, 'GUEST');
  });

  it('searches shows and filters episodes by FREE and LOCKED tier', async () => {
    const all = await req('/v1/search?q=Midnight');
    assert.equal(all.status, 200);
    assert.ok(all.data.shows.some((s) => s.id === 'show-midnight'));

    const freeOnly = await req('/v1/search?tier=FREE');
    assert.equal(freeOnly.status, 200);
    assert.ok(freeOnly.data.episodes.every((e) => e.accessTier === 'FREE'));

    const lockedOnly = await req('/v1/search?tier=LOCKED');
    assert.equal(lockedOnly.status, 200);
    assert.ok(lockedOnly.data.episodes.length >= 3);
    assert.ok(lockedOnly.data.episodes.every((e) => e.accessTier === 'LOCKED'));
  });

  it('allows free episode streaming with HTTP Range support and blocks locked episodes for guests', async () => {
    const freeStream = await req('/v1/episodes/ep-signal-1/stream-url', { method: 'POST' });
    assert.equal(freeStream.status, 200);
    assert.ok(freeStream.data.streamUrl.includes('/v1/media/stream/ep-signal-1'));

    // Verify signed URL serves real WAV audio bytes with Range 206
    const rangeRes = await fetch(freeStream.data.streamUrl, { headers: { Range: 'bytes=0-43' } });
    assert.equal(rangeRes.status, 206);
    const buf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');

    // Tampered signature must be rejected
    const badRes = await fetch(`${freeStream.data.streamUrl}tampered`);
    assert.equal(badRes.status, 403);

    // Locked episode denied for guests
    const locked = await req('/v1/episodes/ep-signal-2/stream-url', { method: 'POST' });
    assert.equal(locked.status, 403);
    assert.equal(locked.data.error, 'PAYWALL_REQUIRED');
  });

  it('manages registration, favourites, playlists, reorder, and playback progress', async () => {
    const reg = await req('/v1/auth/register', {
      method: 'POST',
      body: { email: 'newuser@example.com', password: 'password123', displayName: 'Test Listener' },
    });
    assert.equal(reg.status, 201);
    const token = reg.data.accessToken;

    // Favourite
    const favAdd = await req('/v1/favourites', {
      method: 'POST',
      token,
      body: { entityType: 'EPISODE', entityId: 'ep-signal-1' },
    });
    assert.equal(favAdd.status, 201);
    const favList = await req('/v1/favourites', { token });
    assert.equal(favList.data.episodes.length, 1);

    // Create playlist & add 2 items & reorder
    const pl = await req('/v1/playlists', {
      method: 'POST',
      token,
      body: { name: 'Road Trip', description: 'Long drives' },
    });
    assert.equal(pl.status, 201);
    const pid = pl.data.id;

    await req(`/v1/playlists/${pid}/items`, { method: 'POST', token, body: { episodeId: 'ep-signal-1' } });
    await req(`/v1/playlists/${pid}/items`, { method: 'POST', token, body: { episodeId: 'ep-calm-1' } });
    await req(`/v1/playlists/${pid}/reorder`, { method: 'PUT', token, body: { episodeIds: ['ep-calm-1', 'ep-signal-1'] } });

    const detail = await req(`/v1/playlists/${pid}`, { token });
    assert.deepEqual(detail.data.episodes.map((e) => e.id), ['ep-calm-1', 'ep-signal-1']);

    // Playback progress
    const prog = await req('/v1/episodes/ep-signal-1/progress', {
      method: 'PUT',
      token,
      body: { positionSec: 325, completed: false },
    });
    assert.equal(prog.status, 200);
    const cont = await req('/v1/continue-listening', { token });
    assert.equal(cont.data.episodes[0].positionSec, 325);
  });

  it('enforces full free-trial -> locked download lease -> RTDN expiry lifecycle without trial reuse', async () => {
    const reg = await req('/v1/auth/register', {
      method: 'POST',
      body: { email: 'trialuser@example.com', password: 'password123', displayName: 'Trial Tester' },
    });
    const token = reg.data.accessToken;

    // Locked download blocked before trial
    const dlBlocked = await req('/v1/episodes/ep-midnight-2/download-lease', {
      method: 'POST',
      token,
      body: { deviceId: 'pixel-9' },
    });
    assert.equal(dlBlocked.status, 403);

    // Free download allowed before trial (unencrypted)
    const freeDl = await req('/v1/episodes/ep-midnight-1/download-lease', {
      method: 'POST',
      token,
      body: { deviceId: 'pixel-9' },
    });
    assert.equal(freeDl.status, 200);
    assert.equal(freeDl.data.isEncrypted, false);

    // Start 7-day free trial
    const purchaseToken = 'sandbox_trial_tok_001';
    const sub = await req('/v1/subscription/verify-play-purchase', {
      method: 'POST',
      token,
      body: { planId: 'all_access_monthly', purchaseToken, requestTrial: true },
    });
    assert.equal(sub.status, 200);
    assert.equal(sub.data.entitlement.status, 'FREE_TRIAL');
    assert.equal(sub.data.entitlement.hasPremiumAccess, true);
    assert.equal(sub.data.entitlement.trialEligible, false);

    // Locked stream & encrypted download lease now allowed
    const lockedStream = await req('/v1/episodes/ep-midnight-2/stream-url', { method: 'POST', token });
    assert.equal(lockedStream.status, 200);

    const lockedDl = await req('/v1/episodes/ep-midnight-2/download-lease', {
      method: 'POST',
      token,
      body: { deviceId: 'pixel-9' },
    });
    assert.equal(lockedDl.status, 200);
    assert.equal(lockedDl.data.isEncrypted, true);
    assert.equal(lockedDl.data.encryptionAlgorithm, 'AES-256-GCM');
    assert.ok(lockedDl.data.contentKeyBase64);
    assert.ok(lockedDl.data.leaseExpiresAt);

    // Simulate RTDN EXPIRED webhook (type 13)
    const rtdn = await req('/v1/webhooks/google-play-rtdn', {
      method: 'POST',
      headers: { 'X-RTDN-Secret': config.rtdnWebhookSecret },
      body: {
        eventId: 'evt-expire-001',
        purchaseToken,
        notificationType: 13,
      },
    });
    assert.equal(rtdn.status, 200);
    assert.equal(rtdn.data.duplicate, false);

    // Duplicate webhook is ignored idempotently
    const rtdnDup = await req('/v1/webhooks/google-play-rtdn', {
      method: 'POST',
      headers: { 'X-RTDN-Secret': config.rtdnWebhookSecret },
      body: { eventId: 'evt-expire-001', purchaseToken, notificationType: 13 },
    });
    assert.equal(rtdnDup.data.duplicate, true);

    // Access is revoked & offline locked lease is expired
    const deniedAgain = await req('/v1/episodes/ep-midnight-2/stream-url', { method: 'POST', token });
    assert.equal(deniedAgain.status, 403);
    assert.equal(deniedAgain.data.details.lockReason, 'SUBSCRIPTION_EXPIRED');

    const dls = await req('/v1/downloads', { token });
    const lockedRecord = dls.data.downloads.find((d) => d.episodeId === 'ep-midnight-2');
    assert.equal(lockedRecord.isLeaseExpired, true);

    // Resubscribing does NOT grant a second free trial
    const resub = await req('/v1/subscription/verify-play-purchase', {
      method: 'POST',
      token,
      body: { planId: 'all_access_monthly', purchaseToken: 'sandbox_paid_tok_002', requestTrial: true },
    });
    assert.equal(resub.status, 200);
    assert.equal(resub.data.entitlement.status, 'ACTIVE');
    assert.equal(resub.data.entitlement.isTrial, false);
  });

  it('protects admin routes from listeners and lets admins publish locked episodes', async () => {
    const listenerLogin = await req('/v1/auth/login', {
      method: 'POST',
      body: { email: 'listener@soundwave.ott', password: 'listen1234' },
    });
    const forbidden = await req('/v1/admin/episodes', {
      method: 'POST',
      token: listenerLogin.data.accessToken,
      body: { showId: 'show-signal', title: 'Unauthorized', accessTier: 'FREE' },
    });
    assert.equal(forbidden.status, 403);

    const adminLogin = await req('/v1/auth/login', {
      method: 'POST',
      body: { email: 'admin@soundwave.ott', password: 'admin1234' },
    });
    const created = await req('/v1/admin/episodes', {
      method: 'POST',
      token: adminLogin.data.accessToken,
      body: { showId: 'show-signal', title: 'Admin Exclusive Ep', accessTier: 'LOCKED', durationSec: 1800 },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.episode.accessTier, 'LOCKED');

    const analytics = await req('/v1/admin/analytics', { token: adminLogin.data.accessToken });
    assert.equal(analytics.status, 200);
    assert.ok(analytics.data.stats.lockedEpisodes >= 1);
  });

  it('serves local SVG cover artwork and supports following and download deletion', async () => {
    const coverRes = await fetch(`${baseUrl}/v1/covers/show-signal.svg`);
    assert.equal(coverRes.status, 200);
    assert.ok(coverRes.headers.get('content-type').includes('image/svg+xml'));
    const svg = await coverRes.text();
    assert.ok(svg.includes('<svg'));

    const login = await req('/v1/auth/login', {
      method: 'POST',
      body: { email: 'listener@soundwave.ott', password: 'listen1234' },
    });
    const token = login.data.accessToken;

    await req('/v1/shows/show-signal/follow', { method: 'POST', token });
    const following = await req('/v1/following', { token });
    assert.equal(following.status, 200);
    assert.ok(following.data.shows.some((s) => s.id === 'show-signal'));

    await req('/v1/episodes/ep-signal-1/download-lease', { method: 'POST', token, body: { deviceId: 'dev-1' } });
    const delDl = await req('/v1/downloads/ep-signal-1', { method: 'DELETE', token });
    assert.equal(delDl.status, 200);
    assert.equal(delDl.data.deleted, true);
  });
});
