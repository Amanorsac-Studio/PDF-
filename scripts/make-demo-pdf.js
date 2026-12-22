// Builds the polished sample document used in marketing screenshots.
//   node scripts/make-demo-pdf.js [out.pdf]
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const fs = require('fs');

const OUT = process.argv[2] || 'marketing/sample-agreement.pdf';

const INK = rgb(0.11, 0.12, 0.16);
const MUTED = rgb(0.42, 0.44, 0.5);
const RULE = rgb(0.87, 0.88, 0.91);
const ACCENT = rgb(0.29, 0.24, 0.68);
const WASH = rgb(0.96, 0.96, 0.99);

const W = 612, H = 792, M = 64;

(async () => {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const text = (p, s, x, y, size, font = reg, color = INK) =>
    p.drawText(s, { x, y, size, font, color });

  // Greedy wrap; returns the y position after the final line.
  const para = (p, s, x, y, size, width, leading = 1.45, font = reg, color = MUTED) => {
    const words = s.split(' ');
    let line = '';
    for (const w of words) {
      const attempt = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(attempt, size) > width && line) {
        text(p, line, x, y, size, font, color);
        y -= size * leading;
        line = w;
      } else line = attempt;
    }
    if (line) { text(p, line, x, y, size, font, color); y -= size * leading; }
    return y;
  };

  const footer = (p, n) => {
    p.drawLine({ start: { x: M, y: 58 }, end: { x: W - M, y: 58 }, thickness: 0.75, color: RULE });
    text(p, 'Northwind Consulting Group', M, 42, 8, reg, MUTED);
    const label = `Page ${n} of 4`;
    text(p, label, W - M - reg.widthOfTextAtSize(label, 8), 42, 8, reg, MUTED);
  };

  const heading = (p, kicker, title, y) => {
    text(p, kicker, M, y, 9, bold, ACCENT);
    text(p, title, M, y - 30, 24, bold, INK);
    p.drawLine({ start: { x: M, y: y - 44 }, end: { x: W - M, y: y - 44 }, thickness: 0.75, color: RULE });
    return y - 76;
  };

  // ---------- Page 1 — cover ----------
  const p1 = doc.addPage([W, H]);
  p1.drawRectangle({ x: 0, y: H - 10, width: W, height: 10, color: ACCENT });
  text(p1, 'NORTHWIND CONSULTING GROUP', M, H - 76, 9, bold, ACCENT);
  text(p1, 'Service', M, H - 170, 52, bold, INK);
  text(p1, 'Agreement', M, H - 226, 52, bold, INK);
  p1.drawRectangle({ x: M, y: H - 262, width: 72, height: 4, color: ACCENT });

  let y = H - 300;
  y = para(p1,
    'This agreement sets out the terms under which Northwind Consulting Group will provide advisory and implementation services to the Client named below.',
    M, y, 11.5, W - M * 2 - 90);

  p1.drawRectangle({ x: M, y: 200, width: W - M * 2, height: 148, color: WASH });
  const col = (label, value, x, yy) => {
    text(p1, label.toUpperCase(), x, yy, 8, bold, MUTED);
    text(p1, value, x, yy - 20, 13, bold, INK);
  };
  col('Client', 'Meridian Health Partners', M + 26, 312);
  col('Agreement no.', 'NCG-2026-0418', M + 26, 254);
  col('Effective date', 'April 18, 2026', M + 280, 312);
  col('Term', '12 months', M + 280, 254);
  footer(p1, 1);

  // ---------- Page 2 — scope ----------
  const p2 = doc.addPage([W, H]);
  y = heading(p2, 'SECTION ONE', 'Scope of Work', H - 90);

  const items = [
    ['1.1  Discovery and assessment',
     'Review current operations, systems, and reporting. Deliver a written assessment with prioritised recommendations within thirty days of the effective date.'],
    ['1.2  Implementation support',
     'Provide hands-on support for the agreed workstreams, including process design, vendor evaluation, and staff enablement sessions.'],
    ['1.3  Reporting',
     'Deliver a monthly progress report and hold a review call with the Client sponsor. Reports are provided in PDF and remain the property of the Client.'],
    ['1.4  Change control',
     'Any change to scope, timeline, or fees must be agreed in writing by both parties before the affected work begins.']
  ];
  for (const [t, b] of items) {
    text(p2, t, M, y, 12, bold, INK);
    y = para(p2, b, M, y - 19, 10.5, W - M * 2) - 16;
  }
  footer(p2, 2);

  // ---------- Page 3 — fees ----------
  const p3 = doc.addPage([W, H]);
  y = heading(p3, 'SECTION TWO', 'Payment Schedule', H - 90);

  const rows = [
    ['Discovery and assessment', 'On signature', '$18,000'],
    ['Implementation — phase one', 'May 30, 2026', '$42,500'],
    ['Implementation — phase two', 'Aug 29, 2026', '$42,500'],
    ['Reporting and handover', 'On completion', '$12,000']
  ];
  const colX = [M, M + 250, W - M];

  p3.drawRectangle({ x: M, y: y - 6, width: W - M * 2, height: 26, color: WASH });
  text(p3, 'MILESTONE', colX[0] + 10, y + 2, 8, bold, MUTED);
  text(p3, 'DUE', colX[1], y + 2, 8, bold, MUTED);
  const dueLbl = 'AMOUNT';
  text(p3, dueLbl, colX[2] - 10 - bold.widthOfTextAtSize(dueLbl, 8), y + 2, 8, bold, MUTED);
  y -= 30;

  for (const [name, due, amt] of rows) {
    text(p3, name, colX[0] + 10, y, 11, reg, INK);
    text(p3, due, colX[1], y, 11, reg, MUTED);
    text(p3, amt, colX[2] - 10 - bold.widthOfTextAtSize(amt, 11), y, 11, bold, INK);
    y -= 14;
    p3.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.75, color: RULE });
    y -= 20;
  }

  text(p3, 'Total', colX[0] + 10, y - 4, 12, bold, INK);
  const total = '$115,000';
  text(p3, total, colX[2] - 10 - bold.widthOfTextAtSize(total, 14), y - 6, 14, bold, ACCENT);

  y -= 56;
  text(p3, 'Payment terms', M, y, 12, bold, INK);
  para(p3,
    'Invoices are issued on the milestone dates shown above and are payable within thirty days. Late payments accrue interest at 1.5% per month. All amounts are exclusive of applicable taxes.',
    M, y - 19, 10.5, W - M * 2);
  footer(p3, 3);

  // ---------- Page 4 — acceptance (fillable) ----------
  const p4 = doc.addPage([W, H]);
  y = heading(p4, 'SECTION THREE', 'Acceptance', H - 90);
  y = para(p4,
    'Complete the fields below to accept this agreement. Fields remain editable after saving, so the countersigning party can add their details to the same file.',
    M, y, 10.5, W - M * 2) - 18;

  const form = doc.getForm();
  const field = (label, name, yy, width = W - M * 2, kind = 'text') => {
    text(p4, label.toUpperCase(), M, yy, 8, bold, MUTED);
    const boxY = yy - 34;
    if (kind === 'text') {
      const f = form.createTextField(name);
      f.addToPage(p4, { x: M, y: boxY, width, height: 28,
        borderColor: RULE, backgroundColor: rgb(1, 1, 1), borderWidth: 1 });
    } else {
      const f = form.createDropdown(name);
      f.addOptions(['United States', 'Canada', 'United Kingdom', 'Peru', 'Japan']);
      f.addToPage(p4, { x: M, y: boxY, width, height: 28,
        borderColor: RULE, backgroundColor: rgb(1, 1, 1), borderWidth: 1 });
    }
    return boxY - 34;
  };

  y = field('Authorised signatory', 'fullName', y);
  y = field('Job title', 'jobTitle', y, 300);
  y = field('Country of registration', 'country', y, 300, 'dropdown');

  const cb = form.createCheckBox('agreeTerms');
  cb.addToPage(p4, { x: M, y: y - 20, width: 16, height: 16,
    borderColor: RULE, backgroundColor: rgb(1, 1, 1), borderWidth: 1 });
  text(p4, 'I have read and agree to the terms set out in this agreement.', M + 26, y - 16, 10.5, reg, INK);
  y -= 70;

  text(p4, 'SIGNATURE', M, y, 8, bold, MUTED);
  p4.drawLine({ start: { x: M, y: y - 52 }, end: { x: M + 260, y: y - 52 }, thickness: 1, color: RULE });
  text(p4, 'DATE', M + 300, y, 8, bold, MUTED);
  p4.drawLine({ start: { x: M + 300, y: y - 52 }, end: { x: W - M, y: y - 52 }, thickness: 1, color: RULE });
  footer(p4, 4);

  doc.setTitle('Service Agreement — Meridian Health Partners');
  doc.setAuthor('Northwind Consulting Group');
  doc.setSubject('Sample document');

  fs.mkdirSync(require('path').dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, await doc.save());
  console.log(`wrote ${OUT} (4 pages, ${form.getFields().length} form fields)`);
})();
