// /api/reports - the Reports page: one night's report and the club report
// over a period, on screen, as a PDF, and emailed with the PDF attached.
//   GET  /recipients                    who the email buttons send to
//   GET  /session/:id                   one night (JSON)
//   GET  /session/:id/pdf               ... as a PDF file
//   POST /session/:id/email             ... emailed            body { send_to, to? }
//   GET  /period?from=&to=&sessions=    a stretch of nights (JSON); sessions = a template id, "adhoc" or blank for all
//   GET  /period/pdf   /period/csv      ... as a file
//   POST /period/email                  ... emailed            body { send_to, to?, from, to_date, sessions }
// send_to: "treasurer" or "list" (both set under Settings > Email), or
// "other" with the addresses typed in `to`.
// None of this is open to a device signed in with the check-in PIN
// (lib/access.js lets that role reach a fixed list of routes only).
const express = require('express');
const store = require('../db/store');
const { sendEmail, parseRecipientList } = require('../lib/sendEmail');
const { dayReport, periodReport, periodCsv } = require('../lib/reports');
const { dayReportPdf, periodReportPdf, dayTitle, periodTitle, dollars } = require('../lib/reportPdf');
const { formatDate } = require('../lib/tallyReport');

const router = express.Router();
const EMAIL_PATTERN = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const clubRow = () => store.queryOne('SELECT * FROM club_settings WHERE id = 1') || {};
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// "26/12/2026 9:41 am" in the club's date format - printed in the PDF's footer.
function stamp(dateFormat) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const iso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const hour = now.getHours() % 12 || 12;
    return `${formatDate(iso, dateFormat)} ${hour}:${pad(now.getMinutes())} ${now.getHours() < 12 ? 'am' : 'pm'}`;
}

function recipients(club) {
    return { treasurer: parseRecipientList(club.treasurer_emails), list: parseRecipientList(club.summary_recipient_emails) };
}

// Who an email goes to, or the reason it can't be sent.
function resolveRecipients(club, body) {
    const sendTo = (body && body.send_to) || 'other';
    const known = recipients(club);
    if (sendTo === 'treasurer') {
        return known.treasurer.length ? { to: known.treasurer } : { error: 'No treasurer email address has been set yet - add one under Settings > Email.' };
    }
    if (sendTo === 'list') {
        return known.list.length ? { to: known.list } : { error: 'The "Send summaries and reports to" list is empty - add addresses under Settings > Email.' };
    }
    const to = parseRecipientList(body && body.to);
    if (!to.length) return { error: 'Type the address to send the report to.' };
    const bad = to.filter((a) => !EMAIL_PATTERN.test(a));
    if (bad.length) return { error: `That doesn't look like an email address: ${bad.join(', ')}` };
    return { to };
}

function periodOptions(source) {
    const from = ISO_DATE.test(source.from || '') ? source.from : null;
    const toDate = source.to_date ?? source.to;
    const to = ISO_DATE.test(toDate || '') ? toDate : null;
    const sessions = String(source.sessions || '');
    const options = { from, to };
    if (sessions === 'adhoc') options.adhoc = true;
    else if (/^\d+$/.test(sessions)) options.templateId = Number(sessions);
    return options;
}

// A short email body: the headline figures, with the detail in the PDF.
function emailBody(clubName, heading, rows) {
    const cell = 'padding:4px 14px 4px 0;';
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1f2937;">
<h2 style="margin:0 0 4px;">${esc(clubName)}</h2>
<p style="margin:0 0 14px;color:#4b5563;">${esc(heading)}</p>
<table style="border-collapse:collapse;margin:0 0 14px;">${rows.map(([k, v]) => `<tr><td style="${cell}color:#4b5563;">${esc(k)}</td><td style="${cell}font-weight:600;text-align:right;">${esc(v)}</td></tr>`).join('')}</table>
<p style="margin:0;">The full report is attached as a PDF.</p>
</div>`;
    const width = Math.max(...rows.map(([k]) => k.length));
    const text = [clubName, heading, '', ...rows.map(([k, v]) => `${k.padEnd(width)}  ${v}`), '', 'The full report is attached as a PDF.'].join('\n');
    return { htmlBody: html, textBody: text };
}

function dayEmail(report) {
    const t = report.totals;
    const rows = [['Players', t.players], ['Members', t.members], ['Visitors', t.visitors], ['New players', t.new_players]];
    if (report.takings) {
        for (const m of report.takings.methods) {
            rows.push([m.method, m.method === 'Voucher' ? `${m.players} used` : `${dollars(m.amount_cents)} (${m.players})`]);
        }
        rows.push(['Takings', dollars(report.takings.total_cents)]);
    }
    rows.push(['Games played', t.games]);
    const heading = `Night report - ${dayTitle(report)}`;
    return { subject: `${report.club.name} - night report - ${dayTitle(report)}`, ...emailBody(report.club.name, heading, rows) };
}

function periodEmail(report) {
    const t = report.totals;
    const pct = (n) => (n === null ? '-' : `${n}%`);
    const rows = [['Sessions', t.nights], ['Player visits', t.attendances], ['Different players', t.different_players], ['Average per session', t.average],
        ['Visits by members', pct(t.member_share)], ['New players', t.new_players], ['New players who came back', pct(t.retention_rate)]];
    if (report.takings) rows.push(['Takings', dollars(report.takings.total_cents)]);
    const range = periodTitle(report);
    const heading = `Club report - ${range}${report.filter_label ? ` - ${report.filter_label}` : ''}`;
    return { subject: `${report.club.name} - club report - ${range}`, ...emailBody(report.club.name, heading, rows) };
}

const dayFile = (report) => `night-report-${report.session.date}.pdf`;
const periodFile = (report, ext) => `club-report-${report.from || 'start'}-to-${report.to || 'now'}.${ext}`;

function sendPdf(res, name, buffer) {
    res.set('Content-Type', 'application/pdf');
    // inline: the browser shows it, with its own Save and Print buttons
    res.set('Content-Disposition', `${res.req.query.download ? 'attachment' : 'inline'}; filename="${name}"`);
    res.send(buffer);
}

async function emailReport(res, club, body, message, attachment) {
    const who = resolveRecipients(club, body);
    if (who.error) return res.status(400).json({ error: who.error });
    try {
        const result = await sendEmail(club, { to: who.to, ...message, attachments: [attachment] });
        return res.json({ sent_to: who.to, subject: message.subject, attached: attachment.filename, ...result });
    } catch (err) {
        return res.status(400).json({ error: err.message });
    }
}

router.get('/recipients', (req, res) => {
    res.json(recipients(clubRow()));
});

router.get('/session/:id', (req, res) => {
    const report = dayReport(store.getDb(), req.params.id);
    if (!report) return res.status(404).json({ error: 'Session not found' });
    return res.json(report);
});

router.get('/session/:id/pdf', (req, res) => {
    const report = dayReport(store.getDb(), req.params.id);
    if (!report) return res.status(404).json({ error: 'Session not found' });
    return sendPdf(res, dayFile(report), dayReportPdf(report, { generated: stamp(report.club.date_format) }));
});

router.post('/session/:id/email', async (req, res) => {
    const report = dayReport(store.getDb(), req.params.id);
    if (!report) return res.status(404).json({ error: 'Session not found' });
    const pdf = dayReportPdf(report, { generated: stamp(report.club.date_format) });
    return emailReport(res, clubRow(), req.body, dayEmail(report), { filename: dayFile(report), content: pdf, contentType: 'application/pdf' });
});

router.get('/period', (req, res) => {
    res.json(periodReport(store.getDb(), periodOptions(req.query)));
});

router.get('/period/pdf', (req, res) => {
    const report = periodReport(store.getDb(), periodOptions(req.query));
    sendPdf(res, periodFile(report, 'pdf'), periodReportPdf(report, { generated: stamp(report.club.date_format) }));
});

router.get('/period/csv', (req, res) => {
    const report = periodReport(store.getDb(), periodOptions(req.query));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${periodFile(report, 'csv')}"`);
    res.send(`\ufeff${periodCsv(report)}`);
});

router.post('/period/email', async (req, res) => {
    const report = periodReport(store.getDb(), periodOptions(req.body || {}));
    if (!report.totals.nights) return res.status(400).json({ error: 'There are no sessions with players in that period.' });
    const pdf = periodReportPdf(report, { generated: stamp(report.club.date_format) });
    return emailReport(res, clubRow(), req.body, periodEmail(report), { filename: periodFile(report, 'pdf'), content: pdf, contentType: 'application/pdf' });
});

module.exports = router;
