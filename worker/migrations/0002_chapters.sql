-- For sites that release chapters one at a time, like a book. page is the part after the # in the address.
-- A chapter with no row, or with status 'draft', isn't out for review yet.
CREATE TABLE chapters (
  site TEXT NOT NULL,          -- the repo, like chelseatroy/algorithms-in-motion
  page TEXT NOT NULL,          -- like heaps
  status TEXT NOT NULL,        -- 'draft' or 'review'
  changed INTEGER NOT NULL,
  PRIMARY KEY (site, page)
);

-- One row for each person who says they've finished reviewing a chapter, and what they reviewed it for.
CREATE TABLE reviews (
  site TEXT NOT NULL,
  page TEXT NOT NULL,
  login TEXT NOT NULL,
  accuracy INTEGER NOT NULL,
  pedagogy INTEGER NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (site, page, login)
);

-- What each person last said they review for, so they only have to say it once.
ALTER TABLE users ADD COLUMN accuracy INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN pedagogy INTEGER NOT NULL DEFAULT 0;
