// What each email provider is actually handed when a report goes out with
// its PDF attached. Nothing is sent: fetch is replaced for the two HTTP
// providers, and Gmail's message is built by nodemailer without a
// connection. Run: node lib/sendEmail.test.js
const assert = require('assert');
const nodemailer = require('nodemailer');
const { sendEmail, parseRecipientList, smtp2goBody, mailgunBody, gmailMessage } = require('./sendEmail');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    const realFetch = global.fetch;
    try {
        await fn();
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}`);
        console.log(`        ${err.stack || err.message}`);
    } finally {
        global.fetch = realFetch;
    }
}

// Stands in for fetch: remembers what it was asked and answers `reply`.
function fakeFetch(reply) {
    const calls = [];
    global.fetch = async (url, options) => {
        calls.push({ url, options });
        return { ok: true, status: 200, json: async () => reply, text: async () => JSON.stringify(reply) };
    };
    return calls;
}

const PDF = Buffer.from('%PDF-1.4\n\x00\x01\xfe\xff binary bytes \n%%EOF\n', 'latin1');
const REPORT = { filename: 'night-report-2026-06-02.pdf', content: PDF, contentType: 'application/pdf' };
const MESSAGE = { to: ['treasurer@club.example', 'committee@club.example'], subject: 'Night report', htmlBody: '<p>Attached.</p>', textBody: 'Attached.' };

async function main() {
    console.log('\n=== email attachments ===');

    await test('SMTP2Go: the file goes inside the JSON as base64', async () => {
        const calls = fakeFetch({ data: { succeeded: 2, failed: 0 } });
        const club = { email_provider: 'smtp2go', smtp2go_api_key: 'k', smtp2go_sender_email: 'club@club.example', smtp2go_sender_name: 'Riverside' };
        const result = await sendEmail(club, { ...MESSAGE, attachments: [REPORT] });
        assert.deepStrictEqual(result, { succeeded: 2, failed: 0 });
        assert.strictEqual(calls[0].url, 'https://api.smtp2go.com/v3/email/send');
        const body = JSON.parse(calls[0].options.body);
        assert.strictEqual(body.sender, 'Riverside <club@club.example>');
        assert.deepStrictEqual(body.to, MESSAGE.to);
        assert.strictEqual(body.attachments.length, 1);
        assert.deepStrictEqual([body.attachments[0].filename, body.attachments[0].mimetype], ['night-report-2026-06-02.pdf', 'application/pdf']);
        assert.ok(Buffer.from(body.attachments[0].fileblob, 'base64').equals(PDF), 'the same bytes come back out');
    });

    await test('SMTP2Go: an email with no file is sent exactly as before', async () => {
        assert.deepStrictEqual(smtp2goBody({ sender: 'a@b.c', ...MESSAGE }),
            { sender: 'a@b.c', to: MESSAGE.to, subject: 'Night report', html_body: '<p>Attached.</p>', text_body: 'Attached.' });
    });

    await test('Mailgun: the file goes as a part of a multipart form', async () => {
        const calls = fakeFetch({ id: '<x>', message: 'Queued.' });
        const club = { email_provider: 'mailgun', mailgun_api_key: 'k', mailgun_domain: 'mg.club.example', mailgun_sender_email: 'club@club.example' };
        const result = await sendEmail(club, { ...MESSAGE, attachments: [REPORT] });
        assert.deepStrictEqual(result, { succeeded: 2, failed: 0 });
        const { url, options } = calls[0];
        assert.strictEqual(url, 'https://api.mailgun.net/v3/mg.club.example/messages');
        assert.ok(options.body instanceof FormData);
        assert.ok(!('Content-Type' in options.headers), 'the form writes its own Content-Type, with the boundary');
        assert.strictEqual(options.headers.Authorization, `Basic ${Buffer.from('api:k').toString('base64')}`);
        // what really goes down the wire
        const request = new Request(url, { method: 'POST', body: options.body });
        assert.match(request.headers.get('content-type'), /^multipart\/form-data; boundary=/);
        const wire = Buffer.from(await request.arrayBuffer());
        const text = wire.toString('latin1');
        assert.ok(text.includes('name="attachment"; filename="night-report-2026-06-02.pdf"'), text.slice(0, 900));
        assert.ok(text.includes('Content-Type: application/pdf'));
        assert.ok(wire.includes(PDF), 'the file is in there byte for byte');
        assert.ok(text.includes('name="to"\r\n\r\ntreasurer@club.example,committee@club.example'));
    });

    await test('Mailgun: an email with no file is the plain form it always was', async () => {
        const calls = fakeFetch({ id: '<x>' });
        const club = { email_provider: 'mailgun', mailgun_api_key: 'k', mailgun_domain: 'mg.club.example', mailgun_sender_email: 'club@club.example' };
        await sendEmail(club, MESSAGE);
        assert.ok(calls[0].options.body instanceof URLSearchParams);
        assert.strictEqual(calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.ok(mailgunBody({ sender: 'a@b.c', ...MESSAGE }) instanceof URLSearchParams);
    });

    await test('Gmail: nodemailer builds a message with the file attached', async () => {
        const message = gmailMessage({ user: 'club@gmail.example', ...MESSAGE, attachments: [REPORT] });
        // builds the message the way a real send would, without connecting to anything
        const info = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(message);
        const mime = info.message.toString('latin1');
        assert.match(mime, /Content-Type: application\/pdf; name=night-report-2026-06-02\.pdf/);
        assert.match(mime, /Content-Disposition: attachment; filename=night-report-2026-06-02\.pdf/);
        const base64 = PDF.toString('base64');
        assert.ok(mime.replace(/\r\n/g, '').includes(base64), 'the file is in the message');
        assert.ok(mime.includes('To: treasurer@club.example, committee@club.example'));
        assert.ok(!('attachments' in gmailMessage({ user: 'club@gmail.example', ...MESSAGE })));
    });

    await test('nobody to send to is refused before anything goes out', async () => {
        const calls = fakeFetch({});
        await assert.rejects(() => sendEmail({ email_provider: 'smtp2go' }, { ...MESSAGE, to: [] }), /No recipient/);
        assert.strictEqual(calls.length, 0);
        assert.deepStrictEqual(parseRecipientList('a@b.c, d@e.f\n g@h.i '), ['a@b.c', 'd@e.f', 'g@h.i']);
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
}

main();
