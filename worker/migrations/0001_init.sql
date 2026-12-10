-- Everyone who has signed in with GitHub. blocked = 1 means they can't leave new comments.
CREATE TABLE users (
  login TEXT PRIMARY KEY,
  name TEXT,
  avatar TEXT,
  blocked INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

-- Signed-in browsers. We keep only a hash of each session token. gh_token is set only for the
-- owner's dashboard sign-in (encrypted), so the dashboard can open and check issues.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  gh_token TEXT
);
CREATE INDEX sessions_login ON sessions (login);

-- Short-lived values for the GitHub sign-in round trip. A state lives from leaving for GitHub to
-- coming back; a code lives from coming back to the page trading it for a session token.
CREATE TABLE auth_temp (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,          -- 'state' or 'code'
  data TEXT NOT NULL,          -- JSON
  created INTEGER NOT NULL
);

-- One comment: where it points, which preset buttons were tapped, an optional note,
-- and the GitHub issue it was turned into, if any.
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  created INTEGER NOT NULL,
  login TEXT NOT NULL,
  site TEXT NOT NULL,          -- the repo, like chelseatroy/algorithms-in-motion
  page TEXT NOT NULL,          -- the page within the site, like /algorithms-in-motion/#heaps
  url TEXT NOT NULL,
  page_title TEXT,
  section TEXT,                -- the nearest heading above the spot
  anchor TEXT NOT NULL,        -- JSON: how to find the spot again (a text quote or a block)
  block_key TEXT NOT NULL,     -- the paragraph or figure the spot is in, for grouping
  label TEXT,                  -- a short description of the spot, for lists
  kudos TEXT NOT NULL,         -- JSON array of kudos preset ids
  feedback TEXT NOT NULL,      -- JSON array of feedback preset ids
  note TEXT,
  issue_repo TEXT,
  issue_number INTEGER,
  issue_state TEXT             -- 'open', 'fixed' or 'closed' (closed without a fix)
);
CREATE INDEX comments_page ON comments (site, page);
CREATE INDEX comments_login ON comments (login);
CREATE INDEX comments_issue ON comments (issue_repo, issue_number);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES ('share', '1');
