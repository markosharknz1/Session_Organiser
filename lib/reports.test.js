// The night report and the period report (lib/reports.js) and their PDFs
// (lib/reportPdf.js), against a throwaway in-memory database.
// Run: node lib/reports.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const initSqlJs = require('sql.js');
const { dayReport, periodReport, periodCsv } = require('./reports');
const { dayReportPdf, periodReportPdf } = require('./reportPdf');
const { freezeClosedMemberships } = require('../db/index');

let SQL;
let passed = 0;
let failed = 0;

async function freshDb() {
    if (!SQL) SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    db.run(`INSERT INTO club_settings (id, club_name, square_enabled, date_format) VALUES (1, 'Riverside Badminton', 1, 'DMY')`);
    db.run(`INSERT INTO payment_categories (id, name) VALUES (1, 'Member'), (2, 'Non-Member')`);
    db.run(`INSERT INTO session_templates (id, label, day_of_week, start_time, end_time, default_mode) VALUES
        (1, 'Tuesday night', 'Tue', '19:30', '21:30', 'manual'), (2, 'Saturday morning', 'Sat', '09:00', '11:00', 'manual')`);
    for (let c = 1; c <= 3; c++) db.run('INSERT INTO courts (id, court_number, is_active) VALUES (?, ?, 1)', [c, c]);
    return db;
}

async function test(name, fn) {
    try {
        const db = await freshDb();
        await fn(db);
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}`);
        console.log(`        ${err.stack || err.message}`);
    }
}

function session(db, id, date, extra = {}) {
    const s = { template_id: 1, label: 'Tuesday night', status: 'closed', ...extra };
    db.run(`INSERT INTO sessions (id, template_id, date, label, status, mode, current_phase) VALUES (?, ?, ?, ?, ?, 'manual', 'idle')`,
        [id, s.template_id, date, s.label, s.status]);
}
function player(db, id, first, last, status = 'active') {
    db.run(`INSERT INTO players (id, first_name, last_name, skill_level, gender, membership_status) VALUES (?, ?, ?, 'C', 'M', ?)`, [id, first, last, status]);
}
function attend(db, sessionId, playerId, extra = {}) {
    const a = { state: 'here_today', left_reason: null, leave_note: null, was_booked: 0, ticked: 0, category: null, cents: null, method: null, ...extra };
    db.run(
        `INSERT INTO attendance (session_id, player_id, state, left_reason, leave_note, was_booked, first_time, new_member, payment_category_id, payment_amount_cents, payment_method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sessionId, playerId, a.state, a.left_reason, a.leave_note, a.was_booked, a.ticked, a.ticked, a.category, a.cents, a.method]
    );
}
let gameId = 0;
function game(db, sessionId, round, court, players, status = 'completed') {
    gameId++;
    db.run(`INSERT INTO games (id, session_id, court_id, round_number, format, mode, status) VALUES (?, ?, ?, ?, 'doubles', 'manual', ?)`, [gameId, sessionId, court, round, status]);
    players.forEach((p, i) => db.run(`INSERT INTO game_players (game_id, player_id, side, skill_level_at_time) VALUES (?, ?, ?, 'C')`, [gameId, p, i < 2 ? 1 : 2]));
}

const CASH = { category: 1, cents: 800, method: 'Cash' };
const CARD = { category: 1, cents: 800, method: 'Card' };
const VISITOR_CASH = { category: 2, cents: 1200, method: 'Cash' };
const VOUCHER = { category: 2, cents: 0, method: 'Voucher' };

// Ann, Bob and Cy are members. Dee and Eve are guests. Fay is lapsed.
function people(db) {
    player(db, 1, 'Ann', 'Ash'); player(db, 2, 'Bob', 'Birch'); player(db, 3, 'Cy', 'Cedar');
    player(db, 4, 'Dee', 'Dogwood', 'guest'); player(db, 5, 'Eve', 'Elm', 'guest'); player(db, 6, 'Fay', 'Fir', 'lapsed');
    player(db, 7, 'Gus', 'Gum'); player(db, 8, 'Hal', 'Hazel', 'guest');
}

// Tuesday 2 June: Ann, Bob, Cy, Dee (ticked new), Fay. Gus booked and never
// came; Hal was checked in by mistake and taken off again.
function tuesday(db, id = 10, date = '2026-06-02') {
    session(db, id, date);
    attend(db, id, 1, CASH);
    attend(db, id, 2, CARD);
    attend(db, id, 3, { ...CASH, state: 'left', left_reason: 'departed' });
    attend(db, id, 4, { ...VISITOR_CASH, ticked: 1 });
    attend(db, id, 6, VOUCHER);
    attend(db, id, 7, { state: 'booked', was_booked: 1 });
    attend(db, id, 8, { state: 'left', left_reason: 'no-show', ticked: 1, ...VISITOR_CASH });
    game(db, id, 1, 1, [1, 2, 3, 4]);
    game(db, id, 2, 1, [1, 2, 4, 6]);
    game(db, id, 3, 1, [1, 4, 2, 6], 'staged');
}

async function main() {
    console.log('\n=== night report ===');

    await test('the headline, the player list and the takings all describe the same players', async (db) => {
        people(db); tuesday(db);
        const r = dayReport(db, 10);
        assert.deepStrictEqual(r.totals, { players: 5, members: 3, visitors: 2, new_players: 1, rounds: 2, games: 2 });
        assert.deepStrictEqual(r.players.map((p) => p.name), ['Ann Ash', 'Bob Birch', 'Cy Cedar', 'Dee Dogwood', 'Fay Fir'], 'first-name order; no booking, no mistake');
        assert.strictEqual(r.players.reduce((n, p) => n + p.amount_cents, 0), r.takings.total_cents);
        assert.strictEqual(r.takings.total_cents, 800 + 800 + 800 + 1200);
        assert.deepStrictEqual(r.booked_did_not_come, ['Gus Gum']);
        assert.strictEqual(r.club.name, 'Riverside Badminton');
    });

    await test('cash, card and voucher are always all three rows, with how many paid each way', async (db) => {
        people(db); tuesday(db);
        const { takings } = dayReport(db, 10);
        assert.deepStrictEqual(takings.methods, [
            { method: 'Cash', players: 3, amount_cents: 2800 },
            { method: 'Card', players: 1, amount_cents: 800 },
            { method: 'Voucher', players: 1, amount_cents: 0 },
        ]);
        assert.deepStrictEqual(takings.categories.map((c) => [c.category, c.players, c.amount_cents]), [['Member', 3, 2400], ['Non-Member', 2, 1200]]);
        assert.deepStrictEqual(takings.categories[1].by_method, { Cash: { players: 1, amount_cents: 1200 }, Voucher: { players: 1, amount_cents: 0 } });

        // a night with no card payments still shows Card, at nothing
        session(db, 11, '2026-06-09'); attend(db, 11, 1, CASH);
        assert.deepStrictEqual(dayReport(db, 11).takings.methods.map((m) => [m.method, m.players]), [['Cash', 1], ['Card', 0], ['Voucher', 0]]);
    });

    await test('each player: games played, member type, new only if ticked, how they left', async (db) => {
        people(db); tuesday(db);
        const by = Object.fromEntries(dayReport(db, 10).players.map((p) => [p.first_name, p]));
        assert.deepStrictEqual([by.Ann.games, by.Bob.games, by.Cy.games, by.Dee.games, by.Fay.games], [2, 2, 1, 2, 1], 'a game set up but never started is not a game');
        assert.deepStrictEqual([by.Ann.member_type, by.Dee.member_type, by.Fay.member_type], ['Member', 'Guest', 'Lapsed']);
        assert.deepStrictEqual([by.Ann.is_new, by.Dee.is_new, by.Fay.is_new], [false, true, false], 'Fay has never been before but nobody ticked the box');
        assert.strictEqual(by.Cy.status, 'Left early');
        assert.deepStrictEqual([by.Fay.method, by.Fay.amount_cents, by.Fay.category], ['Voucher', 0, 'Non-Member']);
    });

    await test('a player taken off and checked in again is one player, paid once', async (db) => {
        people(db);
        session(db, 10, '2026-06-02');
        attend(db, 10, 1, { ...CASH, state: 'left', left_reason: 'removed', ticked: 1 });
        attend(db, 10, 1, CARD);
        const r = dayReport(db, 10);
        assert.strictEqual(r.totals.players, 1);
        assert.strictEqual(r.takings.total_cents, 800);
        assert.deepStrictEqual([r.players[0].method, r.players[0].is_new], ['Card', true], 'the latest row counts; the tick is kept');
    });

    await test('with payments switched off there is no takings section', async (db) => {
        people(db); tuesday(db);
        db.run('UPDATE club_settings SET square_enabled = 0');
        const r = dayReport(db, 10);
        assert.strictEqual(r.takings, null);
        assert.strictEqual(r.totals.players, 5);
        assert.strictEqual(dayReport(db, 999), null, 'no such session');
    });

    console.log('\n=== members v visitors survives a membership reset ===');

    await test('a finished night keeps the membership it was played under', async (db) => {
        people(db); tuesday(db);
        // the yearly reset: freeze first (routes/players.js does this), then everyone to Guest
        freezeClosedMemberships(db);
        db.run(`UPDATE players SET membership_status = 'guest'`);
        assert.deepStrictEqual([dayReport(db, 10).totals.members, dayReport(db, 10).totals.visitors], [3, 2]);
        // a night after the reset sees the new status
        session(db, 11, '2026-06-09'); attend(db, 11, 1, CASH);
        assert.strictEqual(dayReport(db, 11).totals.members, 0);
        // freezing again never rewrites a night already frozen
        db.run(`UPDATE players SET membership_status = 'active' WHERE id = 1`);
        freezeClosedMemberships(db);
        assert.strictEqual(dayReport(db, 10).totals.members, 3);
        assert.strictEqual(dayReport(db, 11).totals.members, 1, 'night 11 was frozen at this second call, as Ann is now');
    });

    await test('a night still open follows the live membership', async (db) => {
        people(db);
        session(db, 10, '2026-06-02', { status: 'open' }); attend(db, 10, 4, VISITOR_CASH);
        freezeClosedMemberships(db);
        db.run(`UPDATE players SET membership_status = 'active' WHERE id = 4`); // Dee joins on the night
        assert.strictEqual(dayReport(db, 10).totals.members, 1);
    });

    console.log('\n=== period report ===');

    // June and July: four Tuesdays and a Saturday.
    function season(db) {
        people(db);
        tuesday(db, 10, '2026-06-02');
        session(db, 11, '2026-06-09'); for (const p of [1, 2]) attend(db, 11, p, CASH); attend(db, 11, 4, VISITOR_CASH);
        session(db, 12, '2026-06-16'); for (const p of [1, 2, 3]) attend(db, 12, p, CARD); attend(db, 12, 5, { ...VISITOR_CASH, ticked: 1 });
        session(db, 13, '2026-07-07'); for (const p of [1, 3]) attend(db, 13, p, CASH); attend(db, 13, 4, VISITOR_CASH);
        session(db, 14, '2026-07-11', { template_id: 2, label: 'Saturday morning' }); attend(db, 14, 1, CASH); attend(db, 14, 6, VOUCHER);
        session(db, 15, '2026-07-14'); // started by mistake: nobody came
        game(db, 11, 1, 1, [1, 2, 4, 3]);
    }

    await test('headline figures for the period', async (db) => {
        season(db);
        const r = periodReport(db, { from: '2026-06-01', to: '2026-07-31' });
        const t = r.totals;
        assert.strictEqual(t.nights, 5, 'the night nobody came to is not a night');
        assert.strictEqual(t.attendances, 5 + 3 + 4 + 3 + 2);
        assert.strictEqual(t.different_players, 6);
        assert.strictEqual(t.average, 3.4);
        assert.deepStrictEqual([t.most, t.fewest], [5, 2]);
        assert.deepStrictEqual([t.members, t.visitors], [11, 6]);
        assert.strictEqual(t.member_share, 65);
        assert.deepStrictEqual([t.member_players, t.visitor_players], [3, 3]);
        assert.strictEqual(t.takings_cents, 3600 + 2800 + 3600 + 2800 + 800);
        assert.deepStrictEqual(r.nights.map((n) => [n.date, n.players, n.members, n.visitors, n.new_players]), [
            ['2026-06-02', 5, 3, 2, 1], ['2026-06-09', 3, 2, 1, 0], ['2026-06-16', 4, 3, 1, 1], ['2026-07-07', 3, 2, 1, 0], ['2026-07-11', 2, 1, 1, 0],
        ]);
        assert.ok(!('entries' in r.nights[0]), 'the nights carry figures, not every player again');
    });

    await test('new players are the ticked ones, and retention counts from the night they were ticked', async (db) => {
        season(db);
        const r = periodReport(db, { from: '2026-06-01', to: '2026-07-31' });
        assert.strictEqual(r.totals.new_players, 2, 'Dee and Eve - not Fay, who was never ticked');
        assert.strictEqual(r.totals.returned_after_first, 1, 'Dee came back twice; Eve has not been back');
        assert.strictEqual(r.totals.retention_rate, 50);
        assert.deepStrictEqual(r.retention.map((b) => [b.key, b.players]), [['once', 1], ['two_three', 1], ['four_five', 0], ['six_plus', 0]]);
        const dee = r.players.find((p) => p.first_name === 'Dee');
        assert.deepStrictEqual([dee.is_new, dee.new_since, dee.sessions, dee.sessions_since_new], [true, '2026-06-02', 3, 3]);
        // a period that starts after the tick: Dee is not new in it
        const july = periodReport(db, { from: '2026-07-01', to: '2026-07-31' });
        assert.deepStrictEqual([july.totals.new_players, july.totals.retention_rate], [0, null]);
    });

    await test('how many times each player came, most often first', async (db) => {
        season(db);
        const r = periodReport(db, { from: '2026-06-01', to: '2026-07-31' });
        assert.deepStrictEqual(r.players.map((p) => [p.first_name, p.sessions]), [['Ann', 5], ['Bob', 3], ['Dee', 3], ['Cy', 3], ['Fay', 2], ['Eve', 1]],
            'equal on nights: more games first, then by name');
        const ann = r.players[0];
        assert.deepStrictEqual([ann.games, ann.first_came, ann.last_came, ann.paid_cents, ann.member_type], [3, '2026-06-02', '2026-07-11', 4000, 'Member']);
    });

    await test('by month, by year and by kind of session', async (db) => {
        season(db);
        const r = periodReport(db, {});
        assert.deepStrictEqual(r.by_month.map((m) => [m.label, m.nights, m.attendances, m.average, m.different_players, m.new_players]),
            [['June 2026', 3, 12, 4, 6, 2], ['July 2026', 2, 5, 2.5, 4, 0]]);
        assert.deepStrictEqual(r.by_year.map((y) => [y.label, y.nights]), [['2026', 5]]);
        assert.deepStrictEqual(r.by_kind.map((k) => [k.label, k.nights, k.average, k.most, k.fewest]), [['Tuesday night', 4, 3.8, 5, 3], ['Saturday morning', 1, 2, 2, 2]]);
        assert.deepStrictEqual([r.from, r.to, r.open_start], ['2026-06-02', '2026-07-11', true], 'an open range reports the nights it found');
    });

    await test('which days of the week the club ran on, Monday first', async (db) => {
        season(db);
        session(db, 17, '2026-06-07'); attend(db, 17, 1, CASH); // a Sunday
        const r = periodReport(db, {});
        assert.deepStrictEqual(r.by_weekday.map((d) => [d.label, d.nights, d.attendances, d.new_players]),
            [['Tuesday', 4, 15, 2], ['Saturday', 1, 2, 0], ['Sunday', 1, 1, 0]]);
        assert.strictEqual(r.by_weekday.reduce((n, d) => n + d.nights, 0), r.totals.nights, 'every night is on exactly one day');
        assert.deepStrictEqual(r.nights.slice(0, 2).map((n) => [n.date, n.day]), [['2026-06-02', 'Tuesday'], ['2026-06-07', 'Sunday']]);
    });

    await test('injuries: how many, on which nights, and what was noted', async (db) => {
        season(db);
        // Bob rolls an ankle on the 9th; Cy is hurt on the 16th with nothing noted. Leaving early is not an injury.
        db.run(`UPDATE attendance SET state = 'left', left_reason = 'injured', leave_note = 'rolled ankle' WHERE session_id = 11 AND player_id = 2`);
        db.run(`UPDATE attendance SET state = 'left', left_reason = 'injured' WHERE session_id = 12 AND player_id = 3`);
        const r = periodReport(db, { from: '2026-06-01', to: '2026-07-31' });
        assert.strictEqual(r.totals.injuries, 2);
        assert.deepStrictEqual(r.injuries.map((i) => [i.date, i.day, i.label, i.name, i.note]),
            [['2026-06-09', 'Tuesday', 'Tuesday night', 'Bob Birch', 'rolled ankle'], ['2026-06-16', 'Tuesday', 'Tuesday night', 'Cy Cedar', null]]);
        assert.deepStrictEqual(r.nights.map((n) => n.injuries), [0, 1, 1, 0, 0]);
        assert.deepStrictEqual(r.by_month.map((m) => [m.label, m.injuries]), [['June 2026', 2], ['July 2026', 0]]);
        assert.deepStrictEqual(r.by_weekday.map((d) => [d.label, d.injuries]), [['Tuesday', 2], ['Saturday', 0]]);
        const words = pagesOf(periodReportPdf(r)).flat();
        for (const expected of ['Injuries', 'By day of the week', 'Bob Birch', 'rolled ankle', 'Tuesday', 'Saturday']) assert.ok(words.includes(expected), `"${expected}": ${words.join(' | ')}`);
        assert.deepStrictEqual(words.filter((w) => w.endsWith('...')), [], 'nothing is cut short');
        // none at all says so rather than leaving a gap
        db.run(`UPDATE attendance SET state = 'here_today', left_reason = NULL`);
        const quiet = periodReport(db, { from: '2026-06-01', to: '2026-07-31' });
        assert.deepStrictEqual([quiet.totals.injuries, quiet.injuries.length], [0, 0]);
        assert.ok(pagesOf(periodReportPdf(quiet)).flat().includes('No injuries were recorded in this period.'));
    });

    await test('one kind of session only, or one-off sessions only', async (db) => {
        season(db);
        session(db, 16, '2026-07-20', { template_id: null, label: 'Club champs' }); attend(db, 16, 2, CASH);
        const sat = periodReport(db, { templateId: 2 });
        assert.deepStrictEqual([sat.filter_label, sat.totals.nights, sat.totals.attendances], ['Saturday morning', 1, 2]);
        const oneOff = periodReport(db, { adhoc: true });
        assert.deepStrictEqual([oneOff.filter_label, oneOff.totals.nights, oneOff.by_kind[0].label], ['One-off sessions', 1, 'One-off sessions']);
    });

    await test('a period with nothing in it reports zeros rather than failing', async (db) => {
        people(db);
        const r = periodReport(db, { from: '2030-01-01', to: '2030-12-31' });
        assert.deepStrictEqual([r.totals.nights, r.totals.attendances, r.totals.average, r.totals.retention_rate, r.totals.member_share, r.players.length], [0, 0, 0, null, null, 0]);
        assert.ok(periodReportPdf(r).length > 500, 'and still makes a PDF');
    });

    await test('the CSV lists every night, then every player', async (db) => {
        season(db);
        const lines = periodCsv(periodReport(db, { from: '2026-06-01', to: '2026-07-31' })).split('\r\n');
        assert.strictEqual(lines[0], 'Club report,Riverside Badminton');
        assert.ok(lines.includes('Date,Day,Session,Players,Members,Visitors,New players,Injuries,Rounds,Games,Cash,Card,Vouchers used,Takings'));
        assert.ok(lines.includes('2026-06-02,Tuesday,Tuesday night,5,3,2,1,0,2,2,28.00,8.00,1,36.00'), lines.join('\n'));
        assert.ok(lines.includes('Ann,Ash,C,Member,No,5,3,2026-06-02,2026-07-11,40.00'));
        assert.ok(lines.includes('Dee,Dogwood,C,Guest,Yes,3,3,2026-06-02,2026-07-07,36.00'));
    });

    console.log('\n=== the PDFs ===');

    // All the text drawn in a PDF made by lib/pdf.js, page by page.
    function pagesOf(pdf) {
        const text = pdf.toString('latin1');
        const pages = [];
        let at = 0;
        for (;;) {
            const start = text.indexOf('\nstream\n', at);
            if (start < 0) break;
            const end = text.indexOf('\nendstream', start);
            const ops = zlib.inflateSync(pdf.subarray(start + 8, end)).toString('latin1');
            pages.push([...ops.matchAll(/<([0-9A-F]*)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')));
            at = end + 1;
        }
        return pages;
    }

    await test('the night report PDF says what the report says', async (db) => {
        people(db); tuesday(db);
        const pdf = dayReportPdf(dayReport(db, 10));
        assert.strictEqual(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
        const words = pagesOf(pdf).flat();
        for (const expected of ['Riverside Badminton', 'Tuesday night - 02/06/2026', 'Cash', 'Card', 'Voucher', '$36', 'Vouchers used', 'Ann Ash', 'Dee Dogwood', 'Left early', 'Page 1 of 1']) {
            assert.ok(words.includes(expected), `"${expected}" is on the page: ${words.join(' | ')}`);
        }
        // Ann's row: member, not new, paid $8 cash, two games
        const at = words.indexOf('Ann Ash');
        assert.deepStrictEqual(words.slice(at, at + 8), ['Ann Ash', 'C', 'Member', 'Member', 'Cash', '$8', '2', 'Bob Birch']);
        assert.deepStrictEqual(words.filter((w) => w.endsWith('...')), [], 'nothing is cut short');
    });

    await test('a long player list runs onto more pages, each with its header and page number', async (db) => {
        session(db, 10, '2026-06-02');
        for (let i = 1; i <= 120; i++) { player(db, i, `Player${String(i).padStart(3, '0')}`, 'Test'); attend(db, 10, i, CASH); }
        const pages = pagesOf(dayReportPdf(dayReport(db, 10)));
        assert.ok(pages.length >= 3, `${pages.length} pages`);
        pages.forEach((words, i) => {
            assert.ok(words.includes(`Page ${i + 1} of ${pages.length}`), `page ${i + 1} is numbered`);
            if (i > 0) assert.ok(words.includes('Player') && words.includes('Games'), 'the table heading is repeated');
        });
        const names = pages.flat().filter((w) => /^Player\d{3} Test$/.test(w));
        assert.strictEqual(names.length, 120, 'nobody is dropped at a page break');
        assert.strictEqual(new Set(names).size, 120);
    });

    await test('a long note runs onto more lines instead of being cut off', async (db) => {
        people(db);
        session(db, 10, '2026-06-02');
        attend(db, 10, 1, { ...CASH, state: 'left', left_reason: 'injured', leave_note: 'rolled an ankle on court 3 going back for a clear, iced it and went home' });
        const words = pagesOf(dayReportPdf(dayReport(db, 10))).flat();
        const at = words.findIndex((w) => w.startsWith('Left injured:'));
        const note = words.slice(at, at + 4).join(' ');
        assert.ok(note.includes('went home') && !note.includes('...'), note);
        assert.ok(words[at].length < 40, 'it is on more than one line');
    });

    await test('a heading is never left at the foot of a page without its table', async (db) => {
        season(db);
        // enough players that "Every player" starts close to the end of a page whatever the layout
        for (let extra = 0; extra < 40; extra++) {
            player(db, 100 + extra, `Extra${String(extra).padStart(2, '0')}`, 'Player');
            attend(db, 13, 100 + extra, CASH);
            const pages = pagesOf(periodReportPdf(periodReport(db, {})));
            for (const words of pages) {
                const body = words.slice(0, -2); // the last two are the footer
                const last = body[body.length - 1];
                assert.ok(!['Every player', 'Every session', 'By month', 'By kind of session', 'By day of the week', 'Injuries', 'Takings', 'Members and visitors'].includes(last),
                    `with ${extra + 1} extra players a page ends on the heading "${last}"`);
            }
        }
    });

    await test('without payments the night report leaves the money out', async (db) => {
        people(db); tuesday(db);
        db.run('UPDATE club_settings SET square_enabled = 0');
        const words = pagesOf(dayReportPdf(dayReport(db, 10))).flat();
        assert.ok(!words.includes('Takings') && !words.some((w) => w.startsWith('$')), words.join(' | '));
        assert.ok(words.includes('Ann Ash'));
    });

    await test('the period report PDF carries the headline, the chart and every player', async (db) => {
        season(db);
        const report = periodReport(db, { from: '2026-06-01', to: '2026-07-31' });
        const pdf = periodReportPdf(report);
        const words = pagesOf(pdf).flat();
        for (const expected of ['Riverside Badminton', 'Club report', '01/06/2026 to 31/07/2026', 'Players per night', 'Members', 'Visitors', 'June 2026', 'Tuesday night', 'Saturday morning', 'Ann Ash', 'Eve Elm', '50%']) {
            assert.ok(words.includes(expected), `"${expected}" is in the report: ${words.join(' | ')}`);
        }
        assert.deepStrictEqual(words.filter((w) => w.endsWith('...')), [], 'nothing is cut short');
        // five nights: five stacked bars (a member box and a visitor box each)
        const ops = zlib.inflateSync(pdf.subarray(pdf.indexOf('stream\n') + 7, pdf.indexOf('\nendstream'))).toString('latin1');
        const boxes = (colour) => ops.split('\n').filter((l) => l.startsWith(colour) && l.endsWith('re f')).length;
        assert.ok(boxes('0.15 0.39 0.92 rg') >= 5, 'member bars');
        assert.ok(boxes('0.91 0.35 0.05 rg') >= 5, 'visitor bars');
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
}

main();
