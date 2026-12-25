// ~/.focus/[id]/ 配下の Markdown を読み書きする
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const focusHome = () => process.env.FOCUS_HOME || path.join(os.homedir(), '.focus');

export function git(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/** ワークツリーやサブモジュールからでもメインのフォルダを返す。Git管理外ならそのまま。 */
export function mainFolder(cwd) {
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  // サブモジュール(<親>/.git/modules/<名前>)は一番外側の親にまとめる
  const main = common.match(/^(.+?)\/\.git(?:\/|$)/);
  if (main) return path.resolve(main[1]);
  return fs.realpathSync(cwd);
}

export function openProject(cwd) {
  const folder = mainFolder(cwd);
  const hash = createHash('sha256').update(folder).digest('hex').slice(0, 8);
  const id = `${path.basename(folder).replace(/[^\p{L}\p{N}._-]/gu, '-')}-${hash}`;
  const dir = path.join(focusHome(), id);
  return { id, folder, dir };
}

export function ensureProject(project) {
  for (const sub of ['issues', 'tries', 'sessions']) {
    fs.mkdirSync(path.join(project.dir, sub), { recursive: true, mode: 0o700 });
  }
  const meta = path.join(project.dir, 'project.json');
  if (!fs.existsSync(meta)) fs.writeFileSync(meta, JSON.stringify({ path: project.folder }, null, 2));
}

export function now() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// フロントマターの値は JSON 表記(YAML としても有効)
function serialize(meta) {
  const lines = Object.entries(meta).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

export function parse(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const raw = line.slice(i + 1).trim();
    try {
      meta[line.slice(0, i)] = JSON.parse(raw);
    } catch {
      meta[line.slice(0, i)] = raw;
    }
  }
  return { meta, body: text.slice(match[0].length) };
}

const pad = (n) => String(n).padStart(4, '0');
const folderOf = (type) => (type === 'try' ? 'tries' : 'issues');
export const docPath = (project, type, id) => path.join(project.dir, folderOf(type), `${pad(id)}.md`);

export function readDoc(project, type, id) {
  try {
    return parse(fs.readFileSync(docPath(project, type, id), 'utf8'));
  } catch {
    return null;
  }
}

export function listDocs(project, type) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(project.dir, folderOf(type)));
  } catch {
    return [];
  }
  return names
    .filter((n) => /^\d+\.md$/.test(n))
    .map((n) => readDoc(project, type, Number(n.slice(0, -3))))
    .filter(Boolean)
    .sort((a, b) => a.meta.id - b.meta.id);
}

export function createDoc(project, type, fields) {
  ensureProject(project);
  // 番号は Issue と Try で通し
  const docs = ['issue', 'try'].flatMap((t) => listDocs(project, t));
  let id = Math.max(0, ...docs.map((d) => d.meta.id)) + 1;
  for (;;) {
    const meta = { id, type, status: 'open', ...fields, messages: 0, created: now(), updated: now() };
    try {
      fs.writeFileSync(docPath(project, type, id), serialize(meta), { flag: 'wx', mode: 0o600 });
      return meta;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      id += 1;
    }
  }
}

/** 本文は追記のみ。フロントマターだけを更新する。 */
export function updateDoc(project, type, id, { meta = {}, append = '', messages = 0 }) {
  const doc = readDoc(project, type, id);
  if (!doc) return null;
  const next = { ...doc.meta, ...meta, updated: now() };
  next.messages = (doc.meta.messages || 0) + messages;
  const file = docPath(project, type, id);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, serialize(next) + doc.body + append, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return next;
}

export const entry = (who, text) => `\n## ${who} ${now()}\n\n${text.trim()}\n`;

const sessionFile = (project, sessionId) =>
  path.join(project.dir, 'sessions', `${String(sessionId).replace(/[^\w-]/g, '')}.json`);

export function readSession(project, sessionId) {
  try {
    return JSON.parse(fs.readFileSync(sessionFile(project, sessionId), 'utf8'));
  } catch {
    return null;
  }
}

export function writeSession(project, sessionId, state) {
  ensureProject(project);
  fs.writeFileSync(sessionFile(project, sessionId), JSON.stringify(state));
}

/** ファイルごと消し、番号が再利用されても混ざらないように参照と紐付けも外す */
export function discardDoc(project, type, id) {
  const { meta } = readDoc(project, type, id);
  fs.rmSync(docPath(project, type, id));
  for (const d of ['issue', 'try'].flatMap((t) => listDocs(project, t))) {
    const patch = {};
    // サブIssueは、消した Issue の親に付け替える
    if (type === 'issue' && d.meta.parent === id) patch.parent = meta.parent ?? null;
    if (type === 'issue' && d.meta.issue === id) patch.issue = null;
    if (type === 'try' && d.meta.try === id) patch.try = null;
    if (Object.keys(patch).length) updateDoc(project, d.meta.type, d.meta.id, { meta: patch });
  }
  // 紐付けは削除せず印を残す(削除すると会話ログから紐付け直されうる)
  const sessions = path.join(project.dir, 'sessions');
  for (const name of fs.readdirSync(sessions)) {
    const sessionId = name.replace(/\.json$/, '');
    const state = readSession(project, sessionId);
    if (state?.type === type && state.id === id) writeSession(project, sessionId, { discarded: true });
  }
}
