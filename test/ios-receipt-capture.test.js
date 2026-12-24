const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const indexPath = path.join(__dirname, '..', 'index.html');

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
    const next = source[j + 1];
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

function auditReceiptCapture(html) {
  const failures = [];
  const style = (html.match(/<style>([\s\S]*?)<\/style>/) || ['', ''])[1];
  const script = (html.match(/<script>([\s\S]*?)<\/script>/) || ['', ''])[1];

  if (!/<label\b[^>]*\bfor=["']fileInput["']/.test(html)) {
    failures.push(
      'Make Add image a <label for="fileInput">. iOS Safari blocks a script from calling click() on a file input, so the picker never opens.'
    );
  }
  if (
    /input\[type=["']file["']\][^{]*\{[^}]*display\s*:\s*none/.test(style) ||
    /#fileInput\s*\{[^}]*display\s*:\s*none/.test(style)
  ) {
    failures.push(
      'Do not set display:none on the file input. iOS will not open it. Hide #fileInput with clip: rect(0, 0, 0, 0).'
    );
  }
  if (!/#fileInput\s*\{[^}]*\bclip\s*:/.test(style)) {
    failures.push(
      'Hide #fileInput with clip: rect(0, 0, 0, 0), not display:none. iOS opens a clipped file input from its label and ignores a display:none input.'
    );
  }
  if (
    /\$\(\s*['"]fileInput['"]\s*\)\s*\.click\s*\(/.test(script) ||
    /\$\(\s*['"]cameraInput['"]\s*\)\s*\.click\s*\(/.test(script) ||
    /getElementById\(\s*['"](?:file|camera)Input['"]\s*\)\s*\.click\s*\(/.test(script)
  ) {
    failures.push(
      'Do not call .click() on the file input. Use <label for="fileInput"> so iOS opens the camera or the photo library.'
    );
  }
  if (/id=["']cameraInput["']/.test(html)) {
    failures.push(
      'Do not add a second camera input. Add image is the only picker, so iOS can offer Take Photo or Photo Library.'
    );
  }
  if (/<input\b[^>]*\bcapture\b[^>]*>/.test(html)) {
    failures.push(
      'Do not set capture on a file input. On iOS that skips the photo library and only opens the camera.'
    );
  }
  const inputTag = html.match(/<input\b[^>]*\bid=["']fileInput["'][^>]*>/);
  if (!inputTag) {
    failures.push('Keep a single <input type="file" id="fileInput">.');
  } else {
    if (!/\.heic/i.test(inputTag[0]) || !/\.heif/i.test(inputTag[0])) {
      failures.push(
        'Accept .heic and .heif on #fileInput. iPhone photos use those types and were dropped when accept was only image/*.'
      );
    }
  }

  let handler = '';
  try {
    handler = extractFunction(script, 'handleReceiptFileInput');
  } catch (err) {
    failures.push('Keep handleReceiptFileInput so the chosen files are read before the input is cleared. ' + err.message);
  }
  if (handler) {
    const finallyAt = handler.indexOf('finally');
    const clearAt = handler.search(/input\.value\s*=\s*['"]['"]/);
    const awaitAt = handler.indexOf('await setPendingReceiptFromFiles');
    if (!(awaitAt !== -1 && finallyAt > awaitAt && clearAt > finallyAt)) {
      failures.push(
        'Clear the file input in a finally block after setPendingReceiptFromFiles reads the files. Clearing input.value before the await drops the FileList on iOS, and a thrown read would leave the same photo impossible to pick again.'
      );
    }
  }
  return failures;
}

const oldIosPicker = `<!DOCTYPE html>
<style>
  input[type="file"] { display: none; }
</style>
<button type="button" id="btnCamera">Take photo</button>
<button type="button" id="btnPickFiles">Add images</button>
<input type="file" id="fileInput" accept="image/*" multiple />
<input type="file" id="cameraInput" accept="image/*" capture="environment" />
<script>
  async function handleReceiptFileInput(input) {
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (!files.length) return;
    await setPendingReceiptFromFiles(files);
  }
  $('btnCamera').addEventListener('click', () => $('cameraInput').click());
  $('btnPickFiles').addEventListener('click', () => $('fileInput').click());
</script>
`;

test('the receipt picker stays on the iOS path that actually opens', () => {
  const failures = auditReceiptCapture(fs.readFileSync(indexPath, 'utf8'));
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('the pre-fix picker is rejected', () => {
  const failures = auditReceiptCapture(oldIosPicker);
  const joined = failures.join('\n');
  assert.match(joined, /<label for="fileInput">/);
  assert.match(joined, /display:none/);
  assert.match(joined, /clip: rect/);
  assert.match(joined, /Do not call \.click\(\)/);
  assert.match(joined, /second camera input/);
  assert.match(joined, /Do not set capture on a file input/);
  assert.match(joined, /\.heic and \.heif/);
  assert.match(joined, /finally block/);
});
