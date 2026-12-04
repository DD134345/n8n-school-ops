// Runs the real Code-node code from the workflow exports with small stand-ins for n8n's $input,
// $('Node') and $now, so the hardening logic is tested without a running n8n.
//
//   node --test scripts/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAll } from '../check-workflows.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const load = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const codeOf = (wf, name) => {
  const n = wf.nodes.find((x) => x.name === name);
  assert.ok(n, `node "${name}" exists`);
  return n.parameters.jsCode;
};
const items = (arr) => arr.map((json) => ({ json }));

// Minimal n8n Code-node runtime: $input, $(name).first/all/itemMatching, $now.setZone().toFormat().
function run(code, { input = [], nodes = {} } = {}) {
  const ref = (name) => {
    const list = items(nodes[name] || []);
    return { first: () => list[0], all: () => list, itemMatching: (i) => list[i] };
  };
  const $input = { all: () => items(input), first: () => items(input)[0] };
  const $now = { setZone: () => ({ toFormat: () => '04/12/2026 18:00:00' }) };
  // eslint-disable-next-line no-new-func
  return new Function('$input', '$', '$now', 'require', code)($input, ref, $now, () => { throw new Error('no require'); });
}

const configRows = (cfg) => Object.entries(cfg).map(([Key, Value]) => ({ Key, Value }));

test('every workflow passes scripts/check-workflows.mjs', () => {
  assert.deepEqual(checkAll(), []);
});

test('H masks secrets and personal data, and escapes HTML for the email', () => {
  const wf = load('workflows/workflow-h-global-error.json');
  const message = [
    'POST https://bot-api.zaloplatforms.com/bot1234567890:AbCdEfGhIjKlMnOpQrStUv/sendMessage failed',
    'Authorization: Bearer abcdefghijklmnop1234',
    'url https://admin:hunter2@example.com/wp-json?api_key=SECRET123&x=1',
    'gemini key AIzaSyA1234567890abcdefghijklmnopqrstu',
    'github ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'contact co.lan@truong.edu.vn or 0912 345 678 / +84912345678',
    '"password":"p@ss"',
    '<script>alert(1)</script>',
  ].join('\n');
  const [out] = run(codeOf(wf, 'Build Failure Row'), {
    nodes: {
      'Error Trigger': [{ workflow: { name: 'D - Auto-Publish' }, execution: { lastNodeExecuted: 'WordPress - Create Post', error: { message }, url: 'http://localhost:5678/workflow/1/executions/42' } }],
      'Read Config': [{ ADMIN_EMAIL: 'admin@truong.edu.vn', SMTP_FROM: 'no-reply@truong.edu.vn' }],
    },
  });
  const j = out.json;
  for (const secret of ['AbCdEfGhIjKlMnOpQrStUv', 'abcdefghijklmnop1234', 'hunter2', 'SECRET123', 'AIzaSyA1234567890', 'ghp_abc', 'co.lan@', '0912 345 678', '84912345678', 'p@ss']) {
    assert.ok(!j.Details.includes(secret), `Details must not contain ${secret}: ${j.Details}`);
    assert.ok(!j.message_html.includes(secret), `email must not contain ${secret}`);
  }
  assert.match(j.Details, /c\*\*\*@truong\.edu\.vn/, 'email keeps its domain for context');
  assert.match(j.Details, /bot-api\.zaloplatforms\.com\/bot\[ẩn\]\/sendMessage/, 'host stays readable, token is gone');
  assert.ok(j.message_html.includes('&lt;script&gt;'), 'HTML is escaped');
  assert.ok(!j.message_html.includes('<script>'));
  assert.equal(j.Workflow, 'D - Auto-Publish');
  assert.ok(j.Details.includes('executions/42'), 'link to the failed run is kept');
});

test('H leaves an ordinary error message readable', () => {
  const wf = load('workflows/workflow-h-global-error.json');
  const [out] = run(codeOf(wf, 'Build Failure Row'), {
    nodes: {
      'Error Trigger': [{ workflow: { name: 'C' }, execution: { lastNodeExecuted: 'Read Config', error: { message: 'Config tab thiếu khoá: SCHOOL_NAME' } } }],
      'Read Config': [{}],
    },
  });
  assert.match(out.json.Details, /Config tab thiếu khoá: SCHOOL_NAME/);
  assert.match(out.json.Details, /Thiếu ADMIN_EMAIL/);
});

test('PAUSE_WORKFLOWS stops C, D, E, G and P quietly, and only the named ones', () => {
  const cases = [
    ['workflows/workflow-c-drafting-agent.json', 'Read Config', 'C', { SCHOOL_NAME: 'X' }],
    ['workflows/workflow-d-auto-publish.json', 'Read Config', 'D', { CMS_TYPE: 'manual', SMTP_FROM: 'a@b.vn', ADMIN_EMAIL: 'a@b.vn', POSTER_EMAIL: 'a@b.vn' }],
    ['workflows/workflow-e-thursday-reminder.json', 'Read Config', 'E', { SMTP_FROM: 'a@b.vn', HIEU_TRUONG_EMAIL: 'a@b.vn' }],
    ['workflows/workflow-g-compliance-monitor.json', 'Read Config', 'G', { SMTP_FROM: 'a@b.vn', ADMIN_EMAIL: 'a@b.vn' }],
    ['workflows/workflow-g-compliance-monitor.json', 'Read Config Weekly', 'G', { SMTP_FROM: 'a@b.vn', ADMIN_EMAIL: 'a@b.vn' }],
    ['workflows/newton/nwt-p-publisher-astro.json', 'Đọc Config', 'P', { SITE_URL: 'x', GITHUB_REPO: 'x', GITHUB_BRANCH: 'x', APPROVER_EMAILS: 'x', ADMIN_EMAIL: 'x' }],
  ];
  for (const [file, name, letter, cfg] of cases) {
    const code = codeOf(load(file), name);
    assert.deepEqual(run(code, { input: configRows({ ...cfg, PAUSE_WORKFLOWS: letter.toLowerCase() }) }), [], `${file} paused by "${letter}"`);
    assert.deepEqual(run(code, { input: configRows({ PAUSE_WORKFLOWS: 'all' }) }), [], `${file} paused by ALL even with incomplete Config`);
    const other = letter === 'C' ? 'D' : 'C';
    assert.equal(run(code, { input: configRows({ ...cfg, PAUSE_WORKFLOWS: other }) }).length, 1, `${file} keeps running when only ${other} is paused`);
    assert.equal(run(code, { input: configRows(cfg) }).length, 1, `${file} runs normally without the key`);
  }
});

test('D gives each approved row a stable WordPress slug (no double posts)', () => {
  const wf = load('workflows/workflow-d-auto-publish.json');
  const code = codeOf(wf, 'Chọn hàng đã duyệt');
  const header = ['Ngày', 'Nội dung', 'Bản website', 'Duyệt', 'Người duyệt', 'Thời điểm duyệt', 'Đã đăng', 'URL bài đăng', 'Ghi chú'];
  const sheet = (rows) => ({ valueRanges: [{ values: [header, ...rows] }] });
  const cfg = { CONTENT_TABS: 'Thông báo' };
  const row = (date, web) => [date, 'x', web, 'TRUE', 'a@b.vn', '', '', '', ''];
  const pick = (rows) => run(code, { input: [sheet(rows)], nodes: { 'Read Config': [cfg] } }).map((i) => i.json.wp_slug);

  const [a] = pick([row('05/12/2026', '<p>Họp phụ huynh</p>')]);
  const [again] = pick([row('05/12/2026', '<p>Họp phụ huynh</p>')]);
  const [b, c] = pick([row('05/12/2026', '<p>Họp phụ huynh</p>'), row('05/12/2026', '<p>Nghỉ lễ</p>')]);
  assert.match(a, /^thong-bao-05-12-2026-[0-9a-f]{8}$/);
  assert.equal(a, again, 'same row, same slug on every run');
  assert.equal(a, b, 'row order does not change the slug');
  assert.notEqual(b, c, 'two notices on the same day get different slugs');
});

test('D checks WordPress for its own post before creating one', () => {
  const wf = load('workflows/workflow-d-auto-publish.json');
  const c = wf.connections;
  const next = (from, out = 0) => (c[from].main[out] || []).map((x) => x.node);
  assert.deepEqual(next('Switch - CMS Type'), ['WordPress - Tìm bài đã đăng']);
  assert.deepEqual(next('WordPress - Tìm bài đã đăng', 0), ['IF - Bài đã có trên WordPress']);
  assert.deepEqual(next('WordPress - Tìm bài đã đăng', 1), ['Email - WP Error Alert'], 'lookup failure falls back to manual posting, as before');
  assert.deepEqual(next('IF - Bài đã có trên WordPress', 0), ['Set - WordPress Success'], 'found: reuse the link, do not post again');
  assert.deepEqual(next('IF - Bài đã có trên WordPress', 1), ['WordPress - Create Post']);
  const create = wf.nodes.find((n) => n.name === 'WordPress - Create Post');
  assert.equal(create.parameters.method, 'POST');
  assert.match(create.parameters.jsonBody, /slug: \$\('IF - Approved and Not Posted'\)\.item\.json\.wp_slug/);
  assert.ok(!create.retryOnFail, 'creating a post is never retried automatically');
});

test('Master reports a forgotten pause', () => {
  const wf = load('workflows/workflow-master-orchestrator.json');
  const [out] = run(codeOf(wf, 'Build Health Report'), {
    nodes: {
      'Read Config': [{ EXPECTED_WORKFLOWS: 'D', PAUSE_WORKFLOWS: 'D' }],
      'HTTP - Get Failed Executions': [{ data: [] }],
      'HTTP - Get Active Workflows': [{ data: [{ id: '1', name: 'D', active: true }] }],
    },
  });
  assert.equal(out.json.has_issues, true);
  assert.deepEqual(out.json.paused_workflows, ['D']);
  assert.match(out.json.summary, /PAUSE_WORKFLOWS/);
});

test('Z writes an Audit Log row for each Zalo approval or return', () => {
  const wf = load('workflows/workflow-z-zalo-gateway.json');
  const rows = run(codeOf(wf, 'Dòng nhật ký duyệt'), {
    input: [{}, {}],
    nodes: {
      'Kiểm tra hàng': [
        { action_name: 'approve', tab: 'Thực đơn', row_number: 7, ngay: '05/12/2026', approver: 'Cô Lan (Zalo 1)' },
        { action_name: 'reject', tab: 'Thông báo', row_number: 3, ngay: '04/12/2026', approver: 'Cô Lan (Zalo 1)', reason: 'sai giờ' },
      ],
    },
  }).map((i) => i.json);
  assert.equal(rows[0].Method, 'Zalo: duyệt');
  assert.equal(rows[0].Result, 'APPROVED');
  assert.equal(rows[0]['Content date'], '05/12/2026');
  assert.equal(rows[1].Method, 'Zalo: trả lại');
  assert.equal(rows[1].Result, 'RETURNED: sai giờ');
  assert.equal(rows[1]['Approved at'], '');
  const z = wf.connections['Ghi duyệt / trả lại'].main[0].map((x) => x.node);
  assert.deepEqual(z, ['Trả lời sau khi duyệt', 'Dòng nhật ký duyệt']);
  const pos = (n) => wf.nodes.find((x) => x.name === n).position[1];
  assert.ok(pos('Trả lời sau khi duyệt') < pos('Dòng nhật ký duyệt'), 'staff reply runs before the audit write');
});
