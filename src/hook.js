// Claude Code のフック。/issue /try を始めたセッションの発言と返答を追記する。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { issueGuide, leftovers, snapshot, unboundGuide } from './guard.js';
import {
  createDoc, docPath, entry, git, openProject, readDoc, readSession, updateDoc, writeSession,
} from './store.js';

const USER = '👤';
const ASSISTANT = '🤖';
// 人の発言ではない自動投稿
const AUTOMATED = /^<(agent-message|task-notification|side-sessions-event|ci-monitor-event|system-reminder)\b/;
const COMMAND = /^\/(issue|try)(?=\s|$)([\s\S]*)$/;

// 別セッションから開始されたチャットでは、最初の入力がこの前置きに包まれて届く
const HANDOFF = /Task \(from the session that started this one\):\s*\/(issue|try) attach #?(\d+)\s*$/;

/** 内容が固まったらセッション名を直してもらう */
const titleGuide = (type, id) =>
  `${label(type, id)} の内容が固まった時点で、mcp__ccd_session_mgmt__set_session_title ツールが使えるなら session_id "self" でセッションのタイトルを「${label(type, id)} 内容の要約」に直す。`;

/** このセッションは今の紐付けのまま、新しい番号の分を会話のフォークで始めてもらう */
const forkGuide = (type, id) => [
  `会話をフォークしてください: mcp__ccd_session__start_session ツールが使えるなら context "fork"、prompt "/${type} attach ${id}" で呼び出す。`,
  `使えなければ、会話をフォークして最初に「/${type} attach ${id}」と入力するようユーザーに案内する。`,
];

const worktreeGuide = (id) =>
  `作業はこの Try 専用のワークツリーで行うこと。メインのフォルダや別の Try のワークツリーにいる場合は、ファイルを変更する前にワークツリー(ブランチ名 focus/try-${id})を作って移動する。`;

const inGit = (cwd) => git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';

/** フックに紐付け指示が届かなかった場合に、会話ログの最初の指示から紐付ける */
function adopt(project, input) {
  let lines;
  try {
    lines = fs.readFileSync(input.transcript_path, 'utf8').split('\n');
  } catch {
    return null;
  }
  for (const line of lines.reverse()) {
    if (!line.includes('attach')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const content = row.message?.content;
    const match = row.type === 'user' && row.promptSource === 'sdk' && typeof content === 'string' && content.match(HANDOFF);
    if (!match || !readDoc(project, match[1], Number(match[2]))) continue;
    const state = { type: match[1], id: Number(match[2]), turn: [] };
    writeSession(project, input.session_id, state);
    return state;
  }
  return null;
}

const hash = (text) => createHash('sha1').update(text.trim()).digest('hex');
const label = (type, id) => `${type === 'issue' ? 'Issue' : 'Try'} #${id}`;
const titleFrom = (text) => text.trim().split('\n')[0].slice(0, 60);

export function onPrompt(input) {
  let prompt = (input.prompt || '').trim();
  if (!prompt) return null;
  const handoff = prompt.match(HANDOFF);
  if (handoff) prompt = `/${handoff[1]} attach ${handoff[2]}`;
  const project = openProject(input.cwd);
  let state = readSession(project, input.session_id) || (handoff ? null : adopt(project, input));
  const command = prompt.match(COMMAND);

  if (!command) {
    if (!state) {
      // focus を使っているフォルダだけで、普通の発言に案内を添える
      const skip = AUTOMATED.test(prompt) || prompt.startsWith('/');
      return !skip && fs.existsSync(path.join(project.dir, 'project.json')) ? unboundGuide(project) : null;
    }
    state.turn = [];
    writeSession(project, input.session_id, state);
    if (!AUTOMATED.test(prompt)) {
      const doc = readDoc(project, state.type, state.id);
      const meta = doc && !doc.meta.title ? { title: titleFrom(prompt) } : {};
      updateDoc(project, state.type, state.id, { meta, append: entry(USER, prompt), messages: 1 });
      if (state.type === 'issue') return issueGuide(project, state.id);
    }
    return null;
  }

  const [, type, rest] = command;
  const args = rest.trim();
  const bind = (id) => {
    state = { type, id, turn: [] };
    writeSession(project, input.session_id, state);
  };
  const record = (t, id, extra = {}) =>
    updateDoc(project, t, id, { append: entry(USER, prompt), messages: 1, ...extra });

  const attach = args.match(/^attach\s+#?(\d+)/);
  if (attach) {
    const id = Number(attach[1]);
    if (!readDoc(project, type, id)) return `[focus] ${label(type, id)} が見つかりません。ユーザーに伝えてください。`;
    bind(id);
    record(type, id);
    const lines = [
      `[focus] このセッションを ${label(type, id)} に紐付けました。内容: ${docPath(project, type, id)}`,
      '会話を引き継いでいて内容が分かっていれば、読み直しや内容の確認はせず、そのまま進めてください。そうでなければ読んでから短く応答してください。',
      titleGuide(type, id),
    ];
    // フォークしたばかりの Try は、まだ作業場所がない
    if (type === 'try' && !readDoc(project, type, id).meta.worktree && inGit(input.cwd)) lines.push(worktreeGuide(id));
    return lines.join('\n');
  }

  const rename = args.match(/^rename(?:\s+#(\d+))?(?:\s+([\s\S]*))?$/);
  if (rename) {
    const id = rename[1] ? Number(rename[1]) : state?.type === type ? state.id : null;
    const title = titleFrom(rename[2] || '');
    if (id === null) return `[focus] このセッションに紐付く ${type} はありません。番号を「#番号」で指定するようユーザーに伝えてください。`;
    if (!readDoc(project, type, id)) return `[focus] ${label(type, id)} が見つかりません。ユーザーに伝えてください。`;
    if (!title) return `[focus] 新しい題名がありません。「/${type} rename 新しい題名」と入力するようユーザーに伝えてください。`;
    updateDoc(project, type, id, { meta: { title } });
    if (state) {
      state.turn = [];
      writeSession(project, input.session_id, state);
      record(state.type, state.id);
    }
    const done = `[focus] ${label(type, id)} の題名を「${title}」に変更しました。`;
    if (state?.type !== type || state.id !== id) return done;
    return `${done}\nmcp__ccd_session_mgmt__set_session_title ツールが使えるなら session_id "self" でセッションのタイトルを「${label(type, id)} ${title}」に直す。`;
  }

  const close = args.match(/^close(?:\s+#?(\d+))?$/);
  if (close) {
    const id = close[1] ? Number(close[1]) : state?.type === type ? state.id : null;
    if (id === null) return `[focus] このセッションに紐付く ${type} はありません。番号を指定するようユーザーに伝えてください。`;
    const target = readDoc(project, type, id);
    if (!target) return `[focus] ${label(type, id)} が見つかりません。ユーザーに伝えてください。`;
    updateDoc(project, type, id, { meta: { status: 'closed' } });
    // 発言は、閉じた対象ではなくこのチャットの記録先に残す
    if (state) {
      state.turn = [];
      writeSession(project, input.session_id, state);
      record(state.type, state.id);
    }
    const done = `[focus] ${label(type, id)} をクローズしました。`;
    // 別のチャットの分を番号で閉じた場合は、このセッションはまだ使う
    if (state?.type !== type || state.id !== id) return done;
    const { worktree } = target.meta;
    const propose = worktree && fs.existsSync(worktree)
      ? `このセッションのアーカイブと、ワークツリー ${worktree} の削除を提案すること。未コミットの変更や main に未マージのコミットがあるなど、削除が望ましくない場合は、削除を提案せずにその理由を伝える。\n削除に同意されたら、アーカイブより先に行う(ExitWorktree ツールで削除できなければ、メインのフォルダから git worktree remove)。アーカイブに同意されたら`
      : 'このセッションのアーカイブを提案すること。ユーザーが同意したら';
    return `${done}\n${propose}、mcp__ccd_session_mgmt__archive_session ツールが使えるなら session_id "self" で呼び出す。未コミットの変更があれば、提案と一緒に伝える。`;
  }

  if (type === 'issue') {
    const tryRef = args.match(/tries\/0*(\d+)\.md/);
    const text = args.replace(/@?\S*tries\/\d+\.md/g, ' ').trim();
    let title = titleFrom(text);

    // Try は作業の場。相談は別のチャットで始めてもらう。
    if (state?.type === 'try') {
      state.turn = [];
      writeSession(project, input.session_id, state);
      record('try', state.id);
      const next = `/issue @${docPath(project, 'try', state.id)}${text ? ` ${text}` : ''}`;
      return [
        `[focus] ここは ${label('try', state.id)} のチャットなので、Issue は作成していません。このチャットではその相談を始めないこと。`,
        '別の新しいチャットで開始するようユーザーに案内し、次の入力をコードブロックでそのまま表示してください。',
        next,
      ].join('\n');
    }

    const parent = state?.type === 'issue' ? state.id : null;
    const source = tryRef && readDoc(project, 'try', Number(tryRef[1]));
    if (!title && source) title = source.meta.title;
    const doc = createDoc(project, 'issue', { title, parent, ...(source && { try: source.meta.id }) });
    if (parent === null) {
      bind(doc.id);
      record('issue', doc.id);
      const related = source ? `\n関連Try: ${docPath(project, 'try', source.meta.id)} を読んでください。` : '';
      return `[focus] ${label('issue', doc.id)} を作成しました。以降の発言と返答は自動で ${docPath(project, 'issue', doc.id)} に追記されます(自分で書き込まないこと)。${related}\n${titleGuide('issue', doc.id)}`;
    }
    // サブIssue: このセッションは親のまま。フォーク先で attach する。
    state.turn = [];
    writeSession(project, input.session_id, state);
    record('issue', parent, { append: entry(USER, `${prompt}\n\n→ サブIssue #${doc.id} を作成`) });
    return [
      `[focus] ${label('issue', parent)} のサブとして ${label('issue', doc.id)} を作成しました。`,
      ...forkGuide('issue', doc.id),
      'このセッションではサブIssueの中身を話し始めないこと。',
    ].join('\n');
  }

  // try
  const issueRef = args.match(/issues\/0*(\d+)\.md/) || args.match(/(?:^|\s)#(\d+)\b/);
  const text = args.replace(/@?\S*issues\/\d+\.md|(^|\s)#\d+\b/g, ' ').trim();
  let title = titleFrom(text);

  // 番号の指定がなければ、開いている Issue か、開いている Try の親 Issue に紐付ける
  let issue = issueRef ? Number(issueRef[1]) : null;
  if (issue !== null && !readDoc(project, 'issue', issue)) issue = null;
  if (issue === null && state?.type === 'issue') issue = state.id;
  if (issue === null && state?.type === 'try') issue = readDoc(project, 'try', state.id)?.meta.issue ?? null;
  if (!title && issue !== null) title = readDoc(project, 'issue', issue).meta.title;
  const doc = createDoc(project, 'try', { title, issue, branch: '', worktree: '' });
  const related = issue !== null ? `関連Issue: ${docPath(project, 'issue', issue)}` : '';

  // Issue や Try のセッションはそのまま。新しい Try はフォーク先で attach する。
  if (state) {
    record('try', doc.id);
    state.turn = [];
    writeSession(project, input.session_id, state);
    record(state.type, state.id, { append: entry(USER, `${prompt}\n\n→ Try #${doc.id} を作成`) });
    return [
      `[focus] ${label('try', doc.id)} を作成しました。${related}`,
      ...forkGuide('try', doc.id),
      'このセッションではその作業を始めないこと。',
    ].join('\n');
  }

  bind(doc.id);
  record('try', doc.id);
  const lines = [
    `[focus] ${label('try', doc.id)} を作成しました。以降の発言と返答は自動で ${docPath(project, 'try', doc.id)} に追記されます(自分で書き込まないこと)。`,
    titleGuide('try', doc.id),
  ];
  if (related) lines.push(`${related} を読んでください。`);
  if (inGit(input.cwd)) lines.push(worktreeGuide(doc.id));
  return lines.join('\n');
}

/** 直近の発言より後の、Claude の本文テキストを順に返す */
function turnTexts(transcriptPath) {
  let lines;
  try {
    lines = fs.readFileSync(transcriptPath, 'utf8').split('\n');
  } catch {
    return [];
  }
  let texts = [];
  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.isSidechain) continue;
    const content = row.message?.content;
    if (row.type === 'user' && !row.isMeta) {
      if (typeof content === 'string' || content?.some((b) => b.type === 'text')) texts = [];
    } else if (row.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) if (b.type === 'text' && b.text.trim()) texts.push(b.text);
    }
  }
  return texts;
}

/** Issue のチャットでは、発言の時点の状態を控えておく */
function remember(input) {
  const project = openProject(input.cwd);
  const state = readSession(project, input.session_id);
  if (state?.type === 'issue') writeSession(project, input.session_id, { ...state, snapshot: snapshot(input.cwd) });
}

/** この発言の間に変更が残っていれば、Claude に戻すか Try に回すよう伝える */
function checkChanges(input, state) {
  // stop_hook_active は指摘した後の応答。繰り返さない
  if (state.type !== 'issue' || input.stop_hook_active || !state.snapshot) return null;
  const files = leftovers(state.snapshot, snapshot(input.cwd));
  if (!files.length) return null;
  return [
    `[focus] Issue のチャットで変更が残っています: ${files.slice(0, 10).join(', ')}`,
    '調査のための一時的な変更なら元に戻してください。残すべき実作業なら、「/try」(会話をフォークして始まる)に回すようユーザーに案内してください。',
    '調査がまだ続いている場合や、自分が行った変更でない場合は、そのことを一言伝えるだけでかまいません。',
  ].join('\n');
}

export function onStop(input) {
  const project = openProject(input.cwd);
  const state = readSession(project, input.session_id) || adopt(project, input);
  if (!state) return;
  const reason = checkChanges(input, state);
  const seen = new Set(state.turn);
  const fresh = [];
  for (const text of [...turnTexts(input.transcript_path), input.last_assistant_message || '']) {
    if (!text.trim() || seen.has(hash(text))) continue;
    seen.add(hash(text));
    fresh.push(text.trim());
  }

  const meta = {};
  if (state.type === 'try') {
    const branch = git(input.cwd, ['branch', '--show-current']);
    const top = git(input.cwd, ['rev-parse', '--show-toplevel']);
    // メインのフォルダにいる間はブランチもワークツリーも記録しない
    if (top && fs.realpathSync(top) !== project.folder) Object.assign(meta, { branch, worktree: top });
  }
  if (!fresh.length && !Object.keys(meta).length) return reason;
  updateDoc(project, state.type, state.id, {
    meta,
    append: fresh.length ? entry(ASSISTANT, fresh.join('\n\n')) : '',
    messages: fresh.length ? 1 : 0,
  });
  writeSession(project, input.session_id, { ...state, turn: [...seen] });
  return reason;
}

export async function runHook() {
  // 何があっても会話を止めない
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    const input = JSON.parse(raw);
    if (input.agent_id) return;
    if (input.hook_event_name === 'UserPromptSubmit') {
      const context = onPrompt(input);
      remember(input);
      if (context) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
        }));
      }
    } else if (input.hook_event_name === 'Stop') {
      const reason = onStop(input);
      if (reason) process.stdout.write(JSON.stringify({ decision: 'block', reason }));
    }
  } catch (e) {
    process.stderr.write(`focus hook: ${e.message}\n`);
  }
}
