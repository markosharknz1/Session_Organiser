// The night report and the club report as PDF files: the figures from
// lib/reports.js laid out on A4 with lib/pdf.js. Nothing here works
// anything out - if a number is on the page it came from the report - so
// the PDF, the on-screen report and the CSV cannot disagree.
const { PdfDocument, textWidth, fitText, wrapText } = require('./pdf');
const { formatDate } = require('./tallyReport');

const MARGIN = 40;
const INK = '#1f2430';
const MUTED = '#6b7280';
const RULE = '#dcdfe4';
const BAND = '#f3f4f6';
const MEMBER = '#2563eb'; // the app's blue
const VISITOR = '#e8590c'; // checked against the blue for colour-blind readers

function dollars(cents) {
    const d = (cents || 0) / 100;
    const whole = Number.isInteger(d);
    return `$${d.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}
const pct = (n) => (n === null || n === undefined ? '-' : `${n}%`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// A page being filled from the top down. `y` is where the next thing goes.
class Layout {
    constructor({ title, clubName, footerNote }) {
        this.doc = new PdfDocument({ title });
        this.clubName = clubName;
        this.footerNote = footerNote;
        this.left = MARGIN;
        this.right = this.doc.width - MARGIN;
        this.width = this.right - this.left;
        this.bottom = this.doc.height - 52; // the footer lives below this
        this.pending = null; // a section heading waiting for its content
        this.newPage();
    }

    newPage() {
        this.doc.addPage();
        this.y = MARGIN;
    }

    // Makes sure there is `height` of room left, starting a new page if not.
    room(height) {
        if (this.y + height > this.bottom) { this.newPage(); return true; }
        return false;
    }

    title(heading, lines = []) {
        this.doc.text(this.clubName, this.left, this.y + 14, { size: 18, bold: true, color: INK });
        this.y += 22;
        this.doc.text(heading, this.left, this.y + 11, { size: 12, color: INK });
        this.y += 16;
        for (const line of lines.filter(Boolean)) {
            this.doc.text(line, this.left, this.y + 9, { size: 9, color: MUTED });
            this.y += 12;
        }
        this.y += 4;
        this.doc.line(this.left, this.y, this.right, this.y, { color: RULE, width: 1 });
        this.y += 12;
    }

    // A section heading is not drawn until the thing under it is, so the
    // two always land on the same page.
    section(heading) {
        this.pending = heading;
    }

    // Called by everything that draws: makes room for `height`, and for the
    // waiting heading with it.
    begin(height) {
        if (!this.pending) return this.room(height);
        const moved = this.room(height + 24);
        this.y += 6;
        this.doc.text(this.pending, this.left, this.y + 10, { size: 11, bold: true, color: INK });
        this.y += 18;
        this.pending = null;
        return moved;
    }

    paragraph(text, { color = INK, size = 9, keep = 1 } = {}) {
        const lines = wrapText(text, this.width, size);
        this.begin(Math.max(1, keep) * (size + 3.5)); // keep: how many lines' room to want before starting
        for (const line of lines) {
            this.room(size + 4);
            this.doc.text(line, this.left, this.y + size, { size, color });
            this.y += size + 3.5;
        }
        this.y += 3;
    }

    // A row of boxes, each a big figure over a small caption.
    tiles(items) {
        const gap = 8;
        const perRow = Math.min(4, items.length);
        const w = (this.width - gap * (perRow - 1)) / perRow;
        const h = 46;
        this.begin(h + gap);
        for (let i = 0; i < items.length; i += perRow) {
            this.room(h + gap);
            items.slice(i, i + perRow).forEach((item, n) => {
                const x = this.left + n * (w + gap);
                this.doc.rect(x, this.y, w, h, { fill: BAND });
                this.doc.text(fitText(String(item.value), w - 16, 17, true), x + 8, this.y + 22, { size: 17, bold: true, color: INK });
                this.doc.text(fitText(item.label, w - 16, 8), x + 8, this.y + 36, { size: 8, color: MUTED });
            });
            this.y += h + gap;
        }
        this.y += 4;
    }

    // columns: [{ label, width (share of the table), align: 'right'?, wrap? }].
    // rows: arrays of cell text. The heading row is repeated on each page
    // the table runs onto; `foot` is a totals row in bold. A `wrap` column
    // runs onto more lines (four at most) instead of being cut short (notes).
    table(columns, rows, { foot = null, width = this.width, size = 9 } = {}) {
        const rowH = size + 6;
        const share = columns.reduce((n, c) => n + c.width, 0);
        let x = this.left;
        const cols = columns.map((c) => {
            const w = (c.width / share) * width;
            const col = { ...c, x, w };
            x += w;
            return col;
        });
        const cell = (col, value, y, opts) => {
            const text = fitText(String(value ?? ''), col.w - 8, size, !!opts.bold);
            if (col.align === 'right') this.doc.text(text, col.x + col.w - 4, y, { ...opts, size, align: 'right' });
            else this.doc.text(text, col.x + 4, y, { ...opts, size });
        };
        const head = () => {
            this.doc.rect(this.left, this.y, width, rowH + 1, { fill: BAND });
            for (const col of cols) cell(col, col.label, this.y + size + 2, { bold: true, color: INK });
            this.y += rowH + 1;
        };
        // a short table stays in one piece; a long one starts with at least three rows
        const whole = rowH * (rows.length + 1 + (foot ? 1 : 0)) + 1;
        this.begin(whole <= 240 ? whole : rowH * 4 + 1);
        head();
        const lineH = size + 2;
        rows.forEach((row) => {
            // the wrapped columns decide how tall this row is
            const wrapped = new Map();
            cols.forEach((col, c) => {
                if (!col.wrap || !row[c]) return;
                let lines = wrapText(String(row[c]), col.w - 8, size);
                if (lines.length > 4) lines = [...lines.slice(0, 3), fitText(lines.slice(3).join(' '), col.w - 8, size)];
                wrapped.set(c, lines);
            });
            const extra = Math.max(0, ...[...wrapped.values()].map((l) => l.length - 1)) * lineH;
            if (this.room(rowH + extra)) head();
            cols.forEach((col, c) => {
                if (wrapped.has(c)) wrapped.get(c).forEach((line, n) => this.doc.text(line, col.x + 4, this.y + size + 2 + n * lineH, { size, color: INK }));
                else cell(col, row[c], this.y + size + 2, { color: INK });
            });
            this.y += rowH + extra;
            this.doc.line(this.left, this.y, this.left + width, this.y, { color: RULE, width: 0.4 });
        });
        if (foot) {
            if (this.room(rowH)) head();
            cols.forEach((col, c) => cell(col, foot[c], this.y + size + 2, { bold: true, color: INK }));
            this.y += rowH;
            this.doc.line(this.left, this.y, this.left + width, this.y, { color: INK, width: 0.6 });
        }
        this.y += 10;
    }

    // Stacked bars, one a night: members at the bottom, visitors on top.
    // points: [{ date, members, visitors }].
    nightsChart(points, dateFormat) {
        const h = 150;
        const axisW = 24;
        this.begin(h + 44);
        const top = this.y + 4;
        const plotLeft = this.left + axisW;
        const plotW = this.width - axisW;
        const highest = Math.max(1, ...points.map((p) => p.members + p.visitors));
        // gridlines on a round step: at most six of them
        const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => highest / s <= 6) || 1000;
        const scaleMax = Math.ceil(highest / step) * step;
        const yOf = (v) => top + h - (v / scaleMax) * h;
        for (let v = 0; v <= scaleMax; v += step) {
            this.doc.line(plotLeft, yOf(v), plotLeft + plotW, yOf(v), { color: v === 0 ? MUTED : RULE, width: v === 0 ? 0.6 : 0.4 });
            this.doc.text(String(v), plotLeft - 5, yOf(v) + 2.5, { size: 7, color: MUTED, align: 'right' });
        }
        const slot = Math.min(34, plotW / Math.max(points.length, 1));
        const barW = Math.max(0.6, Math.min(24, slot * 0.72));
        const gap = barW >= 3 ? 1 : 0; // white between the two colours
        const showCounts = points.length <= 26;
        // a date under every bar while they fit, otherwise the month where it changes
        const everyDate = points.length <= 14;
        let lastMonth = null;
        points.forEach((p, i) => {
            const x = plotLeft + i * slot + (slot - barW) / 2;
            const total = p.members + p.visitors;
            if (p.members) this.doc.rect(x, yOf(p.members), barW, yOf(0) - yOf(p.members), { fill: MEMBER });
            if (p.visitors) this.doc.rect(x, yOf(total), barW, Math.max(0.5, yOf(p.members) - yOf(total) - (p.members ? gap : 0)), { fill: VISITOR });
            if (showCounts) this.doc.text(String(total), x + barW / 2, yOf(total) - 2.5, { size: 7, color: INK, align: 'center' });
            const month = p.date.slice(0, 7);
            if (everyDate) {
                this.doc.text(formatDate(p.date, dateFormat).slice(0, dateFormat === 'YMD' ? 10 : 5).replace(/^\d{4}-/, ''), x + barW / 2, top + h + 10, { size: 7, color: MUTED, align: 'center' });
            } else if (month !== lastMonth) {
                // the year on the first label and on each January; the month alone otherwise
                const name = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(month.slice(5)) - 1];
                const label = lastMonth === null || month.endsWith('-01') ? `${name} ${month.slice(0, 4)}` : name;
                this.doc.line(x, top + h, x, top + h + 4, { color: MUTED, width: 0.4 });
                this.doc.text(label, Math.min(x, plotLeft + plotW - textWidth(label, 7)), top + h + 11, { size: 7, color: MUTED });
            }
            lastMonth = month;
        });
        // what the two colours mean
        const ly = top + h + 20;
        this.doc.rect(plotLeft, ly, 8, 8, { fill: MEMBER });
        this.doc.text('Members', plotLeft + 12, ly + 7, { size: 8, color: INK });
        const vx = plotLeft + 12 + textWidth('Members', 8) + 16;
        this.doc.rect(vx, ly, 8, 8, { fill: VISITOR });
        this.doc.text('Visitors', vx + 12, ly + 7, { size: 8, color: INK });
        this.y = ly + 20;
    }

    // "Page 2 of 5" and what the report is, at the foot of every page.
    finish() {
        const total = this.doc.pageCount;
        for (let n = 1; n <= total; n++) {
            this.doc.onPage(n, () => {
                const y = this.doc.height - 30;
                this.doc.line(this.left, y - 11, this.right, y - 11, { color: RULE, width: 0.5 });
                this.doc.text(fitText(this.footerNote, this.width - 90, 8), this.left, y, { size: 8, color: MUTED });
                this.doc.text(`Page ${n} of ${total}`, this.right, y, { size: 8, color: MUTED, align: 'right' });
            });
        }
        return this.doc.toBuffer();
    }
}

const R = 'right';

// counted: 'Players' for one night; 'Payments' over a period, where one player pays many times.
function takingsTables(page, takings, counted = 'Players') {
    const half = (page.width - 16) / 2;
    page.table(
        [{ label: 'Paid by', width: 3 }, { label: counted, width: 1.7, align: R }, { label: 'Amount', width: 2, align: R }],
        takings.methods.map((m) => [m.method, m.players, dollars(m.amount_cents)]),
        { foot: ['Total', takings.methods.reduce((n, m) => n + m.players, 0), dollars(takings.total_cents)], width: half + 60 }
    );
    if (takings.categories.length) {
        const methods = takings.methods.map((m) => m.method);
        page.table(
            [{ label: 'Paid as', width: 3 }, { label: counted, width: 1.6, align: R },
                ...methods.map((m) => ({ label: m, width: Math.max(1.5, m.length * 0.2), align: R })), { label: 'Amount', width: 1.6, align: R }],
            takings.categories.map((c) => [c.category, c.players,
                ...methods.map((m) => {
                    const cell = c.by_method[m];
                    if (!cell) return '-';
                    return m === 'Voucher' ? String(cell.players) : dollars(cell.amount_cents);
                }), dollars(c.amount_cents)]),
            { foot: ['Total', takings.categories.reduce((n, c) => n + c.players, 0),
                ...takings.methods.map((m) => (m.method === 'Voucher' ? String(m.players) : dollars(m.amount_cents))), dollars(takings.total_cents)] }
        );
    }
}

// ------------------------------------------------------------- one night

function dayTitle(report) {
    return `${report.session.label || 'Session'} - ${formatDate(report.session.date, report.club.date_format)}`;
}

function dayReportPdf(report, { generated = '' } = {}) {
    const heading = dayTitle(report);
    const page = new Layout({
        title: `${report.club.name} - ${heading}`,
        clubName: report.club.name,
        footerNote: [`${report.club.name} - ${heading}`, generated && `made ${generated}`].filter(Boolean).join(' - '),
    });
    const t = report.totals;
    page.title(heading, ["The night's report"]);

    const tiles = [
        { label: 'Players', value: t.players },
        { label: 'Members', value: t.members },
        { label: 'Visitors', value: t.visitors },
        { label: 'New players', value: t.new_players },
    ];
    if (report.takings) tiles.push({ label: 'Takings', value: dollars(report.takings.total_cents) });
    tiles.push({ label: 'Rounds', value: t.rounds }, { label: 'Games played', value: t.games });
    page.tiles(tiles);

    if (report.takings) {
        page.section('Takings');
        takingsTables(page, report.takings);
        if (report.takings.no_payment_recorded) {
            page.paragraph(`${plural(report.takings.no_payment_recorded, 'player')} had no payment recorded at check-in.`, { color: MUTED });
        }
        if (report.vouchers && report.vouchers.length) {
            page.section('Vouchers used');
            page.table(
                [{ label: 'Player', width: 3 }, { label: 'Voucher', width: 3 }],
                report.vouchers.map((v) => [v.name, v.category]),
                { width: (page.width - 16) / 2 + 60 }
            );
        }
    }

    page.section('Players');
    if (!report.players.length) page.paragraph('Nobody was checked in.', { color: MUTED });
    else if (report.takings) {
        page.table(
            [{ label: 'Player', width: 3.8 }, { label: 'Grade', width: 1.3 }, { label: 'Type', width: 1.6 }, { label: 'Paid as', width: 2.5 },
                { label: 'Paid by', width: 1.6 }, { label: 'Amount', width: 1.5, align: R }, { label: 'Games', width: 1.4, align: R }, { label: 'Notes', width: 3.7, wrap: true }],
            report.players.map((p) => [p.name, p.skill_level || '', p.member_type, p.category || '-', p.method || '-',
                p.category ? dollars(p.amount_cents) : '-', p.games, [p.is_new ? 'New' : '', p.status, p.payment_note].filter(Boolean).join(' - ')]),
            { foot: [plural(t.players, 'player'), '', '', '', '', dollars(report.takings.total_cents), '', ''] }
        );
    } else {
        page.table(
            [{ label: 'Player', width: 5 }, { label: 'Grade', width: 1.2 }, { label: 'Type', width: 2 }, { label: 'Games', width: 1.2, align: R }, { label: 'Notes', width: 5, wrap: true }],
            report.players.map((p) => [p.name, p.skill_level || '', p.member_type, p.games, [p.is_new ? 'New' : '', p.status].filter(Boolean).join(' - ')]),
            { foot: [plural(t.players, 'player'), '', '', '', ''] }
        );
    }

    const notes = [...report.notes.players, ...report.notes.play];
    if (notes.length) {
        page.section('The night in brief');
        notes.forEach((line, i) => page.paragraph(line, i === 0 ? { keep: Math.min(notes.length, 12) + 2 } : {}));
    }
    return page.finish();
}

// ---------------------------------------------------------- over a period

function periodTitle(report) {
    const f = (d) => formatDate(d, report.club.date_format);
    if (!report.from || !report.to) return 'No sessions';
    return `${f(report.from)} to ${f(report.to)}`;
}

function periodReportPdf(report, { generated = '' } = {}) {
    const range = periodTitle(report);
    const page = new Layout({
        title: `${report.club.name} - club report - ${range}`,
        clubName: report.club.name,
        footerNote: [`${report.club.name} - club report - ${range}`, generated && `made ${generated}`].filter(Boolean).join(' - '),
    });
    const t = report.totals;
    const money = !!report.takings;
    page.title('Club report', [range, report.filter_label ? `Sessions: ${report.filter_label}` : 'All sessions']);

    if (!t.nights) {
        page.paragraph('There were no sessions with players in this period.', { color: MUTED });
        return page.finish();
    }

    page.tiles([
        { label: 'Sessions', value: t.nights },
        { label: 'Player visits', value: t.attendances },
        { label: 'Different players', value: t.different_players },
        { label: 'Average per session', value: t.average },
        { label: 'New players (ticked)', value: t.new_players },
        { label: 'New players who came back', value: pct(t.retention_rate) },
        { label: 'Visits by members', value: pct(t.member_share) },
        { label: 'Games played', value: t.games },
        { label: 'Injuries', value: t.injuries },
        ...(money ? [{ label: 'Takings', value: dollars(t.takings_cents) }] : []),
    ]);

    page.section('Players per night');
    page.nightsChart(report.nights, report.club.date_format);

    page.section('Members and visitors');
    page.table(
        [{ label: '', width: 3 }, { label: 'Visits', width: 1.5, align: R }, { label: 'Share of visits', width: 1.8, align: R }, { label: 'Different players', width: 2, align: R }],
        [
            ['Members', t.members, pct(t.member_share), t.member_players],
            ['Visitors', t.visitors, pct(t.member_share === null ? null : 100 - t.member_share), t.visitor_players],
        ],
        { foot: ['Total', t.attendances, '', t.different_players], width: page.width * 0.7 }
    );
    page.paragraph('A member is a player whose membership was Member on the night; a visitor is anyone else (guest or lapsed). Different players are counted as they were on their most recent night in the period.', { color: MUTED, size: 8 });

    page.section('New players and whether they came back');
    if (!t.new_players) page.paragraph('No players were ticked Visitor / New Member in this period.', { color: MUTED });
    else {
        page.paragraph(`${plural(t.new_players, 'new player')} in this period. ${t.returned_after_first} of them came again afterwards (${pct(t.retention_rate)}).`);
        page.table(
            [{ label: 'After their first night', width: 4 }, { label: 'New players', width: 1.6, align: R }, { label: 'Share', width: 1.4, align: R }],
            report.retention.map((b) => [b.label, b.players, pct(Math.round((b.players / t.new_players) * 100))]),
            { width: page.width * 0.6 }
        );
    }
    page.paragraph('A player is new only when Visitor / New Member was ticked at check-in. Nights are counted from the night they were ticked, to the end of the period.', { color: MUTED, size: 8 });

    const f = (d) => formatDate(d, report.club.date_format);
    page.section('Injuries');
    if (!report.injuries.length) page.paragraph('No injuries were recorded in this period.', { color: MUTED });
    else {
        page.paragraph(`${report.injuries.length} ${report.injuries.length === 1 ? 'injury was' : 'injuries were'} recorded in this period.`);
        page.table(
            [{ label: 'Date', width: 1.8 }, { label: 'Session', width: 3 }, { label: 'Player', width: 3 }, { label: 'What was noted', width: 5, wrap: true }],
            report.injuries.map((i) => [f(i.date), i.label, i.name, i.note || '-'])
        );
    }

    // Eleven columns across the page: each is as wide as its heading needs, the rest goes to the name.
    const groupCols = (first) => [{ label: first, width: 10.5 }, { label: 'Sessions', width: 5, align: R }, { label: 'Visits', width: 3.6, align: R },
        { label: 'Average', width: 4.6, align: R }, { label: 'Range', width: 3.9, align: R }, { label: 'Players', width: 4.2, align: R },
        { label: 'Members', width: 5, align: R }, { label: 'Visitors', width: 4.4, align: R }, { label: 'New', width: 2.9, align: R },
        { label: 'Injuries', width: 4.3, align: R },
        ...(money ? [{ label: 'Takings', width: 4.6, align: R }] : [])];
    // Range: the smallest and the biggest night. Players: different people. Members / Visitors: visits.
    const groupRow = (g) => [g.label, g.nights, g.attendances, g.average, g.fewest === g.most ? g.most : `${g.fewest}-${g.most}`, g.different_players,
        g.members, g.visitors, g.new_players, g.injuries, ...(money ? [dollars(g.takings_cents)] : [])];

    page.section('By day of the week');
    page.table(groupCols('Day'), report.by_weekday.map(groupRow), { foot: groupRow({ ...t, label: 'Whole period' }) });
    page.section('By kind of session');
    page.table(groupCols('Session'), report.by_kind.map(groupRow));
    page.section('By month');
    page.table(groupCols('Month'), report.by_month.map(groupRow), { foot: groupRow({ ...t, label: 'Whole period' }) });
    if (report.by_year.length > 1) {
        page.section('By year');
        page.table(groupCols('Year'), report.by_year.map(groupRow));
    }

    if (money) {
        page.section('Takings');
        takingsTables(page, report.takings, 'Payments');
    }

    page.section('Every session');
    page.table(
        [{ label: 'Date', width: 2 }, { label: 'Session', width: 3.2 }, { label: 'Players', width: 1.5, align: R }, { label: 'Members', width: 1.7, align: R },
            { label: 'Visitors', width: 1.5, align: R }, { label: 'New', width: 1, align: R }, { label: 'Games', width: 1.3, align: R },
            ...(money ? [{ label: 'Cash', width: 1.3, align: R }, { label: 'Card', width: 1.3, align: R }, { label: 'Vouchers', width: 1.7, align: R }, { label: 'Takings', width: 1.5, align: R }] : [])],
        report.nights.map((n) => [f(n.date), n.label, n.players, n.members, n.visitors, n.new_players, n.games,
            ...(money ? [dollars(n.cash_cents), dollars(n.card_cents), n.voucher_players, dollars(n.takings_cents)] : [])]),
        { size: 8.5 }
    );

    page.section('Every player');
    page.table(
        [{ label: 'Player', width: 4.2 }, { label: 'Grade', width: 1.2 }, { label: 'Type', width: 1.6 }, { label: 'New', width: 1 },
            { label: 'Times came', width: 2, align: R }, { label: 'Games', width: 1.3, align: R }, { label: 'First came', width: 2, align: R }, { label: 'Last came', width: 2, align: R },
            ...(money ? [{ label: 'Paid', width: 1.4, align: R }] : [])],
        report.players.map((p) => [p.name, p.skill_level || '', p.member_type, p.is_new ? 'New' : '', p.sessions, p.games, f(p.first_came), f(p.last_came),
            ...(money ? [dollars(p.paid_cents)] : [])]),
        { size: 8.5 }
    );
    return page.finish();
}

module.exports = { dayReportPdf, periodReportPdf, dayTitle, periodTitle, dollars };
