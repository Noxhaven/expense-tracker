const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const indexPath = path.join(__dirname, '..', 'index.html');
const FIX = 'Format a calendar day with toISODate (local year, month, and day). Do not use Date.toISOString().slice(0, 10): in Britain that is the previous day between midnight and 1am during British Summer Time. That made Summary start a day early, and it still made the add-expense date wrong in that hour.';

function extractFunction(source, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\b');
  const match = re.exec(source);
  if (!match) throw new Error('missing function ' + name);
  let i = match.index + match[0].length;
  while (i < source.length && source[i] !== '(') i += 1;
  let paren = 0;
  for (; i < source.length; i += 1) {
    const c = source[i];
    if (c === '(') paren += 1;
    else if (c === ')') {
      paren -= 1;
      if (paren === 0) {
        i += 1;
        break;
      }
    }
  }
  while (i < source.length && /\s/.test(source[i])) i += 1;
  if (source[i] !== '{') throw new Error(name + ' has no body');
  const end = scanBlockEnd(source, i);
  return source.slice(match.index, end + 1);
}

function scanBlockEnd(source, openBrace) {
  let depth = 0;
  let quote = null;
  let escape = false;
  let lineComment = false;
  let blockComment = false;
  for (let j = openBrace; j < source.length; j += 1) {
    const c = source[j];
    const next = source[j + 1];
    if (lineComment) {
      if (c === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (c === '*' && next === '/') {
        blockComment = false;
        j += 1;
      }
      continue;
    }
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
    if (c === '/' && next === '/') {
      lineComment = true;
      j += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      blockComment = true;
      j += 1;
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

function loadDates(html) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!script) throw new Error('index.html has no script');
  const names = ['toISODate', 'todayISO', 'monthKey', 'mondayOfISOWeek', 'getPeriodRange'];
  const src = names.map((name) => extractFunction(script[1], name)).join('\n');
  const context = {};
  vm.runInNewContext(
    src + '\nthis.api = { toISODate, todayISO, monthKey, mondayOfISOWeek, getPeriodRange };',
    context
  );
  return context.api;
}

function assertCalendar(api) {
  const bstMidnight = new Date('2026-06-14T23:30:00Z');
  assert.equal(bstMidnight.toISOString().slice(0, 10), '2026-06-14');
  assert.equal(api.toISODate(bstMidnight), '2026-06-15', FIX);
  assert.equal(api.todayISO(bstMidnight), '2026-06-15', FIX);

  const juneFirst = new Date(2026, 5, 1, 0, 30, 0);
  assert.notEqual(juneFirst.toISOString().slice(0, 10), '2026-06-01');
  const june = api.getPeriodRange('month', juneFirst);
  assert.equal(june.from, '2026-06-01', FIX);
  assert.equal(june.to, '2026-06-30', FIX);

  const sunday = new Date(2026, 11, 6);
  const week = api.getPeriodRange('week', sunday);
  assert.equal(week.from, '2026-11-30', 'ISO weeks start Monday and end Sunday. 6 Dec 2026 is a Sunday, so that week is 30 Nov–6 Dec.');
  assert.equal(week.to, '2026-12-06', 'ISO weeks start Monday and end Sunday. 6 Dec 2026 is a Sunday, so that week is 30 Nov–6 Dec.');
  const monday = new Date(2026, 11, 7);
  const next = api.getPeriodRange('week', monday);
  assert.equal(next.from, '2026-12-07');
  assert.equal(next.to, '2026-12-13');

  const feb2026 = api.getPeriodRange('month', new Date(2026, 1, 10));
  assert.equal(feb2026.from, '2026-02-01');
  assert.equal(feb2026.to, '2026-02-28');
  const feb2028 = api.getPeriodRange('month', new Date(2028, 1, 10));
  assert.equal(feb2028.to, '2028-02-29');

  const year = api.getPeriodRange('year', new Date(2026, 6, 1));
  assert.equal(year.from, '2026-01-01');
  assert.equal(year.to, '2026-12-31');
  assert.equal(year.label, '2026');

  const inside = ['2026-11-29', '2026-11-30', '2026-12-06', '2026-12-07'].filter(
    (day) => day >= week.from && day <= week.to
  );
  assert.deepEqual(inside, ['2026-11-30', '2026-12-06']);
  assert.equal(api.monthKey(api.toISODate(juneFirst)), '2026-06');
}

if (process.env.EXPENSE_DATE_CHILD === '1') {
  assertCalendar(loadDates(fs.readFileSync(indexPath, 'utf8')));
  process.exit(0);
}

const test = require('node:test');

test('calendar dates follow the local day, including British Summer Time', () => {
  const html = fs.readFileSync(indexPath, 'utf8');
  assert.doesNotMatch(html, /toISOString\s*\(/, FIX);
  const run = spawnSync(process.execPath, [__filename], {
    env: { ...process.env, TZ: 'Europe/London', EXPENSE_DATE_CHILD: '1' },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, FIX + '\n' + run.stdout + run.stderr);
});
