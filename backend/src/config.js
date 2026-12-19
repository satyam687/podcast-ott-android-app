import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = join(__dirname, '..');

export const config = {
  port: Number(process.env.PORT || 8080),
  host: process.env.HOST || '127.0.0.1',
  dbPath: process.env.DB_PATH || join(ROOT_DIR, 'data', 'podcast_ott.sqlite'),
  storageDir: process.env.STORAGE_DIR || join(ROOT_DIR, 'storage'),
  jwtSecret: process.env.JWT_SECRET || 'dev-jwt-secret-change-in-production-32bytes',
  urlSignSecret: process.env.URL_SIGN_SECRET || 'dev-url-sign-secret-change-in-production',
  leaseSignSecret: process.env.LEASE_SIGN_SECRET || 'dev-lease-sign-secret-change-in-production',
  rtdnWebhookSecret: process.env.RTDN_WEBHOOK_SECRET || 'dev-rtdn-shared-secret',
  accessTokenTtlSec: Number(process.env.ACCESS_TOKEN_TTL_SEC || 3600),
  refreshTokenTtlSec: Number(process.env.REFRESH_TOKEN_TTL_SEC || 60 * 60 * 24 * 30),
  streamUrlTtlSec: Number(process.env.STREAM_URL_TTL_SEC || 900),
  trialOfflineLeaseMaxSec: 72 * 3600,
  paidOfflineLeaseMaxSec: 7 * 24 * 3600,
  enableDevBillingSandbox: process.env.ENABLE_DEV_BILLING_SANDBOX !== 'false',
};
