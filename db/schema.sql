-- Game Scheduler (club session organiser) schema
-- Enums are modeled as TEXT + CHECK constraints (sql.js is plain SQLite, no native enum type).

CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    dob TEXT,
    skill_level TEXT NOT NULL CHECK (skill_level IN ('A','B','C','D','E')),
    gender TEXT,
    membership_status TEXT NOT NULL CHECK (membership_status IN ('active','lapsed','guest')) DEFAULT 'active',
    membership_number TEXT,
    emergency_contact_name TEXT,
    emergency_contact_phone TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    notes TEXT
);

CREATE TABLE IF NOT EXISTS courts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    court_number INTEGER NOT NULL UNIQUE CHECK (court_number BETWEEN 1 AND 32),
    label TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

-- Editable list of payment tiers (Member, Non-Member, Concession, etc.) -
-- what TYPE of player someone is, which is what pricing actually follows.
-- Prices are NOT stored here - they're set per session_template (and copied
-- into a session when started), since different session types charge
-- different prices, not one club-wide amount. is_system rows (the fixed
-- Cash/Card/Voucher set briefly used as ad-hoc-session categories) are kept
-- for historical payment records but hidden from the club's own Settings
-- list and never offered as a new category - "how someone paid" moved to
-- attendance.payment_method instead, a fixed field that follows whichever
-- real category (player type) was picked, not a category itself.
CREATE TABLE IF NOT EXISTS payment_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1))
);

CREATE TABLE IF NOT EXISTS session_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    day_of_week TEXT NOT NULL CHECK (day_of_week IN ('Mon','Tue','Wed','Thu','Fri','Sat','Sun')),
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    default_mode TEXT NOT NULL CHECK (default_mode IN ('auto','manual','social')),
    -- doubles (4 a court), singles (2 a court) or threes (3 on a court with
    -- no sides - e.g. squash, three in the box taking turns)
    default_format TEXT NOT NULL DEFAULT 'doubles' CHECK (default_format IN ('doubles','singles','threes')),
    -- How the sport scores (public/scoring.js presets): names the score
    -- rows (game / set) and the score a game is played to.
    default_scoring TEXT NOT NULL DEFAULT 'club', -- a scoring preset key, or 'club' to follow the club's sport
    default_max_capacity INTEGER,
    -- Null falls back to club_settings.default_game_minutes/default_break_minutes.
    default_game_minutes INTEGER,
    default_break_minutes INTEGER,
    -- Auto-generate's memory, in rounds (0 = that rule is off): how many
    -- rounds before two people can be partnered again, and how many before
    -- they can be put on the same court again (with or against each other).
    -- Copied to the session when a night is started from this template.
    default_recent_partner_rounds INTEGER NOT NULL DEFAULT 4,
    default_recent_player_rounds INTEGER NOT NULL DEFAULT 4
);

CREATE TABLE IF NOT EXISTS session_template_courts (
    session_template_id INTEGER NOT NULL REFERENCES session_templates(id),
    court_id INTEGER NOT NULL REFERENCES courts(id),
    PRIMARY KEY (session_template_id, court_id)
);

-- Per-template payment prices (cents), e.g. a Friday social template prices
-- differently to a Monday competitive template. Copied into
-- session_payment_rates when a session is started from this template.
CREATE TABLE IF NOT EXISTS session_template_payment_rates (
    session_template_id INTEGER NOT NULL REFERENCES session_templates(id),
    payment_category_id INTEGER NOT NULL REFERENCES payment_categories(id),
    amount_cents INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_template_id, payment_category_id)
);

CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id INTEGER REFERENCES session_templates(id),
    date TEXT NOT NULL,
    label TEXT,
    scheduled_start_time TEXT,
    scheduled_end_time TEXT,
    location TEXT,
    status TEXT NOT NULL CHECK (status IN ('open','closed')) DEFAULT 'open',
    mode TEXT NOT NULL CHECK (mode IN ('auto','manual','social')),
    format TEXT NOT NULL DEFAULT 'doubles' CHECK (format IN ('doubles','singles','threes')),
    scoring TEXT NOT NULL DEFAULT 'badminton',
    game_minutes INTEGER,
    break_minutes INTEGER,
    max_capacity INTEGER,
    current_phase TEXT NOT NULL CHECK (current_phase IN ('idle','game','break','awaiting_lineup','paused')) DEFAULT 'idle',
    phase_started_at TEXT,
    phase_ends_at TEXT,
    notes TEXT,
    -- 1 = results (who won) are being recorded tonight - see game_results.
    record_results INTEGER NOT NULL DEFAULT 0 CHECK (record_results IN (0,1)),
    paused_remaining_ms INTEGER,
    phase_paused_at TEXT,
    paused_from_phase TEXT CHECK (paused_from_phase IN ('game','break')),
    -- Auto-generate's memory for this night (see session_templates).
    recent_partner_rounds INTEGER NOT NULL DEFAULT 4,
    recent_player_rounds INTEGER NOT NULL DEFAULT 4
);

CREATE TABLE IF NOT EXISTS session_courts (
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    court_id INTEGER NOT NULL REFERENCES courts(id),
    in_use INTEGER NOT NULL DEFAULT 1 CHECK (in_use IN (0,1)),
    PRIMARY KEY (session_id, court_id)
);

-- Actual prices for this specific session (cents), copied from the template
-- at start time and editable for that night only (mirrors session_courts).
CREATE TABLE IF NOT EXISTS session_payment_rates (
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    payment_category_id INTEGER NOT NULL REFERENCES payment_categories(id),
    amount_cents INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, payment_category_id)
);

CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    player_id INTEGER NOT NULL REFERENCES players(id),
    checked_in_at TEXT NOT NULL DEFAULT (datetime('now')),
    state TEXT NOT NULL CHECK (state IN ('checked_in','here_today','playing','booked','left')) DEFAULT 'checked_in',
    left_reason TEXT CHECK (left_reason IN ('no-show','departed','injured','session_ended','removed')),
    payment_category_id INTEGER REFERENCES payment_categories(id),
    payment_amount_cents INTEGER,
    payment_method TEXT CHECK (payment_method IN ('Cash','Card','Voucher')),
    payment_note TEXT,
    first_time INTEGER NOT NULL DEFAULT 0 CHECK (first_time IN (0,1)),
    new_member INTEGER NOT NULL DEFAULT 0 CHECK (new_member IN (0,1)),
    -- 1 if this entry began as a booking ("coming, not here yet"). Kept when
    -- the player is later marked arrived, so reports can tell pre-booked
    -- arrivals from people who simply turned up.
    was_booked INTEGER NOT NULL DEFAULT 0 CHECK (was_booked IN (0,1)),
    -- Free text recorded when a player leaves - in practice the injury note
    -- ("rolled ankle on court 3, ice applied, went home"). Shown in the
    -- tally reports and History's injury log.
    leave_note TEXT,
    -- "I'm off after the next round": the last round this player is staying
    -- for. They can't be put on a court in a later round, and are marked as
    -- having left early when that round ends. NULL = staying.
    leave_after_round INTEGER,
    -- Whether the player was a member, a guest or lapsed on that night, for
    -- "members v visitors" in the club reports. NULL = not frozen yet: read
    -- the player's current status. It is written for every finished session
    -- just before anything changes a player's membership (db/index.js
    -- freezeClosedMemberships), so putting everyone back to Guest for a new
    -- year never rewrites who was a member last year.
    membership_at_time TEXT,
    -- "Break for 1 game": the one round this player sits out. They can't be
    -- put on a court for it; cleared when that round ends. NULL = playing.
    rest_round INTEGER,
    -- "Plays every 2nd game": sits out the round after each one played
    -- (older players pacing themselves). Remembered night to night the way
    -- the payment category is: check-in starts from the player's last row.
    -- When a round they are in goes on court, rest_round is set to the next.
    alternate_rounds INTEGER NOT NULL DEFAULT 0 CHECK (alternate_rounds IN (0,1))
);

CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    court_id INTEGER NOT NULL REFERENCES courts(id),
    round_number INTEGER NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('singles','doubles','threes')),
    mode TEXT NOT NULL CHECK (mode IN ('auto','manual')),
    status TEXT NOT NULL CHECK (status IN ('staged','active','completed')) DEFAULT 'staged',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    started_at TEXT
);

CREATE TABLE IF NOT EXISTS game_players (
    game_id INTEGER NOT NULL REFERENCES games(id),
    player_id INTEGER NOT NULL REFERENCES players(id),
    side INTEGER NOT NULL CHECK (side IN (1,2)),
    skill_level_at_time TEXT NOT NULL CHECK (skill_level_at_time IN ('A','B','C','D','E')),
    PRIMARY KEY (game_id, player_id)
);

-- A place on a not-yet-played court that emptied because its player left
-- (or said they are leaving before that round). Only there so the Rounds
-- page can show whose spot needs filling; cleared once the court is full
-- again, unstaged, or goes on court.
CREATE TABLE IF NOT EXISTS game_vacancies (
    game_id INTEGER NOT NULL REFERENCES games(id),
    player_id INTEGER NOT NULL REFERENCES players(id),
    side INTEGER NOT NULL CHECK (side IN (1,2)),
    PRIMARY KEY (game_id, player_id)
);

-- Who won a game (lib/results.js). One row per game at most; scores are
-- optional. Nothing reads this for grouping - it is grading evidence.
CREATE TABLE IF NOT EXISTS game_results (
    game_id INTEGER PRIMARY KEY REFERENCES games(id),
    winner_side INTEGER CHECK (winner_side IN (1,2)),  -- doubles / singles
    winner_player_id INTEGER REFERENCES players(id),    -- threes: who won the box
    side1_score INTEGER, -- no longer written: scores live in game_scores
    side2_score INTEGER,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The games inside a court's timed match, each with its score ("21-18,
-- 19-21, 21-15"). Any number per match; the winner follows from them.
CREATE TABLE IF NOT EXISTS game_scores (
    game_id INTEGER NOT NULL REFERENCES games(id),
    game_no INTEGER NOT NULL CHECK (game_no BETWEEN 1 AND 20),
    -- threes only: the two players this game was between (side1_score is
    -- player1's). NULL for doubles / singles, where the sides are the score.
    player1_id INTEGER REFERENCES players(id),
    player2_id INTEGER REFERENCES players(id),
    side1_score INTEGER NOT NULL CHECK (side1_score >= 0),
    side2_score INTEGER NOT NULL CHECK (side2_score >= 0),
    PRIMARY KEY (game_id, game_no)
);

CREATE TABLE IF NOT EXISTS pairing_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_a_id INTEGER NOT NULL REFERENCES players(id),
    player_b_id INTEGER NOT NULL REFERENCES players(id),
    rule_type TEXT NOT NULL CHECK (rule_type IN ('prefer','avoid')),
    scope TEXT NOT NULL CHECK (scope IN ('permanent','session_only')) DEFAULT 'permanent'
);

CREATE TABLE IF NOT EXISTS club_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    club_name TEXT NOT NULL DEFAULT 'My Club',
    default_game_minutes INTEGER NOT NULL DEFAULT 15,
    default_break_minutes INTEGER NOT NULL DEFAULT 3,
    max_capacity INTEGER,
    square_enabled INTEGER NOT NULL DEFAULT 0 CHECK (square_enabled IN (0,1)),
    -- Which provider's credentials below are actually used to send the
    -- manual end-of-night summary email (see lib/sendEmail.js). Only one
    -- provider is active at a time - a club picks whichever they already
    -- have an account with.
    email_provider TEXT NOT NULL DEFAULT 'smtp2go' CHECK (email_provider IN ('smtp2go','mailgun','gmail')),
    smtp2go_api_key TEXT,
    smtp2go_sender_email TEXT,
    smtp2go_sender_name TEXT,
    mailgun_api_key TEXT,
    mailgun_domain TEXT,
    mailgun_sender_email TEXT,
    mailgun_sender_name TEXT,
    -- Gmail sends via SMTP with a Google "App Password" (not the account's
    -- real login password) - the account itself IS the sender, Gmail
    -- doesn't let you send as an arbitrary "from" address.
    gmail_user TEXT,
    gmail_app_password TEXT,
    -- Comma/newline-separated list - one club-wide list reused every
    -- session and by every provider, not per-session/per-provider config.
    summary_recipient_emails TEXT,
    -- Who the "Email to treasurer" button on a report sends to (one address
    -- or several, comma or newline separated).
    treasurer_emails TEXT,
    square_access_token TEXT,
    square_location_id TEXT,
    -- Auto-generate prefers mixed pairs / same-gender courts over 3-1 or
    -- segregated-sides splits when on (see lib/autoGenerate.js).
    gender_aware_pairing INTEGER NOT NULL DEFAULT 1 CHECK (gender_aware_pairing IN (0,1)),
    -- Bumped on every custom icon upload (routes/branding.js), for
    -- cache-busting the favicon/header logo without a live push.
    club_icon_ver INTEGER NOT NULL DEFAULT 0,
    -- The club's own round-end sound (a .wav uploaded in Settings - see
    -- routes/branding.js). Positive = a custom sound is in use, and the
    -- number is its cache-busting version; 0 or negative = the built-in
    -- horn (negative keeps the counter, so a later upload never reuses a
    -- version a browser may still have cached).
    club_horn_ver INTEGER NOT NULL DEFAULT 0,
    -- How dates are DISPLAYED throughout the app (DMY=DD/MM/YYYY,
    -- MDY=MM/DD/YYYY, YMD=YYYY-MM-DD) - purely cosmetic, every date is
    -- still stored/sent over the API as plain YYYY-MM-DD regardless. Native
    -- <input type="date"> pickers are a browser/OS thing this can't touch.
    date_format TEXT NOT NULL DEFAULT 'YMD' CHECK (date_format IN ('DMY','MDY','YMD')),
    -- Off: the server listens on this computer only (127.0.0.1), so Windows
    -- never asks to let Node.js through the firewall. On: it listens on the
    -- club's network too, so the External Display can be opened on another
    -- device (a TV on the wifi). Read once, at server start - see server.js.
    allow_network_access INTEGER NOT NULL DEFAULT 0 CHECK (allow_network_access IN (0,1)),
    -- Record who won each game and the scores: the switch for the whole
    -- results feature (off hides it everywhere; on, the start panel can
    -- still skip it for a night).
    record_results INTEGER NOT NULL DEFAULT 0 CHECK (record_results IN (0,1)),
    -- The club's sport: the scoring preset (public/scoring.js) templates
    -- follow unless one says otherwise.
    default_scoring TEXT NOT NULL DEFAULT 'badminton',
    -- Access PIN other devices must enter (lib/access.js): a salted scrypt
    -- hash of the PIN, and a random per-install secret the devices' sign-in
    -- cookies are derived from. Never returned by the API.
    access_pin_hash TEXT,
    access_secret TEXT,
    -- A second, optional PIN for the check-in desk only (start the session,
    -- check in, payments, the display - no Settings/history/players).
    desk_pin_hash TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS skill_compatibility (
    skill_a TEXT NOT NULL CHECK (skill_a IN ('A','B','C','D','E')),
    skill_b TEXT NOT NULL CHECK (skill_b IN ('A','B','C','D','E')),
    allowed INTEGER NOT NULL DEFAULT 1 CHECK (allowed IN (0,1)),
    PRIMARY KEY (skill_a, skill_b)
);

CREATE INDEX IF NOT EXISTS idx_attendance_session ON attendance(session_id);
CREATE INDEX IF NOT EXISTS idx_attendance_player ON attendance(player_id);
CREATE INDEX IF NOT EXISTS idx_games_session_round ON games(session_id, round_number);
CREATE INDEX IF NOT EXISTS idx_game_players_player ON game_players(player_id);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date);
