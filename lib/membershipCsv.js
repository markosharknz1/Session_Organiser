// Membership status in bulk, for the turn of a membership year: a simple
// two-column CSV (Name, Member type) that sets existing players to Member,
// Guest or Lapsed, and the same list written out so the club has something
// to edit. Pure functions - no DB, no Express - like lib/csvImport.js.
//
// It only ever changes the membership status of players who are already in
// the database, matched by name. It never creates a player (that is Import
// players' job) and never touches anything else on the record.
const { parseCsv } = require('./csvImport');

// What the club calls each status, and the words a file may use for it.
const TYPE_LABELS = { active: 'Member', guest: 'Guest', lapsed: 'Lapsed' };
const TYPE_WORDS = {
    member: 'active', active: 'active', 'active member': 'active', financial: 'active', 'financial member': 'active',
    guest: 'guest', visitor: 'guest', casual: 'guest', 'non member': 'guest', nonmember: 'guest',
    lapsed: 'lapsed', 'lapsed member': 'lapsed', expired: 'lapsed',
};

// Column headings are matched loosely: "Member type", "member_type" and
// "MEMBER TYPE" are all the same heading.
const headingKey = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const NAME_HEADINGS = ['name', 'full_name', 'player', 'player_name'];
const FIRST_HEADINGS = ['first_name', 'first', 'firstname', 'given_name'];
const LAST_HEADINGS = ['last_name', 'last', 'lastname', 'surname', 'family_name'];
const TYPE_HEADINGS = ['member_type', 'membership_type', 'membership', 'membership_status', 'member_status', 'status', 'type', 'member'];

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const nameKey = (s) => squash(s).toLowerCase();

function memberType(word) {
    return TYPE_WORDS[squash(word).toLowerCase().replace(/[-_]+/g, ' ')] || null;
}

// The rows of the file as { row, name, type_text }, or an error the club
// can act on. row is the data row number (the heading line is not counted),
// the same numbering Import players uses.
function readMembershipCsv(csvText) {
    const raw = parseCsv(String(csvText || ''));
    if (!raw.length) return { error: 'The file has no rows under its heading line.' };

    const pick = (obj, headings) => {
        for (const [k, v] of Object.entries(obj)) if (headings.includes(headingKey(k))) return v;
        return undefined;
    };
    const first = raw[0];
    const hasName = pick(first, NAME_HEADINGS) !== undefined;
    const hasFirstLast = pick(first, FIRST_HEADINGS) !== undefined && pick(first, LAST_HEADINGS) !== undefined;
    if (!hasName && !hasFirstLast) return { error: 'The file needs a "Name" column (or "First name" and "Last name") in its first line.' };
    if (pick(first, TYPE_HEADINGS) === undefined) return { error: 'The file needs a "Member type" column in its first line.' };

    const rows = [];
    raw.forEach((r, i) => {
        if (Object.values(r).every((v) => !squash(v))) return; // a blank line
        let name;
        if (hasName) {
            name = squash(pick(r, NAME_HEADINGS));
            // "Smith, Jane" is the same person as "Jane Smith"
            const comma = name.split(',');
            if (comma.length === 2 && squash(comma[0]) && squash(comma[1])) name = `${squash(comma[1])} ${squash(comma[0])}`;
        } else {
            name = squash(`${pick(r, FIRST_HEADINGS) || ''} ${pick(r, LAST_HEADINGS) || ''}`);
        }
        rows.push({ row: i + 1, name, type_text: squash(pick(r, TYPE_HEADINGS)) });
    });
    if (!rows.length) return { error: 'The file has no rows under its heading line.' };
    return { rows };
}

// Sorts every row of the file into what will happen to it:
//   to_update  - one player of that name, and their status will change
//   unchanged  - one player of that name, already that status
//   not_found  - nobody in the database has that name
//   ambiguous  - more than one player has that name; it won't guess
//   problems   - no name, no member type, a word it doesn't know, or the
//                same player listed twice with different types
// players: [{ id, first_name, last_name, membership_status }]
function planMembershipUpdate(rows, players) {
    const byName = new Map();
    for (const p of players) {
        const key = nameKey(`${p.first_name} ${p.last_name}`);
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(p);
    }

    const plan = { to_update: [], unchanged: [], not_found: [], ambiguous: [], problems: [] };
    const matched = []; // { row, name, player, to }
    for (const r of rows) {
        if (!r.name) { plan.problems.push({ row: r.row, name: '', reason: 'no name' }); continue; }
        if (!r.type_text) { plan.problems.push({ row: r.row, name: r.name, reason: 'no member type' }); continue; }
        const to = memberType(r.type_text);
        if (!to) { plan.problems.push({ row: r.row, name: r.name, reason: `"${r.type_text}" is not Member, Guest or Lapsed` }); continue; }
        const found = byName.get(nameKey(r.name)) || [];
        if (!found.length) { plan.not_found.push({ row: r.row, name: r.name }); continue; }
        if (found.length > 1) { plan.ambiguous.push({ row: r.row, name: r.name, count: found.length }); continue; }
        matched.push({ row: r.row, name: r.name, player: found[0], to });
    }

    // The same player twice: harmless if both rows agree (the first is
    // used), a problem if they don't - neither row is applied.
    const wanted = new Map();
    for (const m of matched) {
        if (!wanted.has(m.player.id)) wanted.set(m.player.id, new Set());
        wanted.get(m.player.id).add(m.to);
    }
    const done = new Set();
    for (const m of matched) {
        const name = `${m.player.first_name} ${m.player.last_name}`;
        if (wanted.get(m.player.id).size > 1) {
            plan.problems.push({ row: m.row, name, reason: 'listed more than once with different member types' });
            continue;
        }
        if (done.has(m.player.id)) continue;
        done.add(m.player.id);
        if (m.player.membership_status === m.to) plan.unchanged.push({ row: m.row, name, status: m.to });
        else plan.to_update.push({ row: m.row, name, player_id: m.player.id, from: m.player.membership_status, to: m.to });
    }
    return plan;
}

function csvCell(v) {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Every player as "Name,Member type" in first-name order: the list to edit
// and load back in.
function membershipCsv(players) {
    const sorted = players.slice().sort((a, b) =>
        nameKey(a.first_name).localeCompare(nameKey(b.first_name)) || nameKey(a.last_name).localeCompare(nameKey(b.last_name)));
    const lines = ['Name,Member type'];
    for (const p of sorted) lines.push(`${csvCell(squash(`${p.first_name} ${p.last_name}`))},${TYPE_LABELS[p.membership_status] || p.membership_status}`);
    return `${lines.join('\r\n')}\r\n`;
}

module.exports = { TYPE_LABELS, memberType, readMembershipCsv, planMembershipUpdate, membershipCsv };
