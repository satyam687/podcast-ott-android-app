
<img width="1015" height="593" alt="Screenshot 2026-12-19 145959" src="https://github.com/user-attachments/assets/82270b69-2920-4e09-ad44-58876163b317" />







# SoundWave OTT — Android Podcast OTT Platform

Full starter implementation of an Android audio OTT platform for podcasts and on-demand shows, featuring:
- Show discovery, categories, and filtered search (`FREE` vs `LOCKED`)
- Background playback architecture (`Media3` `ExoPlayer` + `MediaSessionService`) and HTTP Range signed audio streaming
- Offline downloads with server-issued **AES-256-GCM content keys and time-bounded lease tokens**
- Favourites, show following, playback progress sync, and personal playlists with reorder support
- Free-trial-to-subscription access control via **Google Play Billing v7+** and **RTDN Pub/Sub webhooks**
- Zero-dependency **Node.js 22** backend API with SQLite dev DB, production **PostgreSQL schema**, and built-in **Studio & Access Control Console**

## Repository Layout

```text
g:\Real world project\
├── android/                 # Kotlin + Jetpack Compose + Material 3 + Media3 + Play Billing v7+
│   ├── app/src/main/java/com/soundwave/ott/
│   │   ├── billing/         # BillingManager (free trial offers, server verification)
│   │   ├── data/            # Retrofit API, DTOs, Room offline database
│   │   ├── media/           # Media3 PlaybackService & EpisodeDownloadService
│   │   ├── ui/              # Theme, Home, Search, Library, Profile, MiniPlayer, Paywall
│   │   └── MainActivity.kt
│   └── gradle/libs.versions.toml
├── backend/                 # Runnable Node.js 22 REST API (zero npm dependencies)
│   ├── db/schema.sql        # Production PostgreSQL DDL with TSVECTOR GIN search indexes
│   ├── public/              # Web Studio Admin & Access Control Preview Console
│   ├── src/
│   │   ├── audio.js         # Procedural WAV generator for instant playable sample episodes
│   │   ├── config.js        # Env-driven runtime config
│   │   ├── db.js            # SQLite schema + rich demo catalog seed
│   │   ├── entitlement.js   # Subscription state machine, offline leases, RTDN handler
│   │   ├── security.js      # scrypt password hashing, HS256 JWT, HMAC signed media URLs
│   │   └── server.js        # REST API + HTTP Range streaming + static console
│   └── tests/api.test.js    # Automated end-to-end API & access control tests
└── docs/
    └── openapi.yaml         # Shared OpenAPI 3.1 contract
```

## Quick Start — Backend & Studio Console

Requires **Node.js 22.5+** (no `npm install` needed).

```powershell
cd "g:\Real world project\backend"
npm start
```

Open `http://127.0.0.1:8080` in your browser to use the **Studio & Access Control Console**.

### Demo Accounts

| Role | Email | Password | State |
| --- | --- | --- | --- |
| Free Listener | `listener@soundwave.ott` | `listen1234` | `FREE` (trial eligible) |
| Subscribed VIP | `vip@soundwave.ott` | `vip1234` | `ACTIVE` (all locked episodes unlocked) |
| Studio Admin | `admin@soundwave.ott` | `admin1234` | Can publish `FREE` / `LOCKED` episodes |

### Run Automated Tests

```powershell
cd "g:\Real world project\backend"
npm test
```

## Quick Start — Android App

> Note: This machine currently does not have Android Studio, the Android SDK, or JDK installed, so the Android project is scaffolded cleanly and ready to open and build in Android Studio.

1. Open `g:\Real world project\android` in **Android Studio Ladybug+** (JDK 17).
2. Let Gradle sync (`libs.versions.toml` uses AGP 8.7.3, Kotlin 2.1.0, Media3 1.5.1, Play Billing 7.1.1).
3. Start the backend locally; the emulator reaches it automatically via `http://10.0.2.2:8080/` (`BuildConfig.API_BASE_URL`).
4. Replace the sample list in `MainActivity.kt` with a Hilt `ViewModel` wired to `PodcastApi`, `LocalDatabase`, `BillingManager`, and `MediaController` connected to `PlaybackService`.
5. Configure your real product ID (`ott_all_access`), base plans (`monthly-auto`, `annual-auto`), and free trial offers (`free-trial-7d`, `free-trial-14d`) in Google Play Console.

## Production Checklist Before Launch

- Replace default secrets in `backend/src/config.js` via environment variables (`JWT_SECRET`, `URL_SIGN_SECRET`, `LEASE_SIGN_SECRET`, `RTDN_WEBHOOK_SECRET`).
- Switch `db.js` from SQLite dev mode to PostgreSQL using `backend/db/schema.sql`.
- Set `ENABLE_DEV_BILLING_SANDBOX=false` and verify purchase tokens against the **Google Play Developer API** (`purchases.subscriptionsv2.get`).
- Store audio in **Cloudflare R2** or **AWS S3** behind a CDN with signed URLs and disable `android:usesCleartextTraffic="true"` in release builds.
- Wire a `Hilt` `MediaModule` supplying a shared `DatabaseProvider`, encrypted `SimpleCache`, and `DownloadManager` to `EpisodeDownloadService`.
