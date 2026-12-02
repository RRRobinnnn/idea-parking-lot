CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, accountKey TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL, verifier TEXT NOT NULL, rounds INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    tokenHash TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS auth_limits (
    key TEXT PRIMARY KEY, untilAt INTEGER NOT NULL, attempts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS limits_expiry ON auth_limits(untilAt);
CREATE TABLE IF NOT EXISTS ideas (
    id INTEGER PRIMARY KEY, ownerId INTEGER REFERENCES users(id), requestId TEXT,
    idea TEXT NOT NULL, original TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
    nextStep TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'parked',
    archived INTEGER NOT NULL DEFAULT 0, reviewedAt TEXT,
    version INTEGER NOT NULL DEFAULT 1, createdAt TEXT, updatedAt TEXT,
    UNIQUE (ownerId, requestId)
);
CREATE INDEX IF NOT EXISTS ideas_owner ON ideas(ownerId, id DESC);
