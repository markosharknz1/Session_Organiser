// Tests for the bulk membership CSV (lib/membershipCsv.js) - no DB, no server.
// Run with: node lib/membershipCsv.test.js
const assert = require('assert');
const { memberType, readMembershipCsv, planMembershipUpdate, membershipCsv } = require('./membershipCsv');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}`);
        console.log(`        ${err.message}`);
    }
}

const PLAYERS = [
    { id: 1, first_name: 'Alex', last_name: 'Nguyen', membership_status: 'guest' },
    { id: 2, first_name: 'Bailey', last_name: 'Smith', membership_status: 'active' },
    { id: 3, first_name: 'Casey', last_name: 'Patel', membership_status: 'lapsed' },
    { id: 4, first_name: 'Sam', last_name: 'Lee', membership_status: 'guest' },
    { id: 5, first_name: 'Sam', last_name: 'Lee', membership_status: 'guest' },
    { id: 6, first_name: 'Mary Anne', last_name: "O'Brien", membership_status: 'guest' },
];
const plan = (csv) => planMembershipUpdate(readMembershipCsv(csv).rows, PLAYERS);

console.log('\n=== membership CSV ===');

test('the words for each member type', () => {
    assert.deepStrictEqual(['Member', 'MEMBER', ' active ', 'Active member', 'financial'].map(memberType), ['active', 'active', 'active', 'active', 'active']);
    assert.deepStrictEqual(['Guest', 'visitor', 'Non-member', 'non_member', 'casual'].map(memberType), ['guest', 'guest', 'guest', 'guest', 'guest']);
    assert.deepStrictEqual(['Lapsed', 'expired'].map(memberType), ['lapsed', 'lapsed']);
    assert.deepStrictEqual(['', 'maybe', 'life'].map(memberType), [null, null, null]);
});

test('a simple Name, Member type file: guests become members', () => {
    const p = plan('Name,Member type\r\nAlex Nguyen,Member\r\nBailey Smith,Member\r\n');
    assert.deepStrictEqual(p.to_update, [{ row: 1, name: 'Alex Nguyen', player_id: 1, from: 'guest', to: 'active' }]);
    assert.deepStrictEqual(p.unchanged, [{ row: 2, name: 'Bailey Smith', status: 'active' }]);
    assert.deepStrictEqual([p.not_found, p.ambiguous, p.problems], [[], [], []]);
});

test('headings are matched loosely, and a file saved from Excel (BOM) reads the same', () => {
    const p = plan('﻿NAME , member_type\nalex   nguyen , GUEST\ncasey patel,member\n');
    assert.deepStrictEqual(p.unchanged.map((u) => u.name), ['Alex Nguyen']);
    assert.deepStrictEqual(p.to_update, [{ row: 2, name: 'Casey Patel', player_id: 3, from: 'lapsed', to: 'active' }]);
});

test('"Surname, First" and separate first / last name columns both work', () => {
    const a = plan('Name,Member type\n"Nguyen, Alex",Member\n');
    assert.strictEqual(a.to_update[0].player_id, 1);
    const b = plan('First name,Last name,Status\nAlex,Nguyen,Member\nMary Anne,O\'Brien,Member\n');
    assert.deepStrictEqual(b.to_update.map((u) => u.player_id), [1, 6]);
});

test('names it cannot place are reported, never guessed and never created', () => {
    const p = plan('Name,Member type\nJordan Nobody,Member\nSam Lee,Member\nNguyen Alex,Member\n');
    assert.deepStrictEqual(p.not_found, [{ row: 1, name: 'Jordan Nobody' }, { row: 3, name: 'Nguyen Alex' }]);
    assert.deepStrictEqual(p.ambiguous, [{ row: 2, name: 'Sam Lee', count: 2 }]);
    assert.deepStrictEqual(p.to_update, []);
});

test('a missing or unknown member type changes nothing for that row', () => {
    const p = plan('Name,Member type\nAlex Nguyen,\nBailey Smith,Life\n,Member\n,\nCasey Patel,Guest\n');
    assert.deepStrictEqual(p.problems, [
        { row: 1, name: 'Alex Nguyen', reason: 'no member type' },
        { row: 2, name: 'Bailey Smith', reason: '"Life" is not Member, Guest or Lapsed' },
        { row: 3, name: '', reason: 'no name' },
    ]);
    assert.deepStrictEqual(p.to_update.map((u) => [u.name, u.to]), [['Casey Patel', 'guest']]);
});

test('the same player twice: agreeing rows count once, disagreeing rows are not applied', () => {
    const same = plan('Name,Member type\nAlex Nguyen,Member\nalex nguyen,Active\n');
    assert.deepStrictEqual(same.to_update.map((u) => u.row), [1]);
    assert.deepStrictEqual(same.problems, []);
    const differ = plan('Name,Member type\nAlex Nguyen,Member\nAlex Nguyen,Guest\n');
    assert.deepStrictEqual(differ.to_update, []);
    assert.deepStrictEqual(differ.problems.map((x) => [x.row, x.reason]), [[1, 'listed more than once with different member types'], [2, 'listed more than once with different member types']]);
});

test('a file without the two columns is refused with what it needs', () => {
    assert.match(readMembershipCsv('').error, /no rows/);
    assert.match(readMembershipCsv('Name,Member type\n').error, /no rows/);
    assert.match(readMembershipCsv('Email,Member type\na@b.c,Member\n').error, /"Name" column/);
    assert.match(readMembershipCsv('Name,Grade\nAlex Nguyen,B\n').error, /"Member type" column/);
    assert.match(readMembershipCsv('first_name,Member type\nAlex,Member\n').error, /"Name" column/);
});

test('the downloaded list is in first-name order and loads straight back in as no change', () => {
    const csv = membershipCsv([...PLAYERS.slice(0, 3), { id: 7, first_name: 'Zed', last_name: 'Quote, "Q"', membership_status: 'active' }].reverse());
    assert.strictEqual(csv, 'Name,Member type\r\nAlex Nguyen,Guest\r\nBailey Smith,Member\r\nCasey Patel,Lapsed\r\n"Zed Quote, ""Q""",Member\r\n');
    const back = planMembershipUpdate(readMembershipCsv(membershipCsv(PLAYERS.slice(0, 3))).rows, PLAYERS);
    assert.strictEqual(back.unchanged.length, 3);
    assert.deepStrictEqual([back.to_update, back.not_found, back.ambiguous, back.problems], [[], [], [], []]);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
