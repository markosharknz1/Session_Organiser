// A small PDF writer: text in Helvetica / Helvetica-Bold, lines and filled
// rectangles, on A4 pages. Enough for the club's reports (lib/reportPdf.js)
// and nothing more - no images, no embedded fonts, so there is no new
// dependency and nothing but Node's own zlib behind it.
//
// Coordinates are in points from the TOP-left of the page (PDF's own origin
// is bottom-left; the flip happens here). Colours are '#rrggbb'.
//
// Text is written in the PDF's built-in WinAnsi encoding (Western European).
// A character it has no slot for is reduced to its plain letter where it has
// one ("Nguyễn" prints as "Nguyen"), and to "?" otherwise.
const zlib = require('zlib');

const A4 = { width: 595.28, height: 841.89 };

// Advance widths (1/1000 em) for characters 32..126, from the Helvetica and
// Helvetica-Bold font metrics every PDF reader carries.
const WIDTHS = {
    regular: [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
        1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
        333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
        556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
    bold: [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
        975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
        333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
        611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584],
};

// Windows-1252's 0x80-0x9F block: the typographic characters WinAnsi adds
// to Latin-1. [code point, byte, regular width, bold width]
const CP1252_EXTRA = [
    [0x20AC, 0x80, 556, 556], [0x201A, 0x82, 222, 278], [0x0192, 0x83, 556, 556], [0x201E, 0x84, 333, 500],
    [0x2026, 0x85, 1000, 1000], [0x2020, 0x86, 556, 556], [0x2021, 0x87, 556, 556], [0x02C6, 0x88, 333, 333],
    [0x2030, 0x89, 1000, 1000], [0x0160, 0x8A, 667, 667], [0x2039, 0x8B, 333, 333], [0x0152, 0x8C, 1000, 1000],
    [0x017D, 0x8E, 611, 611], [0x2018, 0x91, 222, 278], [0x2019, 0x92, 222, 278], [0x201C, 0x93, 333, 500],
    [0x201D, 0x94, 333, 500], [0x2022, 0x95, 350, 350], [0x2013, 0x96, 556, 556], [0x2014, 0x97, 1000, 1000],
    [0x02DC, 0x98, 333, 333], [0x2122, 0x99, 1000, 1000], [0x0161, 0x9A, 500, 556], [0x203A, 0x9B, 333, 333],
    [0x0153, 0x9C, 944, 944], [0x017E, 0x9E, 500, 500], [0x0178, 0x9F, 667, 667],
];
const EXTRA_BYTE = new Map(CP1252_EXTRA.map(([cp, byte]) => [cp, byte]));
const EXTRA_WIDTH = new Map(CP1252_EXTRA.map(([, byte, regular, bold]) => [byte, { regular, bold }]));
// Latin-1 characters that are not simply an accented letter.
const LATIN1_WIDTH = new Map([
    [0xA0, [278, 278]], [0xA3, [556, 556]], [0xA9, [737, 737]], [0xAE, [737, 737]], [0xB0, [400, 400]],
    [0xBD, [834, 834]], [0xC6, [1000, 1000]], [0xD7, [584, 584]], [0xD8, [778, 778]], [0xDF, [611, 611]],
    [0xE6, [889, 889]], [0xF7, [584, 584]], [0xF8, [611, 611]],
]);
// Letters with a stroke rather than an accent, which Unicode does not
// decompose.
const PLAIN = new Map([['đ', 'd'], ['Đ', 'D'], ['ł', 'l'], ['Ł', 'L'], ['ı', 'i'], ['ø', 'o'], ['Ø', 'O']]);

function byteFor(cp) {
    if (cp >= 0x20 && cp <= 0x7E) return cp;
    if (cp >= 0xA0 && cp <= 0xFF) return cp;
    if (EXTRA_BYTE.has(cp)) return EXTRA_BYTE.get(cp);
    return null;
}

// A string as WinAnsi bytes (an array of numbers 32..255).
function encode(text) {
    const out = [];
    for (const ch of String(text ?? '').replace(/[\t\r\n]+/g, ' ')) {
        const direct = byteFor(ch.codePointAt(0));
        if (direct !== null) { out.push(direct); continue; }
        // not in the encoding: try the letter without its accents
        const plain = PLAIN.get(ch) || ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        let any = false;
        for (const p of plain) {
            const b = byteFor(p.codePointAt(0));
            if (b !== null) { out.push(b); any = true; }
        }
        if (!any) out.push(0x3F); // ?
    }
    return out;
}

function byteWidth(byte, bold) {
    if (byte >= 0x20 && byte <= 0x7E) return (bold ? WIDTHS.bold : WIDTHS.regular)[byte - 0x20];
    if (EXTRA_WIDTH.has(byte)) return EXTRA_WIDTH.get(byte)[bold ? 'bold' : 'regular'];
    if (LATIN1_WIDTH.has(byte)) return LATIN1_WIDTH.get(byte)[bold ? 1 : 0];
    if (byte >= 0xC0) {
        // an accented letter is as wide as the letter
        const base = String.fromCharCode(byte).normalize('NFD').codePointAt(0);
        if (base >= 0x20 && base <= 0x7E) return (bold ? WIDTHS.bold : WIDTHS.regular)[base - 0x20];
    }
    return 556;
}

// Width in points of text set at `size`.
function textWidth(text, size, bold = false) {
    let units = 0;
    for (const b of encode(text)) units += byteWidth(b, bold);
    return (units * size) / 1000;
}

// The text, cut short with "..." if it is wider than maxWidth.
function fitText(text, maxWidth, size, bold = false) {
    const s = String(text ?? '');
    if (textWidth(s, size, bold) <= maxWidth) return s;
    const dots = '...';
    let cut = s;
    while (cut.length > 0 && textWidth(cut.trimEnd() + dots, size, bold) > maxWidth) cut = cut.slice(0, -1);
    return cut.trimEnd() + dots;
}

// The text broken into lines no wider than maxWidth, at spaces. A single
// word wider than the line is cut rather than left to run off the page.
function wrapText(text, maxWidth, size, bold = false) {
    const lines = [];
    for (const paragraph of String(text ?? '').split(/\r?\n/)) {
        let line = '';
        for (const word of paragraph.split(/\s+/).filter(Boolean)) {
            const next = line ? `${line} ${word}` : word;
            if (textWidth(next, size, bold) <= maxWidth) { line = next; continue; }
            if (line) lines.push(line);
            line = word;
            while (textWidth(line, size, bold) > maxWidth && line.length > 1) {
                let n = line.length - 1;
                while (n > 1 && textWidth(line.slice(0, n), size, bold) > maxWidth) n--;
                lines.push(line.slice(0, n));
                line = line.slice(n);
            }
        }
        lines.push(line);
    }
    return lines;
}

const num = (n) => {
    const s = Number(n).toFixed(2);
    return s.replace(/\.?0+$/, '') || '0';
};

function rgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return '0 0 0';
    return [m[1], m[2], m[3]].map((h) => num(parseInt(h, 16) / 255)).join(' ');
}

// A text string for the document's own details (title), as UTF-16.
function metaString(text) {
    const buf = Buffer.from(`\ufeff${String(text ?? '')}`, 'utf16le').swap16();
    return `<${buf.toString('hex').toUpperCase()}>`;
}

class PdfDocument {
    constructor({ title = '', size = A4 } = {}) {
        this.title = title;
        this.width = size.width;
        this.height = size.height;
        this.pages = [];
    }

    // Starts a new page and returns its number (1-based).
    addPage() {
        this.pages.push([]);
        return this.pages.length;
    }

    get pageCount() { return this.pages.length; }

    // Draw onto an earlier page (the footer "Page 2 of 5" needs this).
    onPage(number, draw) {
        const current = this.target;
        this.target = this.pages[number - 1];
        try { draw(); } finally { this.target = current; }
    }

    ops() {
        if (!this.pages.length) this.addPage();
        return this.target || this.pages[this.pages.length - 1];
    }

    // y is the text's baseline. align: 'left' (x is the left edge),
    // 'right' (x is the right edge) or 'center'.
    text(text, x, y, { size = 10, bold = false, color = '#000000', align = 'left' } = {}) {
        const bytes = encode(text);
        if (!bytes.length) return;
        const width = textWidth(text, size, bold);
        const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
        const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        this.ops().push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(color)} rg 1 0 0 1 ${num(left)} ${num(this.height - y)} Tm <${hex}> Tj ET`);
    }

    line(x1, y1, x2, y2, { width = 0.5, color = '#000000' } = {}) {
        this.ops().push(`${num(width)} w ${rgb(color)} RG ${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S`);
    }

    // x, y is the top-left corner.
    rect(x, y, w, h, { fill = null, stroke = null, width = 0.5 } = {}) {
        const box = `${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re`;
        if (fill) this.ops().push(`${rgb(fill)} rg ${box} f`);
        if (stroke) this.ops().push(`${num(width)} w ${rgb(stroke)} RG ${box} S`);
    }

    toBuffer() {
        if (!this.pages.length) this.addPage();
        const bodies = [];
        const add = (body) => { bodies.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1')); return bodies.length; };
        add(''); // 1: catalog, filled in below
        add(''); // 2: page tree
        const regular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
        const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
        const kids = [];
        for (const ops of this.pages) {
            const stream = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
            const content = add(Buffer.concat([
                Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
                stream,
                Buffer.from('\nendstream', 'latin1'),
            ]));
            kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
        }
        bodies[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
        bodies[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`, 'latin1');
        const info = add(`<< /Title ${metaString(this.title)} /Producer ${metaString('Game Scheduler')} >>`);

        const parts = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
        const offsets = [];
        let at = parts[0].length;
        bodies.forEach((body, i) => {
            const obj = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), body, Buffer.from('\nendobj\n', 'latin1')]);
            offsets.push(at);
            parts.push(obj);
            at += obj.length;
        });
        const xref = [`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`];
        for (const o of offsets) xref.push(`${String(o).padStart(10, '0')} 00000 n \n`);
        xref.push(`trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`);
        parts.push(Buffer.from(xref.join(''), 'latin1'));
        return Buffer.concat(parts);
    }
}

module.exports = { PdfDocument, A4, encode, textWidth, fitText, wrapText };
