const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const FIX = 'Receipt OCR was removed. Do not add Tesseract, a jsDelivr script, Scan, or ocrText/ocrItems back. A receipt is a photo attachment only.';

const BANNED = [
  [/tesseract/i, FIX],
  [/jsdelivr/i, FIX],
  [/ocrText|ocrItems/, FIX],
  [/btnScan|runOcr|parseReceiptLineItems/, FIX],
];

function auditText(text) {
  return BANNED.filter(([re]) => re.test(text)).map(([, message]) => message);
}

function auditApp() {
  const files = ['index.html', 'sw.js', 'manifest.webmanifest'];
  const failures = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const message of auditText(text)) failures.push(file + ': ' + message);
  }
  return failures;
}

test('the app does not ship receipt OCR', () => {
  const failures = auditApp();
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('the removed OCR stack is rejected', () => {
  const sample = [
    '<script src="https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js"></script>',
    'function runOcr(){ entry.ocrText = text; entry.ocrItems = items; }',
    'button id="btnScan"',
    'function parseReceiptLineItems(text){ return []; }',
  ].join('\n');
  const failures = auditText(sample);
  assert.ok(failures.length >= 1, FIX);
  assert.match(failures.join('\n'), /Receipt OCR was removed/);
});
