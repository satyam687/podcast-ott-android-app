import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { deriveEpisodeContentKey, signToken } from './security.js';

const ACTIVE_STATUSES = new Set(['FREE_TRIAL', 'ACTIVE', 'GRACE_PERIOD', 'CANCELLED_PENDING_END']);

export function getUserEntitlement(db, userId) {
  if (!userId) {
    return {
      status: 'GUEST',
      hasPremiumAccess: false,
      isTrial: false,
      trialEligible: true,
      planId: null,
      currentPeriodEnd: null,
      autoRenew: false,
    };
  }

  const user = db.prepare('SELECT id, has_used_trial FROM users WHERE id = ?').get(userId);
  if (!user) {
    return {
      status: 'FREE',
      hasPremiumAccess: false,
      isTrial: false,
      trialEligible: false,
      planId: null,
      currentPeriodEnd: null,
      autoRenew: false,
    };
  }

  const sub = db.prepare(`
    SELECT * FROM subscriptions
    WHERE user_id = ?
    ORDER BY updated_at DESC, created_at DESC
    LIMIT 1
  `).get(userId);

  if (!sub) {
    return {
      status: 'FREE',
      hasPremiumAccess: false,
      isTrial: false,
      trialEligible: user.has_used_trial === 0,
      planId: null,
      currentPeriodEnd: null,
      autoRenew: false,
    };
  }

  const nowMs = Date.now();
  const periodEndMs = Date.parse(sub.current_period_end);
  let effectiveStatus = sub.status;

  // Auto-expire past-due periods cleanly
  if (ACTIVE_STATUSES.has(sub.status) && Number.isFinite(periodEndMs) && periodEndMs <= nowMs) {
    effectiveStatus = 'EXPIRED';
    db.prepare(`UPDATE subscriptions SET status = 'EXPIRED', auto_renew = 0, updated_at = ? WHERE id = ?`)
      .run(new Date(nowMs).toISOString(), sub.id);
  }

  const hasPremiumAccess = ACTIVE_STATUSES.has(effectiveStatus);
  return {
    status: effectiveStatus,
    hasPremiumAccess,
    isTrial: Boolean(sub.is_trial) && hasPremiumAccess,
    trialEligible: user.has_used_trial === 0,
    planId: sub.plan_id,
    purchaseToken: sub.play_purchase_token,
    currentPeriodEnd: sub.current_period_end,
    autoRenew: Boolean(sub.auto_renew),
  };
}

export function evaluateEpisodeAccess(episode, entitlement) {
  if (episode.access_tier === 'FREE') {
    return {
      canPlay: true,
      canDownload: true,
      lockReason: null,
    };
  }
  if (entitlement.hasPremiumAccess) {
    return {
      canPlay: true,
      canDownload: true,
      lockReason: null,
    };
  }
  if (entitlement.status === 'GUEST') {
    return {
      canPlay: false,
      canDownload: false,
      lockReason: 'SIGN_IN_AND_SUBSCRIBE',
    };
  }
  if (entitlement.status === 'EXPIRED' || entitlement.status === 'REVOKED') {
    return {
      canPlay: false,
      canDownload: false,
      lockReason: 'SUBSCRIPTION_EXPIRED',
    };
  }
  return {
    canPlay: false,
    canDownload: false,
    lockReason: entitlement.trialEligible ? 'FREE_TRIAL_AVAILABLE' : 'SUBSCRIPTION_REQUIRED',
  };
}

export function computeOfflineLease(userId, episode, entitlement) {
  if (episode.access_tier === 'FREE') {
    const leaseTokenId = randomUUID();
    return {
      leaseTokenId,
      isEncrypted: false,
      contentKeyBase64: null,
      expiresAt: null,
      leaseToken: signToken(
        { typ: 'offline_lease', jti: leaseTokenId, uid: userId, eid: episode.id, tier: 'FREE' },
        config.leaseSignSecret,
        365 * 24 * 3600,
      ),
    };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const periodEndSec = Math.floor(Date.parse(entitlement.currentPeriodEnd) / 1000);
  const maxWindow = entitlement.isTrial ? config.trialOfflineLeaseMaxSec : config.paidOfflineLeaseMaxSec;
  const leaseEndSec = Math.max(nowSec + 60, Math.min(periodEndSec, nowSec + maxWindow));
  const ttlSec = leaseEndSec - nowSec;
  const leaseTokenId = randomUUID();

  return {
    leaseTokenId,
    isEncrypted: true,
    contentKeyBase64: deriveEpisodeContentKey(userId, episode.id),
    expiresAt: new Date(leaseEndSec * 1000).toISOString(),
    leaseToken: signToken(
      {
        typ: 'offline_lease',
        jti: leaseTokenId,
        uid: userId,
        eid: episode.id,
        tier: 'LOCKED',
        status: entitlement.status,
      },
      config.leaseSignSecret,
      ttlSec,
    ),
  };
}

/**
 * Applies a verified Google Play subscription purchase (or dev sandbox token)
 * enforcing single-use free trial eligibility per user account.
 */
export function applyVerifiedPurchase(db, { userId, planId, purchaseToken, requestTrial = true }) {
  const plan = db.prepare('SELECT * FROM subscription_plans WHERE id = ? AND is_active = 1').get(planId);
  if (!plan) {
    const err = new Error('Unknown subscription plan');
    err.statusCode = 404;
    err.code = 'PLAN_NOT_FOUND';
    throw err;
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) {
    const err = new Error('User not found');
    err.statusCode = 404;
    err.code = 'USER_NOT_FOUND';
    throw err;
  }

  const existingToken = db.prepare('SELECT * FROM subscriptions WHERE play_purchase_token = ?').get(purchaseToken);
  if (existingToken && existingToken.user_id !== userId) {
    const err = new Error('Purchase token already linked to another account');
    err.statusCode = 409;
    err.code = 'TOKEN_OWNERSHIP_CONFLICT';
    throw err;
  }

  const grantTrial = Boolean(requestTrial) && plan.trial_days > 0 && user.has_used_trial === 0;
  const now = new Date();
  const durationDays = grantTrial ? plan.trial_days : plan.billing_period === 'P1Y' ? 365 : 30;
  const periodEnd = new Date(now.getTime() + durationDays * 86400 * 1000);
  const status = grantTrial ? 'FREE_TRIAL' : 'ACTIVE';

  if (existingToken) {
    db.prepare(`
      UPDATE subscriptions
      SET plan_id = ?, status = ?, is_trial = ?, current_period_start = ?, current_period_end = ?, auto_renew = 1, updated_at = ?
      WHERE id = ?
    `).run(plan.id, status, grantTrial ? 1 : 0, now.toISOString(), periodEnd.toISOString(), now.toISOString(), existingToken.id);
  } else {
    db.prepare(`
      INSERT INTO subscriptions
        (id, user_id, plan_id, play_purchase_token, status, is_trial, current_period_start, current_period_end, auto_renew, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      randomUUID(),
      userId,
      plan.id,
      purchaseToken,
      status,
      grantTrial ? 1 : 0,
      now.toISOString(),
      periodEnd.toISOString(),
      now.toISOString(),
      now.toISOString(),
    );
  }

  if (grantTrial) {
    db.prepare('UPDATE users SET has_used_trial = 1 WHERE id = ?').run(userId);
  }

  return getUserEntitlement(db, userId);
}

/**
 * Handles Google Play RTDN notification types idempotently:
 * 1 = RECOVERED, 2 = RENEWED, 3 = CANCELLED, 4 = PURCHASED,
 * 6 = IN_GRACE_PERIOD, 12 = REVOKED, 13 = EXPIRED
 */
export function applyRtdnEvent(db, { eventId, purchaseToken, notificationType, periodEndIso = null, rawPayload = {} }) {
  const already = db.prepare('SELECT event_id FROM rtdn_events WHERE event_id = ?').get(eventId);
  if (already) {
    return { duplicate: true };
  }

  const now = new Date();
  const sub = db.prepare('SELECT * FROM subscriptions WHERE play_purchase_token = ?').get(purchaseToken);
  if (sub) {
    const plan = db.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(sub.plan_id);
    const defaultRenewDays = plan?.billing_period === 'P1Y' ? 365 : 30;
    const nextEnd = periodEndIso || new Date(now.getTime() + defaultRenewDays * 86400 * 1000).toISOString();

    switch (Number(notificationType)) {
      case 1: // RECOVERED
      case 2: // RENEWED
      case 4: // PURCHASED
        db.prepare(`
          UPDATE subscriptions
          SET status = 'ACTIVE', is_trial = 0, current_period_start = ?, current_period_end = ?, auto_renew = 1, last_rtdn_event_at = ?, updated_at = ?
          WHERE id = ?
        `).run(now.toISOString(), nextEnd, now.toISOString(), now.toISOString(), sub.id);
        break;
      case 3: // CANCELLED (retains access until current period end)
        db.prepare(`
          UPDATE subscriptions
          SET status = 'CANCELLED_PENDING_END', auto_renew = 0, last_rtdn_event_at = ?, updated_at = ?
          WHERE id = ?
        `).run(now.toISOString(), now.toISOString(), sub.id);
        break;
      case 6: // IN_GRACE_PERIOD
        db.prepare(`
          UPDATE subscriptions
          SET status = 'GRACE_PERIOD', current_period_end = ?, last_rtdn_event_at = ?, updated_at = ?
          WHERE id = ?
        `).run(periodEndIso || new Date(now.getTime() + 7 * 86400 * 1000).toISOString(), now.toISOString(), now.toISOString(), sub.id);
        break;
      case 12: // REVOKED
        db.prepare(`
          UPDATE subscriptions
          SET status = 'REVOKED', auto_renew = 0, current_period_end = ?, last_rtdn_event_at = ?, updated_at = ?
          WHERE id = ?
        `).run(now.toISOString(), now.toISOString(), now.toISOString(), sub.id);
        break;
      case 13: // EXPIRED
        db.prepare(`
          UPDATE subscriptions
          SET status = 'EXPIRED', auto_renew = 0, current_period_end = ?, last_rtdn_event_at = ?, updated_at = ?
          WHERE id = ?
        `).run(periodEndIso || now.toISOString(), now.toISOString(), now.toISOString(), sub.id);
        break;
      default:
        break;
    }

    // Revoke offline lease timestamps if user lost premium access
    if (Number(notificationType) === 12 || Number(notificationType) === 13) {
      db.prepare(`
        UPDATE download_records
        SET lease_expires_at = ?
        WHERE user_id = ? AND episode_id IN (SELECT id FROM episodes WHERE access_tier = 'LOCKED')
      `).run(now.toISOString(), sub.user_id);
    }
  }

  db.prepare(`
    INSERT INTO rtdn_events (event_id, purchase_token, notification_type, payload_json, processed_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(eventId, purchaseToken || null, Number(notificationType) || 0, JSON.stringify(rawPayload), now.toISOString());

  return { duplicate: false, matchedSubscription: Boolean(sub) };
}
