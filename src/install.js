// スキルとフックを ~/.claude に入れる(ワークツリーでも効くようにユーザー単位)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKILLS = ['issue', 'try'];
const RETIRED = ['task']; // 以前の名前。focus が入れたものだけ削除する
const EVENTS = ['UserPromptSubmit', 'Stop'];
const MARKER = '<!-- focus-skill -->';

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const command = () => `"${process.execPath}" "${path.join(root, 'bin', 'focus.js')}" hook`;
const isOurs = (h) => /focus\.js" hook$/.test(h.command || '');

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
};

export function plan() {
  const skills = SKILLS.map((name) => {
    const to = path.join(claudeDir(), 'skills', name, 'SKILL.md');
    const source = fs.readFileSync(path.join(root, 'skills', name, 'SKILL.md'), 'utf8');
    const current = read(to);
    if (current !== null && !current.includes(MARKER)) {
      throw new Error(`${to} は focus 以外のスキルです。名前が重なるため中止しました。`);
    }
    return { to, source, current };
  }).filter((s) => s.current !== s.source);

  const retired = RETIRED.map((name) => path.join(claudeDir(), 'skills', name, 'SKILL.md'))
    .filter((file) => read(file)?.includes(MARKER));

  const settingsPath = path.join(claudeDir(), 'settings.json');
  const before = read(settingsPath);
  const settings = JSON.parse(before || '{}');
  let changed = false;
  settings.hooks ||= {};
  for (const event of EVENTS) {
    const groups = settings.hooks[event] || [];
    if (groups.some((g) => g.hooks?.some((h) => h.command === command()))) continue;
    // 古い focus のフックだけを取り除き、他の設定は残す
    const others = groups
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length);
    settings.hooks[event] = [...others, { hooks: [{ type: 'command', command: command(), timeout: 30 }] }];
    changed = true;
  }
  return { skills, retired, settingsPath, before, settings: changed ? settings : null };
}

export function apply({ skills, retired, settingsPath, before, settings }) {
  for (const file of retired) {
    fs.rmSync(file);
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // 他のファイルがあれば残す
    }
  }
  for (const { to, source } of skills) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, source);
  }
  if (settings) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    if (before !== null) fs.writeFileSync(`${settingsPath}.focus-backup`, before);
    fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  }
}

export async function install({ yes = false } = {}) {
  const changes = plan();
  if (!changes.skills.length && !changes.retired.length && !changes.settings) return true;

  console.log('focus のスキルとフックをインストール(更新)します:');
  for (const s of changes.skills) console.log(`  スキル: ${s.to}`);
  for (const file of changes.retired) console.log(`  削除: ${file}`);
  if (changes.settings) console.log(`  フック: ${changes.settingsPath} に追加(元のファイルは .focus-backup に保存)`);

  if (!yes) {
    if (!process.stdin.isTTY) {
      console.log('対話できないためスキップしました。--yes を付けると実行します。');
      return false;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question('実行しますか? [Y/n] ');
    rl.close();
    if (!/^(|y|yes)$/i.test(answer.trim())) {
      console.log('スキップしました。');
      return false;
    }
  }
  apply(changes);
  console.log('インストールしました。');
  return true;
}
