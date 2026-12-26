// The figures behind the club's reports: one night (dayReport) and a
// stretch of nights (periodReport). Read-only and pure - a db handle in,
// plain data out - so they are tested against a throwaway database
// (reports.test.js). lib/reportPdf.js lays the same data out as a PDF and
// the Reports page shows it on screen.
//
// One rule runs through both: a night's figures come from one entry per
// player (their latest check-in row that night), and only players who
// actually arrived. So the player list, the takings and the headline count
// always add up to each other.
//
//   came      = arrived at some point (not a booking that never turned up,
//               not a check-in made by mistake and undone)
//   member    = their membership on that night was Member; everyone else
//               (guest or lapsed) is a visitor. Uses the status frozen for
//               the night where there is one (attendance.membership_at_time)
//   new       = "Visitor / New Member" was ticked for them at check-in.
//               Nothing else makes a player new - someone who has played
//               for years but was only just added to the app is not new.
//   takings   = what was recorded against a payment category at check-in
//   injury    = the player was marked "left injured" that night (the same
//               count as the night's tally)
const { all, get } = require('../db/index');
const { nightSummary } = require('./nightSummary');
const { nightSummaryLines } = require('../public/nightSummaryText');

const METHODS = ['Cash', 'Card', 'Voucher'];
const MEMBER_TYPE = { active: 'Member', guest: 'Guest', lapsed: 'Lapsed' };
// Monday first: the order a club's week is talked about in.
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
// 0 (Monday) to 6 (Sunday) for a YYYY-MM-DD date, whatever the computer's time zone.
function weekdayOf(date) {
    const [y, m, d] = String(date).split('-').map(Number);
    return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LEFT_AS = { injured: 'Left injured', departed: 'Left early', removed: 'Removed' };

const arrived = (r) => r.state !== 'booked' && !(r.state === 'left' && r.left_reason === 'no-show');
const byName = (a, b) => a.first_name.localeCompare(b.first_name, undefined, { sensitivity: 'base' })
    || a.last_name.localeCompare(b.last_name, undefined, { sensitivity: 'base' });
const round1 = (n) => Math.round(n * 10) / 10;
const percent = (n, of) => (of ? Math.round((n / of) * 100) : null);

function chunks(list, size = 400) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

// Map of session id -> the players who came that night, one entry each.
function playersBySession(db, sessionIds) {
    const result = new Map(sessionIds.map((id) => [id, []]));
    for (const ids of chunks(sessionIds)) {
        const marks = ids.map(() => '?').join(',');
        const games = new Map();
        for (const g of all(
            db,
            `SELECT g.session_id, gp.player_id, COUNT(*) AS n FROM game_players gp JOIN games g ON g.id = gp.game_id
             WHERE g.session_id IN (${marks}) AND g.status IN ('active','completed') GROUP BY g.session_id, gp.player_id`,
            ids
        )) games.set(`${g.session_id}:${g.player_id}`, g.n);

        const latest = new Map();
        for (const r of all(
            db,
            `SELECT a.id, a.session_id, a.player_id, a.state, a.left_reason, a.leave_note, a.was_booked, a.first_time, a.new_member,
                    a.payment_category_id, a.payment_amount_cents, a.payment_method, a.payment_note,
                    COALESCE(a.membership_at_time, p.membership_status) AS membership,
                    p.first_name, p.last_name, p.skill_level, pc.name AS category
             FROM attendance a
             JOIN players p ON p.id = a.player_id
             LEFT JOIN payment_categories pc ON pc.id = a.payment_category_id
             WHERE a.session_id IN (${marks}) ORDER BY a.id`,
            ids
        )) {
            const key = `${r.session_id}:${r.player_id}`;
            const prev = latest.get(key);
            latest.set(key, {
                ...r,
                was_booked: (prev && prev.was_booked) || r.was_booked ? 1 : 0,
                // the tick counts on whichever of tonight's rows it was made, as long as it was a row that arrived
                ticked: (prev && prev.ticked) || ((r.first_time || r.new_member) && arrived(r)) ? 1 : 0,
            });
        }
        for (const [key, r] of latest) {
            if (!arrived(r)) continue;
            const paid = !!r.payment_category_id;
            result.get(r.session_id).push({
                player_id: r.player_id,
                first_name: r.first_name,
                last_name: r.last_name,
                name: `${r.first_name} ${r.last_name}`,
                skill_level: r.skill_level,
                membership: r.membership,
                member_type: MEMBER_TYPE[r.membership] || r.membership,
                is_member: r.membership === 'active',
                is_new: !!r.ticked,
                prebooked: !!r.was_booked,
                category: paid ? r.category : null,
                amount_cents: paid ? (r.payment_amount_cents || 0) : 0,
                method: paid ? (r.payment_method || null) : null,
                payment_note: r.payment_note || null,
                games: games.get(key) || 0,
                injured: r.state === 'left' && r.left_reason === 'injured',
                injury_note: r.state === 'left' && r.left_reason === 'injured' ? (r.leave_note || null) : null,
                status: r.state === 'left'
                    ? (LEFT_AS[r.left_reason] || 'Left') + (r.left_reason === 'injured' && r.leave_note ? `: ${r.leave_note}` : '')
                    : '',
            });
        }
    }
    for (const list of result.values()) list.sort(byName);
    return result;
}

// Takings laid out two ways from the same entries, so they cannot disagree:
// by how it was paid (Cash / Card / Voucher - always all three, so the
// treasurer sees a zero rather than a gap) and by what the player paid as.
function takingsOf(entries) {
    const methods = new Map(METHODS.map((m) => [m, { method: m, players: 0, amount_cents: 0 }]));
    const categories = new Map();
    let total = 0;
    let unpaid = 0;
    for (const e of entries) {
        if (!e.category) { unpaid += 1; continue; }
        const method = e.method || 'Not stated';
        if (!methods.has(method)) methods.set(method, { method, players: 0, amount_cents: 0 });
        const m = methods.get(method);
        m.players += 1; m.amount_cents += e.amount_cents;
        if (!categories.has(e.category)) categories.set(e.category, { category: e.category, players: 0, amount_cents: 0, by_method: {} });
        const c = categories.get(e.category);
        c.players += 1; c.amount_cents += e.amount_cents;
        c.by_method[method] = c.by_method[method] || { players: 0, amount_cents: 0 };
        c.by_method[method].players += 1; c.by_method[method].amount_cents += e.amount_cents;
        total += e.amount_cents;
    }
    return {
        total_cents: total,
        methods: [...methods.values()],
        categories: [...categories.values()].sort((a, b) => a.category.localeCompare(b.category)),
        no_payment_recorded: unpaid,
    };
}

function clubOf(db) {
    const club = get(db, 'SELECT club_name, date_format, square_enabled FROM club_settings WHERE id = 1') || {};
    return { name: club.club_name || 'Game Scheduler', date_format: club.date_format || 'YMD', payments: !!club.square_enabled };
}

function playTotals(db, sessionIds) {
    const out = new Map();
    for (const ids of chunks(sessionIds)) {
        for (const r of all(
            db,
            `SELECT session_id, COUNT(*) AS games, COUNT(DISTINCT round_number) AS rounds FROM games
             WHERE session_id IN (${ids.map(() => '?').join(',')}) AND status IN ('active','completed') GROUP BY session_id`,
            ids
        )) out.set(r.session_id, { games: r.games, rounds: r.rounds });
    }
    return out;
}

// ------------------------------------------------------------- one night

function dayReport(db, sessionId) {
    const night = nightSummary(db, sessionId);
    if (!night) return null;
    const id = night.session.id;
    const players = playersBySession(db, [id]).get(id);
    const play = playTotals(db, [id]).get(id) || { games: 0, rounds: 0 };
    const club = clubOf(db);
    const lines = nightSummaryLines(night);
    const members = players.filter((p) => p.is_member).length;
    return {
        club,
        session: night.session,
        totals: {
            players: players.length,
            members,
            visitors: players.length - members,
            new_players: players.filter((p) => p.is_new).length,
            rounds: play.rounds,
            games: play.games,
        },
        takings: club.payments ? takingsOf(players) : null,
        // whose vouchers were used: no money in them, but the treasurer claims them back
        vouchers: club.payments ? players.filter((p) => p.method === 'Voucher').map((p) => ({ name: p.name, category: p.category })) : [],
        players,
        // the night in sentences (who left early, injuries, how the games were shared)
        notes: { players: lines.players.slice(1), play: lines.play || [] },
        booked_did_not_come: night.players.booked_did_not_come,
    };
}

// ---------------------------------------------------------- over a period

const RETENTION_BUCKETS = [
    { key: 'once', label: 'Came that once', min: 1, max: 1 },
    { key: 'two_three', label: 'Came 2-3 times', min: 2, max: 3 },
    { key: 'four_five', label: 'Came 4-5 times', min: 4, max: 5 },
    { key: 'six_plus', label: 'Came 6 times or more', min: 6, max: Infinity },
];

// Adds up a list of nights: used for the whole period, each month, each
// year and each kind of session.
function summarise(nights) {
    const everyone = new Map(); // player id -> their latest entry in these nights
    const fresh = new Set();
    let attendances = 0; let members = 0; let visitors = 0; let games = 0; let takings = 0; let injuries = 0;
    for (const n of nights) {
        attendances += n.players; members += n.members; visitors += n.visitors; games += n.games; takings += n.takings_cents; injuries += n.injuries;
        for (const e of n.entries) {
            everyone.set(e.player_id, e);
            if (e.is_new) fresh.add(e.player_id);
        }
    }
    const counts = nights.map((n) => n.players);
    return {
        nights: nights.length,
        attendances,
        different_players: everyone.size,
        average: nights.length ? round1(attendances / nights.length) : 0,
        most: counts.length ? Math.max(...counts) : 0,
        fewest: counts.length ? Math.min(...counts) : 0,
        members,
        visitors,
        member_players: [...everyone.values()].filter((e) => e.is_member).length,
        visitor_players: [...everyone.values()].filter((e) => !e.is_member).length,
        new_players: fresh.size,
        injuries,
        games,
        takings_cents: takings,
    };
}

// options: { from, to } (YYYY-MM-DD, either may be blank), { templateId }
// for one kind of session, { adhoc: true } for one-off sessions only.
function periodReport(db, options = {}) {
    const { from = null, to = null } = options;
    const params = [];
    let where = '';
    if (from) { where += ' AND s.date >= ?'; params.push(from); }
    if (to) { where += ' AND s.date <= ?'; params.push(to); }
    if (options.templateId) { where += ' AND s.template_id = ?'; params.push(options.templateId); }
    else if (options.adhoc) { where += ' AND s.template_id IS NULL'; }
    const sessions = all(
        db,
        `SELECT s.id, s.date, s.label, s.template_id, t.label AS template_label
         FROM sessions s LEFT JOIN session_templates t ON t.id = s.template_id
         WHERE 1=1${where} ORDER BY s.date, s.id`,
        params
    );
    const ids = sessions.map((s) => s.id);
    const entries = playersBySession(db, ids);
    const play = playTotals(db, ids);
    const club = clubOf(db);

    // A session nobody came to (started by mistake and closed again) is not a night.
    const nights = sessions.filter((s) => entries.get(s.id).length).map((s) => {
        const list = entries.get(s.id);
        const takings = takingsOf(list);
        const members = list.filter((e) => e.is_member).length;
        const method = (name) => takings.methods.find((m) => m.method === name) || { players: 0, amount_cents: 0 };
        return {
            session_id: s.id,
            date: s.date,
            label: s.label || 'Session',
            template_id: s.template_id,
            kind: s.template_id ? (s.template_label || s.label || 'Session') : 'One-off sessions',
            players: list.length,
            members,
            visitors: list.length - members,
            new_players: list.filter((e) => e.is_new).length,
            injuries: list.filter((e) => e.injured).length,
            weekday: weekdayOf(s.date),
            day: DAY_NAMES[weekdayOf(s.date)],
            rounds: (play.get(s.id) || {}).rounds || 0,
            games: (play.get(s.id) || {}).games || 0,
            takings_cents: takings.total_cents,
            cash_cents: method('Cash').amount_cents,
            card_cents: method('Card').amount_cents,
            voucher_players: method('Voucher').players,
            entries: list,
        };
    });

    // Each player across the period.
    const players = new Map();
    for (const n of nights) {
        for (const e of n.entries) {
            const p = players.get(e.player_id) || {
                player_id: e.player_id, first_name: e.first_name, last_name: e.last_name, name: e.name,
                sessions: 0, games: 0, paid_cents: 0, is_new: false, new_since: null, sessions_since_new: 0, first_came: n.date,
            };
            p.sessions += 1;
            p.games += e.games;
            p.paid_cents += e.amount_cents;
            p.last_came = n.date;
            // as they were on their most recent night in the period
            p.skill_level = e.skill_level; p.member_type = e.member_type; p.is_member = e.is_member;
            if (e.is_new && !p.is_new) { p.is_new = true; p.new_since = n.date; }
            if (p.is_new) p.sessions_since_new += 1;
            players.set(e.player_id, p);
        }
    }
    const playerList = [...players.values()].sort((a, b) => b.sessions - a.sessions || b.games - a.games || byName(a, b));

    const fresh = playerList.filter((p) => p.is_new);
    const returned = fresh.filter((p) => p.sessions_since_new >= 2).length;

    const group = (keyOf, labelOf) => {
        const groups = new Map();
        for (const n of nights) {
            const key = keyOf(n);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(n);
        }
        return [...groups.entries()].map(([key, list]) => ({ key, label: labelOf(key, list), ...summarise(list) }));
    };
    const byMonth = group((n) => n.date.slice(0, 7), (key) => `${MONTH_NAMES[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`);
    const byYear = group((n) => n.date.slice(0, 4), (key) => key);
    const byKind = group((n) => (n.template_id ? `t${n.template_id}` : 'adhoc'), (key, list) => list[list.length - 1].kind)
        .sort((a, b) => b.nights - a.nights || a.label.localeCompare(b.label));

    // Which days of the week the club ran on, Monday first.
    const byWeekday = group((n) => n.weekday, (key) => DAY_NAMES[key]).sort((a, b) => a.key - b.key);
    // Every injury in the period: who, on which night, and what was noted.
    const injuries = nights.flatMap((n) => n.entries.filter((e) => e.injured)
        .map((e) => ({ date: n.date, day: n.day, label: n.label, session_id: n.session_id, name: e.name, note: e.injury_note })));

    const everyEntry = nights.flatMap((n) => n.entries);
    let filterLabel = null;
    if (options.templateId) {
        const t = get(db, 'SELECT label FROM session_templates WHERE id = ?', [options.templateId]);
        filterLabel = t ? t.label : 'One kind of session';
    } else if (options.adhoc) filterLabel = 'One-off sessions';

    return {
        club,
        from: from || (nights.length ? nights[0].date : null),
        to: to || (nights.length ? nights[nights.length - 1].date : null),
        open_start: !from,
        open_end: !to,
        filter_label: filterLabel,
        totals: {
            ...summarise(nights),
            returned_after_first: returned,
            retention_rate: percent(returned, fresh.length),
            member_share: percent(nights.reduce((n, x) => n + x.members, 0), nights.reduce((n, x) => n + x.players, 0)),
        },
        retention: RETENTION_BUCKETS.map((b) => ({
            key: b.key, label: b.label,
            players: fresh.filter((p) => p.sessions_since_new >= b.min && p.sessions_since_new <= b.max).length,
        })),
        takings: club.payments ? takingsOf(everyEntry) : null,
        injuries,
        by_weekday: byWeekday,
        by_kind: byKind,
        by_month: byMonth,
        by_year: byYear,
        nights: nights.map(({ entries: _entries, ...n }) => n),
        players: playerList,
    };
}

function csvCell(v) {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// The period report's two long lists as one CSV: every night, then every
// player. For a spreadsheet; the PDF is the one to read.
function periodCsv(report) {
    const lines = [];
    const row = (...cells) => lines.push(cells.map(csvCell).join(','));
    const money = (cents) => (cents / 100).toFixed(2);
    row('Club report', report.club.name);
    row('From', report.from || '');
    row('To', report.to || '');
    if (report.filter_label) row('Sessions', report.filter_label);
    row();
    row('Date', 'Day', 'Session', 'Players', 'Members', 'Visitors', 'New players', 'Injuries', 'Rounds', 'Games', 'Cash', 'Card', 'Vouchers used', 'Takings');
    for (const n of report.nights) row(n.date, n.day, n.label, n.players, n.members, n.visitors, n.new_players, n.injuries, n.rounds, n.games, money(n.cash_cents), money(n.card_cents), n.voucher_players, money(n.takings_cents));
    row();
    row('First name', 'Last name', 'Grade', 'Member type', 'New in this period', 'Times came', 'Games played', 'First came', 'Last came', 'Paid');
    for (const p of report.players) row(p.first_name, p.last_name, p.skill_level, p.member_type, p.is_new ? 'Yes' : 'No', p.sessions, p.games, p.first_came, p.last_came, money(p.paid_cents));
    return `${lines.join('\r\n')}\r\n`;
}

module.exports = { dayReport, periodReport, periodCsv, takingsOf, METHODS, MEMBER_TYPE, RETENTION_BUCKETS };
