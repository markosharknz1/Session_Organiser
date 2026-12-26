// The Reports page: one night's report and the club report over a period.
// Everything shown here is worked out on the server (lib/reports.js) - the
// same figures the PDF and the email carry - this file only draws them.

function $(sel) { return document.querySelector(sel); }

async function api(path, options = {}) {
    const res = await fetch(path, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
    return body;
}

function showError(message) {
    const el = $('#error-banner');
    el.textContent = message;
    el.style.display = message ? 'block' : 'none';
}

function esc(s) {
    return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function money(cents) {
    const d = (cents || 0) / 100;
    const whole = Number.isInteger(d);
    return `$${d.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}
const pct = (n) => (n === null || n === undefined ? '-' : `${n}%`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const skillTag = (skill) => (skill ? `<span class="badge skill-${esc(skill)}">${esc(skill)}</span>` : '');

function tiles(items) {
    return `<div class="trend-summary report-tiles">${items.map(([value, label]) => `<div><strong>${esc(value)}</strong><span class="muted">${esc(label)}</span></div>`).join('')}</div>`;
}

// head: [label, 'num'?] pairs; rows: arrays of cell HTML; foot: one more row, in bold.
function table(head, rows, { foot = null, id = '', rowAttrs = null } = {}) {
    const cls = (i) => (head[i][1] ? ' class="num"' : '');
    return `<div class="roster-table-wrap"><table class="history-table report-table"${id ? ` id="${id}"` : ''}>
        <thead><tr>${head.map(([label], i) => `<th${cls(i)}>${esc(label)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((row, r) => `<tr${rowAttrs ? ` ${rowAttrs(r)}` : ''}>${row.map((cell, i) => `<td${cls(i)}>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
        ${foot ? `<tfoot><tr>${foot.map((cell, i) => `<td${cls(i)}><strong>${cell}</strong></td>`).join('')}</tr></tfoot>` : ''}
    </table></div>`;
}

// Cash / Card / Voucher, then the same money by what the player paid as.
// counted: 'Players' for one night; 'Payments' over a period, where one player pays many times.
function takingsHtml(takings, counted = 'Players') {
    const methods = takings.methods.map((m) => m.method);
    const byMethod = table(
        [['Paid by'], [counted, 'num'], ['Amount', 'num']],
        takings.methods.map((m) => [esc(m.method), m.players, money(m.amount_cents)]),
        { foot: ['Total', takings.methods.reduce((n, m) => n + m.players, 0), money(takings.total_cents)] }
    );
    const byCategory = takings.categories.length ? table(
        [['Paid as'], [counted, 'num'], ...methods.map((m) => [m, 'num']), ['Amount', 'num']],
        takings.categories.map((c) => [esc(c.category), c.players,
            ...methods.map((m) => {
                const cell = c.by_method[m];
                if (!cell) return '<span class="muted">-</span>';
                return m === 'Voucher' ? cell.players : money(cell.amount_cents);
            }), money(c.amount_cents)]),
        { foot: ['Total', takings.categories.reduce((n, c) => n + c.players, 0),
            ...takings.methods.map((m) => (m.method === 'Voucher' ? m.players : money(m.amount_cents))), money(takings.total_cents)] }
    ) : '';
    // a fourth way of paying ("Not stated", from old sessions) makes the second table too wide to sit beside the first
    return `<div class="committee-grid report-grid${methods.length > 3 ? ' report-stack' : ''}"><div><h3>Cash, card and vouchers</h3>${byMethod}</div>${byCategory ? `<div><h3>By what was paid</h3>${byCategory}<p class="muted report-note">The Voucher column counts vouchers used - there is no money in them on the night.</p></div>` : ''}</div>`;
}

// ------------------------------------------------------------ one night

let sessions = [];

function nightId() { return $('#night-session').value; }

async function loadNight() {
    const id = nightId();
    const out = $('#night-output');
    if (!id) { out.innerHTML = '<p class="muted">There are no sessions yet.</p>'; return; }
    out.innerHTML = '<p class="muted">Working...</p>';
    try {
        renderNight(await api(`/api/reports/session/${id}`));
        showError('');
    } catch (err) {
        out.innerHTML = '';
        showError(err.message);
    }
}

function renderNight(r) {
    const t = r.totals;
    const one = (n, word) => (n === 1 ? word : `${word}s`);
    const head = [[t.players, one(t.players, 'player')], [t.members, one(t.members, 'member')], [t.visitors, one(t.visitors, 'visitor')], [t.new_players, one(t.new_players, 'new player')]];
    if (r.takings) head.push([money(r.takings.total_cents), 'takings']);
    head.push([t.rounds, one(t.rounds, 'round')], [t.games, `${one(t.games, 'game')} played`]);

    let players;
    if (!r.players.length) players = '<p class="muted">Nobody was checked in.</p>';
    else {
        const note = (p) => [p.is_new ? '<span class="first-time-badge">New</span>' : '', esc([p.status, r.takings ? p.payment_note : ''].filter(Boolean).join(' - '))].filter(Boolean).join(' ');
        players = r.takings
            ? table(
                [['Player'], ['Grade'], ['Type'], ['Paid as'], ['Paid by'], ['Amount', 'num'], ['Games', 'num'], ['Notes']],
                r.players.map((p) => [esc(p.name), skillTag(p.skill_level), esc(p.member_type), esc(p.category || '-'), esc(p.method || '-'),
                    p.category ? money(p.amount_cents) : '-', p.games, note(p)]),
                { foot: [plural(t.players, 'player'), '', '', '', '', money(r.takings.total_cents), '', ''] }
            )
            : table(
                [['Player'], ['Grade'], ['Type'], ['Games', 'num'], ['Notes']],
                r.players.map((p) => [esc(p.name), skillTag(p.skill_level), esc(p.member_type), p.games, note(p)]),
                { foot: [plural(t.players, 'player'), '', '', '', ''] }
            );
    }
    const vouchers = r.vouchers && r.vouchers.length
        ? `<h3>Vouchers used (${r.vouchers.length})</h3><p class="report-note">${r.vouchers.map((v) => `${esc(v.name)} <span class="muted">(${esc(v.category)})</span>`).join(', ')}</p>`
        : '';
    const notes = [...r.notes.players, ...r.notes.play];

    $('#night-output').innerHTML = `
        <h3 class="report-title">${esc(r.session.label || 'Session')} - ${esc(formatDate(r.session.date))}${r.session.status === 'open' ? ' <span class="badge session-open">still open</span>' : ''}</h3>
        ${tiles(head)}
        ${r.takings ? takingsHtml(r.takings) : ''}
        ${r.takings && r.takings.no_payment_recorded ? `<p class="muted report-note">${plural(r.takings.no_payment_recorded, 'player')} had no payment recorded at check-in.</p>` : ''}
        ${vouchers}
        <h3>Players</h3>
        ${players}
        ${notes.length ? `<h3>The night in brief</h3><ul class="night-summary-list">${notes.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}
    `;
}

// ------------------------------------------------------- over a period

let periodQuery = null; // the report on screen; the PDF, the CSV and the email are of this one

function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function presetRange(key) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    switch (key) {
        case 'this-month': return [new Date(y, m, 1), new Date(y, m + 1, 0)];
        case 'last-month': return [new Date(y, m - 1, 1), new Date(y, m, 0)];
        case 'last-3': return [new Date(y, m - 2, 1), now];
        case 'this-year': return [new Date(y, 0, 1), new Date(y, 11, 31)];
        case 'last-year': return [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)];
        case 'last-12': return [new Date(y, m - 11, 1), now];
        default: return [null, null];
    }
}

function periodParams() {
    const params = new URLSearchParams();
    if ($('#period-from').value) params.set('from', $('#period-from').value);
    if ($('#period-to').value) params.set('to', $('#period-to').value);
    if ($('#period-sessions').value) params.set('sessions', $('#period-sessions').value);
    return params;
}

function setPeriodExports(on) {
    ['#period-pdf', '#period-download', '#period-csv'].forEach((sel) => { $(sel).disabled = !on; });
}

async function runPeriod() {
    const out = $('#period-output');
    out.innerHTML = '<p class="muted">Working...</p>';
    const params = periodParams();
    try {
        const report = await api(`/api/reports/period?${params.toString()}`);
        periodQuery = params;
        renderPeriod(report);
        setPeriodExports(report.totals.nights > 0);
        showError('');
    } catch (err) {
        out.innerHTML = '';
        periodQuery = null;
        setPeriodExports(false);
        showError(err.message);
    }
}

// Players per night: one bar a night, members at the bottom and visitors
// on top. Hovering a bar shows its figures; the same figures are in the
// "Every session" table underneath.
const CHART_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function nightsChart(nights) {
    const W = 900; const H = 250;
    const left = 34; const right = 8; const top = 16; const bottom = 26;
    const plotW = W - left - right; const plotH = H - top - bottom;
    const highest = Math.max(1, ...nights.map((n) => n.players));
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => highest / s <= 6) || 1000;
    const scaleMax = Math.ceil(highest / step) * step;
    const y = (v) => top + plotH - (v / scaleMax) * plotH;
    const slot = Math.min(40, plotW / nights.length);
    const barW = Math.max(1, Math.min(24, slot * 0.7));
    const gap = barW >= 4 ? 2 : 0; // the gap that separates the two colours
    const round = Math.min(4, barW / 2);
    // a bar with its top corners rounded and a square foot
    const bar = (x, yTop, yBottom, cls) => {
        const h = yBottom - yTop;
        if (h <= 0) return '';
        const r = Math.min(round, h);
        return `<path class="${cls}" d="M${x},${yBottom} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${yBottom} Z"/>`;
    };
    const square = (x, yTop, yBottom, cls) => (yBottom - yTop > 0 ? `<rect class="${cls}" x="${x}" y="${yTop}" width="${barW}" height="${yBottom - yTop}"/>` : '');

    let grid = '';
    for (let v = 0; v <= scaleMax; v += step) {
        grid += `<line class="${v === 0 ? 'axis' : 'grid'}" x1="${left}" x2="${W - right}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${left - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    }
    const everyDate = nights.length <= 14;
    const showTotals = nights.length <= 26;
    let marks = ''; let labels = ''; let hits = ''; let lastMonth = null;
    nights.forEach((n, i) => {
        const x = left + i * slot + (slot - barW) / 2;
        const cx = x + barW / 2;
        if (n.visitors && n.members) {
            marks += square(x, y(n.members), y(0), 'series-members');
            marks += bar(x, y(n.players), y(n.members) - gap, 'series-visitors');
        } else if (n.members) marks += bar(x, y(n.members), y(0), 'series-members');
        else marks += bar(x, y(n.visitors), y(0), 'series-visitors');
        if (showTotals) labels += `<text class="value" x="${cx}" y="${y(n.players) - 5}" text-anchor="middle">${n.players}</text>`;
        const month = n.date.slice(0, 7);
        if (everyDate) labels += `<text class="tick" x="${cx}" y="${H - 8}" text-anchor="middle">${esc(formatDate(n.date).replace(/[/-]?\d{4}[/-]?/, ''))}</text>`;
        else if (month !== lastMonth) {
            // the year on the first label and on each January; the month alone otherwise
            const name = CHART_MONTHS[Number(month.slice(5)) - 1];
            const label = lastMonth === null || month.endsWith('-01') ? `${name} ${month.slice(0, 4)}` : name;
            const nearEnd = x > W - right - 60;
            labels += `<line class="axis" x1="${x}" x2="${x}" y1="${y(0)}" y2="${y(0) + 5}"/><text class="tick" x="${nearEnd ? W - right : x}" y="${H - 8}"${nearEnd ? ' text-anchor="end"' : ''}>${label}</text>`;
        }
        lastMonth = month;
        // the whole column is the hover target, not just the bar
        hits += `<rect class="hit" data-night="${i}" x="${left + i * slot}" y="${top}" width="${slot}" height="${plotH}" tabindex="0"/>`;
    });
    return `<div class="report-chart">
        <div class="report-legend"><span><i class="swatch series-members"></i>Members</span><span><i class="swatch series-visitors"></i>Visitors</span></div>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Players per night, members and visitors. The figures are in the Every session table below.">${grid}${marks}${labels}${hits}</svg>
    </div>`;
}

function wireChart(nights) {
    const tip = $('#chart-tip');
    const show = (rect, evt) => {
        const n = nights[Number(rect.dataset.night)];
        // built with textContent: session names are whatever the club typed
        tip.textContent = '';
        const line = (text, cls) => { const el = document.createElement('div'); if (cls) el.className = cls; el.textContent = text; tip.appendChild(el); };
        line(`${formatDate(n.date)} - ${n.label}`, 'tip-title');
        line(`${n.players} players`, 'tip-value');
        line(`${n.members} members, ${n.visitors} visitors`);
        if (n.new_players) line(`${plural(n.new_players, 'new player')}`);
        tip.style.display = 'block';
        const box = rect.getBoundingClientRect();
        const x = evt && evt.clientX !== undefined ? evt.clientX : box.left + box.width / 2;
        tip.style.left = `${Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, x + 12))}px`;
        tip.style.top = `${window.scrollY + box.top + 8}px`;
    };
    const hide = () => { tip.style.display = 'none'; };
    document.querySelectorAll('#period-output .hit').forEach((rect) => {
        rect.addEventListener('pointermove', (e) => show(rect, e));
        rect.addEventListener('pointerleave', hide);
        rect.addEventListener('focus', () => show(rect));
        rect.addEventListener('blur', hide);
    });
}

function renderPeriod(r) {
    const out = $('#period-output');
    const t = r.totals;
    const range = r.from && r.to ? `${formatDate(r.from)} to ${formatDate(r.to)}` : 'No sessions';
    const title = `<h3 class="report-title">${esc(range)}${r.filter_label ? ` - ${esc(r.filter_label)}` : ''}</h3>`;
    if (!t.nights) {
        out.innerHTML = `${title}<p class="muted">There were no sessions with players in this period.</p>`;
        return;
    }
    const money$ = !!r.takings;
    const one = (n, word) => (n === 1 ? word : `${word}s`);
    const head = [[t.nights, one(t.nights, 'session')], [t.attendances, one(t.attendances, 'player visit')], [t.different_players, one(t.different_players, 'different player')], [t.average, 'average per session'],
        [t.new_players, one(t.new_players, 'new player')], [pct(t.retention_rate), 'of new players came back'], [pct(t.member_share), 'of visits were members'],
        [t.injuries, t.injuries === 1 ? 'injury' : 'injuries']];
    if (money$) head.push([money(t.takings_cents), 'takings']);

    const groupHead = (first) => [[first], ['Sessions', 'num'], ['Visits', 'num'], ['Average', 'num'], ['Range', 'num'], ['Players', 'num'], ['Members', 'num'], ['Visitors', 'num'], ['New', 'num'], ['Injuries', 'num'], ...(money$ ? [['Takings', 'num']] : [])];
    const groupRow = (g) => [esc(g.label), g.nights, g.attendances, g.average, g.fewest === g.most ? g.most : `${g.fewest}-${g.most}`, g.different_players, g.members, g.visitors, g.new_players, g.injuries, ...(money$ ? [money(g.takings_cents)] : [])];

    out.innerHTML = `
        ${title}
        ${tiles(head)}
        <h3>Players per night</h3>
        ${nightsChart(r.nights)}
        <div class="committee-grid report-grid">
            <div>
                <h3>Members and visitors</h3>
                ${table([[''], ['Visits', 'num'], ['Share', 'num'], ['Different players', 'num']], [
                    ['Members', t.members, pct(t.member_share), t.member_players],
                    ['Visitors', t.visitors, pct(t.member_share === null ? null : 100 - t.member_share), t.visitor_players],
                ], { foot: ['Total', t.attendances, '', t.different_players] })}
                <p class="muted report-note">A member is a player whose membership was Member on the night; a visitor is anyone else (guest or lapsed).</p>
            </div>
            <div>
                <h3>New players, and whether they came back</h3>
                ${t.new_players ? table([['After their first night'], ['New players', 'num'], ['Share', 'num']],
                    r.retention.map((b) => [esc(b.label), b.players, pct(Math.round((b.players / t.new_players) * 100))]),
                    { foot: ['Came back at least once', t.returned_after_first, pct(t.retention_rate)] })
                    : '<p class="muted">No players were ticked Visitor / New Member in this period.</p>'}
                <p class="muted report-note">A player is new only when <em>Visitor / New Member</em> was ticked at check-in. Nights are counted from the night they were ticked, to the end of the period.</p>
            </div>
        </div>
        <h3>Injuries (${r.injuries.length})</h3>
        ${r.injuries.length ? table([['Date'], ['Session'], ['Player'], ['What was noted']],
            r.injuries.map((i) => [esc(formatDate(i.date)), esc(i.label), esc(i.name), esc(i.note || '-')]), { id: 'period-injuries' })
            : '<p class="muted">No injuries were recorded in this period.</p>'}
        <h3>By day of the week</h3>
        ${table(groupHead('Day'), r.by_weekday.map(groupRow), { id: 'period-weekdays', foot: groupRow({ ...t, label: 'Whole period' }) })}
        <h3>By kind of session</h3>
        ${table(groupHead('Session'), r.by_kind.map(groupRow))}
        <h3>By month</h3>
        ${table(groupHead('Month'), r.by_month.map(groupRow), { foot: groupRow({ ...t, label: 'Whole period' }) })}
        ${r.by_year.length > 1 ? `<h3>By year</h3>${table(groupHead('Year'), r.by_year.map(groupRow))}` : ''}
        <p class="muted report-note">Range is the smallest and the biggest night. Players is how many different people came; Members and Visitors count visits.</p>
        ${money$ ? `<h3>Takings</h3>${takingsHtml(r.takings, 'Payments')}` : ''}
        <h3>Every session (${r.nights.length})</h3>
        <p class="muted report-note">Click a session to open that night's report above.</p>
        ${table(
            [['Date'], ['Session'], ['Players', 'num'], ['Members', 'num'], ['Visitors', 'num'], ['New', 'num'], ['Games', 'num'],
                ...(money$ ? [['Cash', 'num'], ['Card', 'num'], ['Vouchers', 'num'], ['Takings', 'num']] : [])],
            r.nights.map((n) => [esc(formatDate(n.date)), esc(n.label), n.players, n.members, n.visitors, n.new_players, n.games,
                ...(money$ ? [money(n.cash_cents), money(n.card_cents), n.voucher_players, money(n.takings_cents)] : [])]),
            { id: 'period-nights', rowAttrs: (i) => `data-session-id="${r.nights[i].session_id}"` }
        )}
        <h3>Every player (${r.players.length})</h3>
        ${table(
            [['Player'], ['Grade'], ['Type'], ['New'], ['Times came', 'num'], ['Games', 'num'], ['First came', 'num'], ['Last came', 'num'], ...(money$ ? [['Paid', 'num']] : [])],
            r.players.map((p) => [esc(p.name), skillTag(p.skill_level), esc(p.member_type), p.is_new ? '<span class="first-time-badge">New</span>' : '', p.sessions, p.games,
                esc(formatDate(p.first_came)), esc(formatDate(p.last_came)), ...(money$ ? [money(p.paid_cents)] : [])])
        )}
    `;
    wireChart(r.nights);
    out.querySelectorAll('#period-nights tr[data-session-id]').forEach((tr) => {
        tr.addEventListener('click', () => {
            $('#night-session').value = tr.dataset.sessionId;
            loadNight();
            $('#night-panel').scrollIntoView({ behavior: 'smooth' });
        });
    });
}

// ----------------------------------------------------------------- email

let recipients = { treasurer: [], list: [] };

function showRecipients() {
    const who = [
        recipients.treasurer.length ? `Treasurer: ${recipients.treasurer.join(', ')}` : 'No treasurer address yet',
        recipients.list.length ? `List: ${recipients.list.join(', ')}` : 'the list is empty',
    ].join(' - ');
    document.querySelectorAll('.report-email').forEach((box) => {
        box.querySelector('[data-who]').innerHTML = `${esc(who)}. <a href="/club.html#email">Change these in Settings &gt; Email</a>`;
        box.querySelector('[data-send="treasurer"]').disabled = !recipients.treasurer.length;
        box.querySelector('[data-send="list"]').disabled = !recipients.list.length;
    });
}

// target() returns { path, body } for the report on screen, or null if there isn't one.
function wireEmail(boxSel, target) {
    const box = $(boxSel);
    const result = box.querySelector('[data-result]');
    box.querySelectorAll('button[data-send]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const t = target();
            result.className = 'save-note';
            if (!t) { result.className = 'save-note error'; result.textContent = 'Show the report first.'; return; }
            const sendTo = btn.dataset.send;
            const body = { ...t.body, send_to: sendTo };
            if (sendTo === 'other') body.to = box.querySelector('.report-email-other').value.trim();
            const buttons = box.querySelectorAll('button[data-send]');
            buttons.forEach((b) => { b.dataset.was = b.disabled ? '1' : ''; b.disabled = true; });
            result.textContent = 'Sending...';
            try {
                const sent = await api(t.path, { method: 'POST', body: JSON.stringify(body) });
                result.textContent = `Sent to ${sent.sent_to.join(', ')}, with ${sent.attached} attached.`;
            } catch (err) {
                result.className = 'save-note error';
                result.textContent = err.message;
            } finally {
                buttons.forEach((b) => { b.disabled = b.dataset.was === '1'; });
            }
        });
    });
}

// ------------------------------------------------------------------ start

async function init() {
    try {
        const club = await api('/api/club-settings');
        $('#club-name').textContent = club.club_name;
        applyBranding(club);
        setDateFormat(club.date_format);
    } catch (err) { /* non-fatal */ }
    try {
        const [list, templates, who] = await Promise.all([api('/api/history/sessions'), api('/api/session-templates'), api('/api/reports/recipients')]);
        sessions = list;
        recipients = who;
        showRecipients();
        $('#night-session').innerHTML = sessions.map((s) => `<option value="${s.id}">${esc(formatDate(s.date))} - ${esc(s.label || 'Session')} (${plural(s.players_checked_in, 'player')})${s.status === 'open' ? ' - open now' : ''}</option>`).join('');
        const wanted = new URLSearchParams(window.location.search).get('session');
        if (wanted && sessions.some((s) => String(s.id) === wanted)) $('#night-session').value = wanted;
        $('#period-sessions').innerHTML = `<option value="">All sessions</option>${templates.map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join('')}${sessions.some((s) => !s.template_id) ? '<option value="adhoc">One-off sessions</option>' : ''}`;
        await loadNight();
    } catch (err) {
        showError(err.message);
    }

    $('#night-session').addEventListener('change', loadNight);
    $('#night-pdf').addEventListener('click', () => { if (nightId()) window.open(`/api/reports/session/${nightId()}/pdf`, '_blank'); });
    $('#night-download').addEventListener('click', () => { if (nightId()) window.location.href = `/api/reports/session/${nightId()}/pdf?download=1`; });
    wireEmail('#night-email', () => (nightId() ? { path: `/api/reports/session/${nightId()}/email`, body: {} } : null));

    $('#period-run').addEventListener('click', runPeriod);
    $('#period-presets').querySelectorAll('button[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const [from, to] = presetRange(btn.dataset.preset);
            $('#period-from').value = from ? isoDate(from) : '';
            $('#period-to').value = to ? isoDate(to) : '';
            runPeriod();
        });
    });
    // change a date and the buttons wait for the report to be shown again, so a file is never of something else
    ['#period-from', '#period-to', '#period-sessions'].forEach((sel) => $(sel).addEventListener('change', () => { periodQuery = null; setPeriodExports(false); }));
    $('#period-pdf').addEventListener('click', () => { if (periodQuery) window.open(`/api/reports/period/pdf?${periodQuery.toString()}`, '_blank'); });
    $('#period-download').addEventListener('click', () => {
        if (!periodQuery) return;
        const params = new URLSearchParams(periodQuery); params.set('download', '1');
        window.location.href = `/api/reports/period/pdf?${params.toString()}`;
    });
    $('#period-csv').addEventListener('click', () => { if (periodQuery) window.location.href = `/api/reports/period/csv?${periodQuery.toString()}`; });
    wireEmail('#period-email', () => (periodQuery
        ? { path: '/api/reports/period/email', body: { from: periodQuery.get('from') || '', to_date: periodQuery.get('to') || '', sessions: periodQuery.get('sessions') || '' } }
        : null));

    // a year to date is the natural first look
    const [from, to] = presetRange('last-12');
    $('#period-from').value = isoDate(from);
    $('#period-to').value = isoDate(to);
    runPeriod();

    subscribeToEvents((msg) => {
        if (msg.type === 'club_settings') api('/api/reports/recipients').then((who) => { recipients = who; showRecipients(); }).catch(() => {});
    });
}

init();
