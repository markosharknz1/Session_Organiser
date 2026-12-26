// The /api/reports routes end to end, over real HTTP against a throwaway
// database: the PDF downloads, and an emailed report really carries its PDF
// to the provider. Only the provider's own address is faked (nothing is
// sent anywhere). Run: node routes/reports.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const express = require('express');
const initSqlJs = require('sql.js');
const { all, get } = require('../db/index');

let passed = 0;
let failed = 0;

async function main() {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    db.run(`INSERT INTO club_settings (id, club_name, square_enabled, date_format, email_provider, smtp2go_api_key, smtp2go_sender_email, treasurer_emails, summary_recipient_emails)
            VALUES (1, 'Riverside Badminton', 1, 'DMY', 'smtp2go', 'test-key', 'club@club.example', 'treasurer@club.example', 'a@club.example, b@club.example')`);
    db.run(`INSERT INTO payment_categories (id, name) VALUES (1, 'Member')`);
    db.run(`INSERT INTO session_templates (id, label, day_of_week, start_time, end_time, default_mode) VALUES (1, 'Tuesday night', 'Tue', '19:30', '21:30', 'manual')`);
    db.run(`INSERT INTO sessions (id, template_id, date, label, status, mode, current_phase) VALUES (10, 1, '2026-06-02', 'Tuesday night', 'closed', 'manual', 'idle')`);
    db.run(`INSERT INTO players (id, first_name, last_name, skill_level, gender, membership_status) VALUES (1, 'Ann', 'Ash', 'C', 'F', 'active'), (2, 'Bob', 'Birch', 'C', 'M', 'guest')`);
    db.run(`INSERT INTO attendance (session_id, player_id, state, payment_category_id, payment_amount_cents, payment_method) VALUES (10, 1, 'here_today', 1, 800, 'Cash'), (10, 2, 'here_today', 1, 800, 'Card')`);

    // the routes read the database through db/store - hand them this one
    const storePath = require.resolve('../db/store');
    require.cache[storePath] = {
        id: storePath, filename: storePath, loaded: true,
        exports: { getDb: () => db, queryOne: (sql, params) => get(db, sql, params), query: (sql, params) => all(db, sql, params) },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/reports', require('./reports'));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/reports`;

    // anything addressed to the email provider is caught here; everything else is a real request
    const realFetch = global.fetch;
    let outbox = [];
    global.fetch = async (url, options) => {
        if (!String(url).startsWith('https://api.smtp2go.com/')) return realFetch(url, options);
        const body = JSON.parse(options.body);
        outbox.push(body);
        return { ok: true, status: 200, json: async () => ({ data: { succeeded: body.to.length, failed: 0 } }) };
    };
    const post = (url, body) => realFetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    async function test(name, fn) {
        outbox = [];
        try {
            await fn();
            passed++;
            console.log(`  PASS  ${name}`);
        } catch (err) {
            failed++;
            console.log(`  FAIL  ${name}`);
            console.log(`        ${err.stack || err.message}`);
        }
    }

    console.log('\n=== /api/reports ===');

    await test('a night is served as figures and as a PDF file', async () => {
        const report = await (await realFetch(`${base}/session/10`)).json();
        assert.deepStrictEqual([report.totals.players, report.totals.members, report.totals.visitors, report.takings.total_cents], [2, 1, 1, 1600]);
        const res = await realFetch(`${base}/session/10/pdf`);
        assert.strictEqual(res.headers.get('content-type'), 'application/pdf');
        assert.strictEqual(res.headers.get('content-disposition'), 'inline; filename="night-report-2026-06-02.pdf"');
        const pdf = Buffer.from(await res.arrayBuffer());
        assert.strictEqual(pdf.subarray(0, 5).toString(), '%PDF-');
        const download = await realFetch(`${base}/session/10/pdf?download=1`);
        assert.match(download.headers.get('content-disposition'), /^attachment;/);
        assert.strictEqual((await realFetch(`${base}/session/999/pdf`)).status, 404);
    });

    await test('"To the treasurer" emails the night with its PDF attached', async () => {
        const res = await post('/session/10/email', { send_to: 'treasurer' });
        const body = await res.json();
        assert.strictEqual(res.status, 200, JSON.stringify(body));
        assert.deepStrictEqual([body.sent_to, body.attached, body.succeeded], [['treasurer@club.example'], 'night-report-2026-06-02.pdf', 1]);
        assert.strictEqual(outbox.length, 1);
        const sent = outbox[0];
        assert.deepStrictEqual(sent.to, ['treasurer@club.example']);
        assert.strictEqual(sent.subject, 'Riverside Badminton - night report - Tuesday night - 02/06/2026');
        assert.ok(sent.text_body.includes('Takings') && sent.text_body.includes('$16') && sent.html_body.includes('attached as a PDF'));
        assert.deepStrictEqual([sent.attachments.length, sent.attachments[0].filename, sent.attachments[0].mimetype], [1, 'night-report-2026-06-02.pdf', 'application/pdf']);
        const pdf = Buffer.from(sent.attachments[0].fileblob, 'base64');
        assert.strictEqual(pdf.subarray(0, 5).toString(), '%PDF-');
        assert.ok(pdf.toString('latin1').trimEnd().endsWith('%%EOF'), 'the whole file went');
    });

    await test('"To the list" and a typed address go where they say', async () => {
        assert.deepStrictEqual((await (await post('/session/10/email', { send_to: 'list' })).json()).sent_to, ['a@club.example', 'b@club.example']);
        assert.deepStrictEqual((await (await post('/session/10/email', { send_to: 'other', to: 'x@y.example' })).json()).sent_to, ['x@y.example']);
        assert.deepStrictEqual(outbox.map((m) => m.to), [['a@club.example', 'b@club.example'], ['x@y.example']]);
    });

    await test('nothing is sent to a bad address, or when no treasurer is set', async () => {
        const bad = await post('/session/10/email', { send_to: 'other', to: 'nope' });
        assert.strictEqual(bad.status, 400);
        db.run(`UPDATE club_settings SET treasurer_emails = NULL`);
        const none = await post('/session/10/email', { send_to: 'treasurer' });
        assert.strictEqual(none.status, 400);
        assert.match((await none.json()).error, /No treasurer email address/);
        db.run(`UPDATE club_settings SET treasurer_emails = 'treasurer@club.example'`);
        assert.strictEqual(outbox.length, 0);
    });

    await test('the club report for a period: figures, PDF, CSV and email', async () => {
        const report = await (await realFetch(`${base}/period?from=2026-06-01&to=2026-06-30&sessions=1`)).json();
        assert.deepStrictEqual([report.totals.nights, report.totals.attendances, report.filter_label], [1, 2, 'Tuesday night']);
        const pdf = await realFetch(`${base}/period/pdf?from=2026-06-01&to=2026-06-30`);
        assert.strictEqual(pdf.headers.get('content-disposition'), 'inline; filename="club-report-2026-06-01-to-2026-06-30.pdf"');
        assert.strictEqual(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
        const csv = await realFetch(`${base}/period/csv?from=2026-06-01&to=2026-06-30`);
        assert.match(csv.headers.get('content-disposition'), /club-report-2026-06-01-to-2026-06-30\.csv/);
        assert.ok((await csv.text()).includes('2026-06-02,Tuesday,Tuesday night,2,1,1,0,0,'));

        const res = await post('/period/email', { send_to: 'treasurer', from: '2026-06-01', to_date: '2026-06-30', sessions: '' });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(outbox[0].subject, 'Riverside Badminton - club report - 01/06/2026 to 30/06/2026');
        assert.strictEqual(outbox[0].attachments[0].filename, 'club-report-2026-06-01-to-2026-06-30.pdf');
        // an empty period is not worth an email
        const empty = await post('/period/email', { send_to: 'treasurer', from: '2030-01-01', to_date: '2030-01-31' });
        assert.strictEqual(empty.status, 400);
        assert.strictEqual(outbox.length, 1);
    });

    global.fetch = realFetch;
    server.close();
    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
}

main();
