import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply, plan } from '../src/install.js';
import { createServer, listen } from '../src/server.js';
import { openProject, readDoc } from '../src/store.js';

const bin = fileURLToPath(new URL('../bin/focus.js', import.meta.url));
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'focus-')));
process.env.FOCUS_HOME = path.join(temp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(temp, 'claude');

const repo = path.join(temp, 'repo');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
fs.mkdirSync(repo);
git('init', '-b', 'main');
git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-m', 'init');

const hook = (input) => {
  const out = execFileSync(process.execPath, [bin, 'hook'], { input: JSON.stringify(input), encoding: 'utf8' });
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
};
const say = (session_id, prompt, cwd = repo) => hook({ hook_event_name: 'UserPromptSubmit', session_id, prompt, cwd });
const stop = (session_id, last, extra = {}) =>
  hook({ hook_event_name: 'Stop', session_id, cwd: repo, last_assistant_message: last, ...extra });

test('コマンドを使っていないセッションは記録しない', () => {
  say('plain', 'こんにちは');
  stop('plain', 'はい');
  assert.equal(fs.existsSync(openProject(repo).dir), false);
});

test('Issue に発言と返答が追記され、サブIssueを紐付けられる', () => {
  assert.match(say('a', '/issue 検索を速くしたい'), /Issue #1 を作成/);
  stop('a', '原因を調べましょう');
  say('a', 'やっぱり表示の話');
  say('a', '<task-notification>x</task-notification>');

  const transcript = path.join(temp, 't.jsonl');
  const row = (type, content) => JSON.stringify({ type, message: { content } });
  fs.writeFileSync(transcript, [
    row('user', '前の発言'),
    row('assistant', [{ type: 'text', text: '前の返答' }]),
    row('user', 'やっぱり表示の話'),
    row('assistant', [{ type: 'text', text: '途中の説明' }, { type: 'tool_use' }]),
    row('user', [{ type: 'tool_result' }]),
    row('assistant', [{ type: 'text', text: '最後の返答' }]),
  ].join('\n'));
  stop('a', '最後の返答', { transcript_path: transcript });
  stop('a', '最後の返答', { transcript_path: transcript });

  assert.match(say('a', '/issue 描画の改善'), /attach 2/);
  assert.match(say('b', '/issue attach 2'), /紐付けました/);
  stop('b', 'サブの返答');

  const project = openProject(repo);
  const parent = readDoc(project, 'issue', 1);
  assert.equal(parent.meta.title, '検索を速くしたい');
  assert.match(parent.body, /原因を調べましょう[\s\S]*やっぱり表示の話[\s\S]*途中の説明\n\n最後の返答/);
  assert.equal(parent.body.split('最後の返答').length, 2);
  assert.doesNotMatch(parent.body, /task-notification|前の返答|サブの返答/);
  const child = readDoc(project, 'issue', 2);
  assert.equal(child.meta.parent, 1);
  assert.match(child.body, /サブの返答/);
});

test('Try は Issue と紐付き、ワークツリーでも同じ保存先になる', () => {
  const context = say('c', '/try #1 インデックス追加');
  assert.match(context, /Try #3 を作成/);
  assert.match(context, /issues\/0001\.md/);

  const worktree = path.join(temp, 'wt');
  git('worktree', 'add', '-b', 'focus/try-3', worktree);
  assert.equal(openProject(worktree).dir, openProject(repo).dir);
  stop('c', '追加しました', { cwd: worktree });
  const closed = say('c', '/try close', worktree);
  assert.match(closed, /アーカイブと、ワークツリー .*wt の削除を提案/);
  assert.match(closed, /望ましくない場合/);

  const { meta } = readDoc(openProject(repo), 'try', 3);
  assert.deepEqual(
    [meta.title, meta.issue, meta.branch, meta.status],
    ['インデックス追加', 1, 'focus/try-3', 'closed'],
  );
});

test('サブモジュールとそのワークツリーは親と同じ保存先になる', () => {
  const lib = path.join(temp, 'lib');
  const run = (cwd, ...args) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' });
  fs.mkdirSync(lib);
  run(lib, 'init', '-b', 'main');
  run(lib, 'commit', '--allow-empty', '-m', 'init');
  const parent = path.join(temp, 'parent');
  fs.mkdirSync(parent);
  run(parent, 'init', '-b', 'main');
  run(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', lib, 'vendor/lib');

  const sub = path.join(parent, 'vendor', 'lib');
  const subWorktree = path.join(temp, 'sub-wt');
  run(sub, 'worktree', 'add', '-b', 'x', subWorktree);
  assert.equal(openProject(sub).folder, parent);
  assert.equal(openProject(subWorktree).folder, parent);
});

test('Issue や Try のチャットで /try すると、親 Issue の Try を作ってフォークする', () => {
  const project = openProject(repo);
  const context = say('a', '/try 索引を張る');
  assert.match(context, /Try #4 を作成[\s\S]*issues\/0001\.md[\s\S]*context "fork"、prompt "\/try attach 4"/);
  assert.equal(readDoc(project, 'try', 4).meta.issue, 1);
  assert.match(readDoc(project, 'try', 4).body, /\/try 索引を張る/);
  assert.match(readDoc(project, 'issue', 1).body, /→ Try #4 を作成/);
  // 元のセッションは Issue のまま
  assert.match(say('a', 'ところで'), /このチャットは Issue #1/);

  assert.match(say('d', '/try attach 4'), /紐付けました[\s\S]*focus\/try-4/);
  assert.match(say('d', '/try 別の索引'), /prompt "\/try attach 5"/);
  assert.equal(readDoc(project, 'try', 5).meta.issue, 1);
  assert.match(readDoc(project, 'try', 4).body, /→ Try #5 を作成/);
});

test('Try のチャットで /issue すると、別チャット用の入力を案内する', () => {
  const project = openProject(repo);
  const context = say('d', '/issue 索引の相談');
  assert.match(context, /Issue は作成していません/);
  const next = context.split('\n').at(-1);
  assert.equal(next, `/issue @${path.join(project.dir, 'tries', '0004.md')} 索引の相談`);
  assert.equal(readDoc(project, 'issue', 6), null);

  assert.match(say('e', next), /Issue #6 を作成[\s\S]*tries\/0004\.md/);
  const { meta } = readDoc(project, 'issue', 6);
  assert.deepEqual([meta.title, meta.try, meta.parent], ['索引の相談', 4, null]);
});

test('長い入力や複数行の入力も、案内と記録に全文が残る', () => {
  const text = `${'長い相談。'.repeat(20)}\n2行目`;
  assert.ok(say('a', `/try ${text}`).includes('prompt "/try attach'));
  assert.ok(say('d', `/issue ${text}`).endsWith(` ${text}`));
});

test('別セッションから開始されたチャットは、指示どおりに紐付く', () => {
  const project = openProject(repo);
  const wrapped = '<system-reminder>\nx\n</system-reminder>\n\nTask (from the session that started this one):\n/issue attach 6';
  assert.match(say('f', wrapped), /Issue #6 に紐付けました/);

  // フックに届かなくても、会話ログから紐付けてサブIssueを作れる
  const transcript = path.join(temp, 'fork.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', promptSource: 'sdk', message: { content: wrapped } }));
  const context = hook({
    hook_event_name: 'UserPromptSubmit', session_id: 'g', cwd: repo, transcript_path: transcript, prompt: '/issue さらに分岐',
  });
  assert.match(context, /attach 8/);
  assert.equal(readDoc(project, 'issue', 8).meta.parent, 6);
});

test('題名を変更できる', () => {
  const project = openProject(repo);
  assert.match(say('a', '/issue rename 検索の高速化'), /Issue #1 の題名を「検索の高速化」に変更[\s\S]*set_session_title/);
  assert.equal(readDoc(project, 'issue', 1).meta.title, '検索の高速化');

  const other = say('a', '/try rename #3 索引の追加');
  assert.match(other, /Try #3 の題名を「索引の追加」に変更/);
  assert.doesNotMatch(other, /set_session_title/);
  assert.equal(readDoc(project, 'try', 3).meta.title, '索引の追加');

  assert.match(say('a', '/issue rename'), /新しい題名がありません/);
  assert.match(say('a', '/try rename 名前'), /番号を「#番号」で指定/);
  assert.match(say('a', '/issue rename #99 名前'), /見つかりません/);
  assert.equal(readDoc(project, 'issue', 1).meta.title, '検索の高速化');
});

test('番号を指定してクローズできる', () => {
  const project = openProject(repo);
  const context = say('h', '/issue close #2');
  assert.match(context, /Issue #2 をクローズ/);
  assert.doesNotMatch(context, /アーカイブ/);
  assert.equal(readDoc(project, 'issue', 2).meta.status, 'closed');
  assert.match(say('h', '/issue close 99'), /見つかりません/);
  assert.equal(readDoc(project, 'issue', 9), null);
});

test('紐付いていないチャットには案内を、Issue には現在地を添える', () => {
  assert.match(say('free', 'ログインを直したい'), /紐付いていません[\s\S]*Issue #1/);
  assert.equal(say('free', '/clear'), '');
  assert.match(say('a', 'ところで別の話'), /このチャットは Issue #1/);
});

test('Issue で変更が残ると指摘し、戻せば何も言わない', () => {
  const raw = (extra = {}) => execFileSync(process.execPath, [bin, 'hook'], {
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'a', cwd: repo, last_assistant_message: '確認しました', ...extra }),
    encoding: 'utf8',
  });
  const file = path.join(repo, 'config.txt');
  say('a', '設定を変えて調べて');
  fs.writeFileSync(file, 'debug');
  const result = JSON.parse(raw());
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /config\.txt/);
  assert.equal(raw({ stop_hook_active: true }), '');

  // 以前からある変更は指摘しない
  say('a', '続けて');
  assert.equal(raw(), '');

  say('a', 'もう一度');
  fs.writeFileSync(file, 'temp');
  fs.writeFileSync(file, 'debug');
  assert.equal(raw(), '');
  fs.rmSync(file);
});

test('壊れた入力でもフックは失敗しない', () => {
  execFileSync(process.execPath, [bin, 'hook'], { input: 'not json', stdio: ['pipe', 'pipe', 'ignore'] });
});

test('インストールは既存の設定を残し、2回目は何もしない', () => {
  const settings = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const existing = { theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  fs.writeFileSync(settings, JSON.stringify(existing));
  const old = path.join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'task', 'SKILL.md');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, '<!-- focus-skill -->');
  apply(plan());
  assert.equal(fs.existsSync(path.dirname(old)), false);
  const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.equal(after.hooks.Stop.length, 2);
  assert.equal(after.hooks.UserPromptSubmit.length, 1);
  assert.deepEqual([plan().skills.length, plan().settings], [0, null]);
});

test('Web API は一覧を返し、外部の Host は拒否する', async () => {
  const opened = [];
  const server = createServer(openProject(repo), (dir) => opened.push(dir));
  const port = await listen(server, 0);
  const data = await (await fetch(`http://127.0.0.1:${port}/api/summary`)).json();
  assert.equal(data.issues.length, 4);
  assert.equal(data.tries.length, 4);
  const status = await new Promise((resolve) => {
    import('node:http').then(({ get }) =>
      get({ port, path: '/api/summary', headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode)));
  });
  assert.equal(status, 403);
  const open = (headers) => fetch(`http://127.0.0.1:${port}/api/open/dir`, { method: 'POST', headers });
  assert.equal((await open({})).status, 403);
  assert.equal((await open({ 'x-focus': '1' })).status, 200);
  assert.deepEqual(opened, [openProject(repo).dir]);
  server.closeAllConnections();
  server.close();
});
