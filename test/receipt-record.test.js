const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const indexPath = path.join(__dirname, '..', 'index.html');
const BYTE_FIX = 'Store receipt bytes as an ArrayBuffer on record.data (and mime). iOS drops Blob values in IndexedDB, so put({ id, blob }) saved a photo that could not be previewed.';
const DRAFT_FIX = 'Delete a draft receipt only when no saved expense still uses that id. The old check looked only at the expense being edited, so closing another sheet removed a photo that was still on file.';

function extractFunction(source, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\b');
  const match = re.exec(source);
  if (!match) throw new Error('missing function ' + name);
  let i = match.index + match[0].length;
  while (i < source.length && source[i] !== '(') i += 1;
  let paren = 0;
  for (; i < source.length; i += 1) {
    if (source[i] === '(') paren += 1;
    else if (source[i] === ')') {
      paren -= 1;
      if (paren === 0) {
        i += 1;
        break;
      }
    }
  }
  while (i < source.length && /\s/.test(source[i])) i += 1;
  const end = scanBlockEnd(source, i);
  return source.slice(match.index, end + 1);
}

function scanBlockEnd(source, openBrace) {
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let j = openBrace; j < source.length; j += 1) {
    const c = source[j];
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (c === '\\') {
        escape = true;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  throw new Error('unbalanced block');
}

function loadReceiptApi(html) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!script) throw new Error('index.html has no script');
  const names = ['receiptRecordToBlob', 'receiptRecordFromBlob', 'shouldDeleteDraftReceipt'];
  const src = names.map((name) => extractFunction(script[1], name)).join('\n');
  const context = { Blob, Date, Uint8Array };
  vm.runInNewContext(
    src + '\nthis.api = { receiptRecordToBlob, receiptRecordFromBlob, shouldDeleteDraftReceipt };',
    context
  );
  return context.api;
}

test('receipt records keep bytes in an ArrayBuffer, not a Blob field', async () => {
  const html = fs.readFileSync(indexPath, 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.match(script, /objectStore\(IDB_STORE\)\.put\(record\)/, BYTE_FIX);
  assert.doesNotMatch(script, /\.put\(\{\s*id\s*,\s*blob\b/, BYTE_FIX);

  const api = loadReceiptApi(html);
  const png = new Blob([Uint8Array.from([1, 2, 3, 4])], { type: 'image/png' });
  const rec = await api.receiptRecordFromBlob('abc', png);
  assert.equal(rec.id, 'abc');
  assert.ok(rec.data instanceof ArrayBuffer, BYTE_FIX);
  assert.deepEqual(Array.from(new Uint8Array(rec.data)), [1, 2, 3, 4]);
  assert.equal(rec.mime, 'image/png');
  assert.equal(Object.hasOwn(rec, 'blob'), false, BYTE_FIX);
  const back = api.receiptRecordToBlob(rec);
  assert.equal(back.type, 'image/png');
  assert.equal(back.size, 4);

  const untyped = new Blob([Uint8Array.from([7])], { type: '' });
  const jpeg = await api.receiptRecordFromBlob('j', untyped);
  assert.equal(jpeg.mime, 'image/jpeg', BYTE_FIX);
  assert.equal(await api.receiptRecordFromBlob('empty', new Blob([])), null);
  assert.equal(await api.receiptRecordFromBlob('none', null), null);

  const legacy = api.receiptRecordToBlob({
    id: 'old',
    blob: new Blob([Uint8Array.from([9])], { type: 'image/jpeg' }),
  });
  assert.equal(legacy.size, 1);
  assert.equal(legacy.type, 'image/jpeg');
  const legacyUntyped = api.receiptRecordToBlob({
    id: 'old',
    blob: new Blob([Uint8Array.from([9])], { type: '' }),
  });
  assert.equal(legacyUntyped.type, 'image/jpeg');
  assert.equal(legacyUntyped.size, 1);
});

test('a draft receipt is kept when any saved expense still points at it', () => {
  const api = loadReceiptApi(fs.readFileSync(indexPath, 'utf8'));
  const expenses = [{ id: 'a', receiptId: 'r1' }];
  assert.equal(api.shouldDeleteDraftReceipt({
    pendingReceiptId: 'r1',
    pendingReceiptIsDraft: true,
    editId: 'b',
    expenses,
  }), false, DRAFT_FIX);
  assert.equal(api.shouldDeleteDraftReceipt({
    pendingReceiptId: 'r1',
    pendingReceiptIsDraft: true,
    editId: 'a',
    expenses,
  }), false, DRAFT_FIX);
  assert.equal(api.shouldDeleteDraftReceipt({
    pendingReceiptId: 'draft',
    pendingReceiptIsDraft: true,
    editId: '',
    expenses,
  }), true);
  assert.equal(api.shouldDeleteDraftReceipt({
    pendingReceiptId: 'draft',
    pendingReceiptIsDraft: false,
    editId: '',
    expenses,
  }), false);
  assert.equal(api.shouldDeleteDraftReceipt({
    pendingReceiptId: '',
    pendingReceiptIsDraft: true,
    editId: '',
    expenses,
  }), false);
});
