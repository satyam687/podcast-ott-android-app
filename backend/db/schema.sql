-- Production PostgreSQL Schema for Podcast OTT Platform
-- Mirrors the entities defined in the approved project plan.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
    CREATE TYPE episode_access_tier AS ENUM ('FREE', 'LOCKED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE subscription_status AS ENUM (
        'FREE_TRIAL',
        'ACTIVE',
        'GRACE_PERIOD',
        'CANCELLED_PENDING_END',
        'EXPIRED',
        'REVOKED'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE favourite_entity_type AS ENUM ('SHOW', 'EPISODE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           TEXT NOT NULL UNIQUE,
    password_hash   TEXT,
    display_name    TEXT NOT NULL,
    auth_provider   TEXT NOT NULL DEFAULT 'email', -- 'email' | 'google'
    role            TEXT NOT NULL DEFAULT 'listener', -- 'listener' | 'admin'
    has_used_trial  BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categories (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    sort_order  INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS shows (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title           TEXT NOT NULL,
    host            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    cover_url       TEXT,
    language        TEXT NOT NULL DEFAULT 'en',
    is_featured     BOOLEAN NOT NULL DEFAULT FALSE,
    is_published    BOOLEAN NOT NULL DEFAULT TRUE,
    search_vector   TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(host, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(description, '')), 'C')
    ) STORED,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shows_search ON shows USING GIN (search_vector);

CREATE TABLE IF NOT EXISTS show_categories (
    show_id     UUID NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
    category_id UUID NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    PRIMARY KEY (show_id, category_id)
);

CREATE TABLE IF NOT EXISTS episodes (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    show_id           UUID NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
    season_no         INT NOT NULL DEFAULT 1,
    episode_no        INT NOT NULL DEFAULT 1,
    title             TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    duration_sec      INT NOT NULL CHECK (duration_sec > 0),
    audio_storage_key TEXT NOT NULL,
    preview_url       TEXT,
    access_tier       episode_access_tier NOT NULL DEFAULT 'FREE',
    play_count        BIGINT NOT NULL DEFAULT 0,
    published_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    search_vector     TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(description, '')), 'B')
    ) STORED,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_episodes_show_published ON episodes (show_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_episodes_tier ON episodes (access_tier);
CREATE INDEX IF NOT EXISTS idx_episodes_search ON episodes USING GIN (search_vector);

CREATE TABLE IF NOT EXISTS subscription_plans (
    id                TEXT PRIMARY KEY, -- e.g. 'all_access_monthly'
    play_product_id   TEXT NOT NULL,
    play_base_plan_id TEXT NOT NULL,
    play_offer_id     TEXT,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    price_cents       INT NOT NULL,
    currency          TEXT NOT NULL DEFAULT 'USD',
    billing_period    TEXT NOT NULL, -- 'P1M' | 'P1Y'
    trial_days        INT NOT NULL DEFAULT 0,
    is_active         BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id              TEXT NOT NULL REFERENCES subscription_plans(id),
    play_purchase_token  TEXT NOT NULL UNIQUE,
    status               subscription_status NOT NULL,
    is_trial             BOOLEAN NOT NULL DEFAULT FALSE,
    current_period_start TIMESTAMPTZ NOT NULL,
    current_period_end   TIMESTAMPTZ NOT NULL,
    auto_renew           BOOLEAN NOT NULL DEFAULT TRUE,
    last_rtdn_event_at   TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_status ON subscriptions (user_id, status, current_period_end DESC);

CREATE TABLE IF NOT EXISTS playlists (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id UUID NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    episode_id  UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    sort_order  INT NOT NULL DEFAULT 0,
    added_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (playlist_id, episode_id)
);

CREATE INDEX IF NOT EXISTS idx_playlist_items_order ON playlist_items (playlist_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS favourites (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entity_type favourite_entity_type NOT NULL,
    entity_id   UUID NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS follows (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    show_id     UUID NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, show_id)
);

CREATE TABLE IF NOT EXISTS download_records (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    episode_id       UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    device_id        TEXT NOT NULL,
    lease_token_id   TEXT NOT NULL,
    lease_expires_at TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, episode_id, device_id)
);

CREATE TABLE IF NOT EXISTS playback_progress (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    episode_id   UUID NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    position_sec INT NOT NULL DEFAULT 0,
    completed    BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, episode_id)
);
