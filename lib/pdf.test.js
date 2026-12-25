// The PDF writer (lib/pdf.js): text measuring, the WinAnsi encoding, and
// that what it writes is a well-formed PDF file. Run: node lib/pdf.test.js
const assert = require('assert');
const zlib = require('zlib');
const { PdfDocument, encode, textWidth, fitText, wrapText } = require('./pdf');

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
        console.log(`        ${err.stack || err.message}`);
    }
}

// Every object in the file, by number: { 3: Buffer, ... } - read the way a
// PDF reader does it, from the cross-reference table at the end.
function objectsOf(pdf) {
    const text = pdf.toString('latin1');
    const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)[1]);
    const table = text.slice(startxref).split('\n');
    assert.strictEqual(table[0], 'xref');
    const count = Number(table[1].split(' ')[1]);
    const objects = {};
    for (let n = 1; n < count; n++) {
        const offset = Number(table[2 + n].slice(0, 10));
        const head = `${n} 0 obj\n`;
        assert.strictEqual(text.slice(offset, offset + head.length), head, `object ${n} is where the table says`);
        const end = text.indexOf('\nendobj\n', offset);
        objects[n] = pdf.subarray(offset + head.length, end);
    }
    return { objects, count, trailer: text.slice(text.indexOf('trailer', startxref)) };
}

function pageText(object) {
    const s = object.toString('latin1');
    const at = s.indexOf('stream\n') + 7;
    const length = Number(/\/Length (\d+)/.exec(s)[1]);
    return zlib.inflateSync(object.subarray(at, at + length)).toString('latin1');
}

const hex = (s) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();

console.log('\n=== pdf ===');

test('text is measured from the Helvetica metrics', () => {
    // H 722 + e 556 + l 222 + l 222 + o 556 = 2278 thousandths
    assert.strictEqual(Math.round(textWidth('Hello', 10) * 100) / 100, 22.78);
    assert.ok(textWidth('Hello', 10, true) > textWidth('Hello', 10), 'bold is wider');
    assert.strictEqual(textWidth('', 10), 0);
    assert.strictEqual(textWidth('é', 10), textWidth('e', 10), 'an accented letter is as wide as the letter');
});

test('text outside the built-in encoding is reduced to plain letters, not lost', () => {
    const str = (bytes) => Buffer.from(bytes).toString('latin1');
    assert.strictEqual(str(encode('Zoë Müller')), 'Zo\xEB M\xFCller', 'Latin-1 goes through as it is');
    // ễ, ị and Đ have no slot and lose their marks; à has one and keeps it
    assert.strictEqual(str(encode('Nguyễn Thị Đào')), 'Nguyen Thi D\xE0o');
    assert.strictEqual(str(encode('Łukasz')), 'Lukasz');
    assert.strictEqual(str(encode('$5 – “ok”')), '$5 \x96 \x93ok\x94', 'dashes and curly quotes have their own slots');
    assert.strictEqual(str(encode('李 Wei')), '? Wei');
    assert.strictEqual(str(encode('a\tb\nc')), 'a b c');
});

test('long text is cut to fit, or wrapped at spaces', () => {
    const cut = fitText('Bartholomew Featherstonehaugh', 60, 9);
    assert.ok(cut.endsWith('...') && textWidth(cut, 9) <= 60, cut);
    assert.strictEqual(fitText('Ann', 60, 9), 'Ann');
    const lines = wrapText('one two three four five six seven eight nine ten', 70, 10);
    assert.ok(lines.length > 1 && lines.every((l) => textWidth(l, 10) <= 70), lines.join('|'));
    assert.strictEqual(lines.join(' '), 'one two three four five six seven eight nine ten');
    assert.deepStrictEqual(wrapText('a\nb', 100, 10), ['a', 'b']);
    assert.ok(wrapText('Supercalifragilisticexpialidocious', 40, 10).every((l) => textWidth(l, 10) <= 40), 'a word longer than the line is broken');
});

test('the file is a well-formed PDF: header, objects where the table says, trailer', () => {
    const doc = new PdfDocument({ title: 'Test report' });
    doc.addPage();
    doc.text('Hello', 40, 50, { size: 12, bold: true });
    doc.line(40, 60, 200, 60);
    doc.rect(40, 70, 100, 20, { fill: '#2563eb' });
    doc.addPage();
    doc.text('Page two', 40, 50);
    const pdf = doc.toBuffer();
    assert.strictEqual(pdf.subarray(0, 9).toString('latin1'), '%PDF-1.4\n');
    const { objects, trailer } = objectsOf(pdf);
    assert.match(trailer, /\/Root 1 0 R/);
    assert.match(objects[1].toString('latin1'), /\/Type \/Catalog \/Pages 2 0 R/);
    const pages = objects[2].toString('latin1');
    assert.match(pages, /\/Count 2/);
    const kids = /\/Kids \[([^\]]+)\]/.exec(pages)[1].trim().split(' 0 R').map((s) => s.trim()).filter(Boolean).map(Number);
    assert.strictEqual(kids.length, 2);
    const firstPage = objects[kids[0]].toString('latin1');
    assert.match(firstPage, /\/MediaBox \[0 0 595\.28 841\.89\]/);
    const content = pageText(objects[Number(/\/Contents (\d+) 0 R/.exec(firstPage)[1])]);
    assert.ok(content.includes(`/F2 12 Tf`) && content.includes(`<${hex('Hello')}> Tj`), content);
    // 50pt from the top of an 841.89pt page
    assert.ok(content.includes('1 0 0 1 40 791.89 Tm'), content);
    assert.ok(content.includes('40 781.89 m 200 781.89 l S'), 'the line');
    assert.ok(content.includes('40 751.89 100 20 re f'), 'the filled box, measured from its top-left corner');
    const second = pageText(objects[Number(/\/Contents (\d+) 0 R/.exec(objects[kids[1]].toString('latin1'))[1])]);
    assert.ok(second.includes(`<${hex('Page two')}> Tj`));
});

test('text is placed left, right or centred; an earlier page can be drawn on', () => {
    const doc = new PdfDocument();
    doc.addPage();
    doc.addPage();
    doc.onPage(1, () => doc.text('Page 1 of 2', 500, 800, { size: 10, align: 'right' }));
    doc.text('mid', 300, 100, { size: 10, align: 'center' });
    const { objects } = objectsOf(doc.toBuffer());
    const kids = /\/Kids \[([^\]]+)\]/.exec(objects[2].toString('latin1'))[1].trim().split(' 0 R').map((s) => s.trim()).filter(Boolean).map(Number);
    const content = (n) => pageText(objects[Number(/\/Contents (\d+) 0 R/.exec(objects[kids[n]].toString('latin1'))[1])]);
    const right = 500 - textWidth('Page 1 of 2', 10);
    assert.ok(content(0).includes(`1 0 0 1 ${String(Number(right.toFixed(2)))} 41.89 Tm`), content(0));
    assert.ok(!content(1).includes(hex('Page 1 of 2')), 'only on the page asked for');
    const centre = 300 - textWidth('mid', 10) / 2;
    assert.ok(content(1).includes(`1 0 0 1 ${String(Number(centre.toFixed(2)))} 741.89 Tm`), content(1));
});

test('a document with nothing drawn is still one blank page', () => {
    const { objects } = objectsOf(new PdfDocument({ title: 'Empty' }).toBuffer());
    assert.match(objects[2].toString('latin1'), /\/Count 1/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
