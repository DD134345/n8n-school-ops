#!/usr/bin/env node
// Guard rails for the workflow exports. Run before committing a workflow change:
//
//   node scripts/check-workflows.mjs
//
// It reads every workflows/**/*.json and fails (exit 1) when a rule below is broken.
// Each rule is a small function, so adding a new one is one entry in RULES.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const listWorkflowFiles = (dir = join(root, 'workflows')) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  if (statSync(p).isDirectory()) return listWorkflowFiles(p);
  return f.endsWith('.json') ? [p] : [];
});

// Nodes that only read, or write the same cells with the same values, can be retried safely.
// Appends, emails, chat messages, LLM calls and "create post" are NOT retried: a retry after a
// timeout that actually succeeded would duplicate them.
export const isRetrySafe = (n) => {
  const p = n.parameters || {};
  if (n.type === 'n8n-nodes-base.googleSheets') return ['read', 'update'].includes(p.operation);
  if (n.type !== 'n8n-nodes-base.httpRequest') return false;
  const url = String(p.url || '');
  if (/sheets\.googleapis\.com/.test(url)) return /values:batchGet|values:batchUpdate/.test(url);
  if (/localhost:5678\/api\/v1\//.test(url)) return (p.method || 'GET') === 'GET';
  if (/\/wp-json\/wp\/v2\/posts/.test(url)) return (p.method || 'GET') === 'GET';
  if (n.name === 'HTTP - Check URL') return true;
  return false;
};

// Workflows whose Read Config node must honour the PAUSE_WORKFLOWS kill switch (file name prefix -> code node).
const PAUSABLE = {
  'workflow-c-': ['Read Config'],
  'workflow-d-': ['Read Config'],
  'workflow-e-': ['Read Config'],
  'workflow-g-': ['Read Config', 'Read Config Weekly'],
  'nwt-p-': ['Đọc Config'],
};

// Values that look like real credentials must never be committed in an export.
const SECRET_PATTERNS = [
  [/\bAIza[0-9A-Za-z_-]{30,}/, 'Google API key'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9]{32,}/, 'OpenAI-style key'],
  [/\/bot\d{6,}:[A-Za-z0-9_-]{20,}/, 'bot token in a URL'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
];

const RULES = [
  ['valid structure', (wf) => {
    const names = new Set();
    const errs = [];
    for (const n of wf.nodes || []) {
      if (names.has(n.name)) errs.push(`duplicate node name "${n.name}"`);
      names.add(n.name);
    }
    for (const [from, outs] of Object.entries(wf.connections || {})) {
      if (!names.has(from)) errs.push(`connection from missing node "${from}"`);
      for (const kind of Object.values(outs)) for (const out of kind || []) for (const c of out || []) {
        if (!names.has(c.node)) errs.push(`"${from}" connects to missing node "${c.node}"`);
      }
    }
    return errs;
  }],
  ['every failure reaches workflow H', (wf, file) => {
    if (/workflow-h-/.test(file) || (wf.nodes || []).some((n) => n.type === 'n8n-nodes-base.errorTrigger')) return [];
    return wf.settings?.errorWorkflow ? [] : ['settings.errorWorkflow is not set'];
  }],
  // n8n's HTTP Request node defaults to GET, so a node that sends a body without naming its
  // method silently sends a GET (this is how D's "create post" call never created a post).
  ['HTTP body needs an explicit method', (wf) => (wf.nodes || [])
    .filter((n) => n.type === 'n8n-nodes-base.httpRequest' && n.parameters?.sendBody && !n.parameters?.method)
    .map((n) => `"${n.name}" sends a body but has no method (defaults to GET)`)],
  ['reads and idempotent writes retry', (wf) => (wf.nodes || [])
    .filter((n) => isRetrySafe(n) && !(n.retryOnFail && n.maxTries >= 2))
    .map((n) => `"${n.name}" should have retryOnFail (maxTries >= 2)`)],
  ['Sheet appends are plain text', (wf) => (wf.nodes || [])
    .filter((n) => n.type === 'n8n-nodes-base.googleSheets' && n.parameters?.operation === 'append' && n.parameters?.options?.cellFormat !== 'RAW')
    .map((n) => `"${n.name}" must use cellFormat RAW (text starting with "=" would run as a formula)`)],
  ['kill switch', (wf, file) => {
    const base = file.split('/').pop();
    if (file.includes('/en/')) return [];
    const want = Object.entries(PAUSABLE).find(([prefix]) => base.startsWith(prefix));
    if (!want) return [];
    return want[1].filter((name) => !String((wf.nodes || []).find((n) => n.name === name)?.parameters?.jsCode || '').includes('PAUSE_WORKFLOWS'))
      .map((name) => `"${name}" does not check PAUSE_WORKFLOWS`);
  }],
  ['no committed secrets', (wf, file, raw) => SECRET_PATTERNS.filter(([re]) => re.test(raw)).map(([, what]) => `looks like a ${what}`)],
];

export function checkAll(files = listWorkflowFiles()) {
  const problems = [];
  for (const file of files) {
    const rel = relative(root, file);
    const raw = readFileSync(file, 'utf8');
    let wf;
    try { wf = JSON.parse(raw); } catch (e) { problems.push(`${rel}: invalid JSON (${e.message})`); continue; }
    for (const [rule, fn] of RULES) for (const msg of fn(wf, rel, raw)) problems.push(`${rel} [${rule}]: ${msg}`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = listWorkflowFiles();
  const problems = checkAll(files);
  if (problems.length) {
    console.error(`${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
    process.exit(1);
  }
  console.log(`OK: ${files.length} workflow files pass ${RULES.length} rules.`);
}
