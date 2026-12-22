-- C367: Multi-Language Localization System (vi / en / zh)
-- Split by module (5 Core + 10 Feature) with per-(locale, module) integer versioning.

CREATE TABLE IF NOT EXISTS lang_keys (
    module      TEXT NOT NULL,
    key         TEXT NOT NULL,
    vi          TEXT NOT NULL,
    en          TEXT NOT NULL DEFAULT '',
    zh          TEXT NOT NULL DEFAULT '',
    note        TEXT NOT NULL DEFAULT '',
    updated_by  TEXT NOT NULL DEFAULT '',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (module, key)
);

CREATE INDEX IF NOT EXISTS idx_lang_keys_module ON lang_keys (module);
CREATE INDEX IF NOT EXISTS idx_lang_keys_updated_at ON lang_keys (updated_at DESC);

CREATE TABLE IF NOT EXISTS lang_module_versions (
    locale       TEXT NOT NULL,
    module       TEXT NOT NULL,
    version      INT NOT NULL DEFAULT 1,
    content_hash TEXT NOT NULL DEFAULT '',
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (locale, module)
);

CREATE TABLE IF NOT EXISTS lang_published_bundles (
    locale       TEXT NOT NULL,
    module       TEXT NOT NULL,
    version      INT NOT NULL DEFAULT 1,
    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (locale, module)
);
