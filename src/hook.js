// Claude Code のフック。/issue /task を始めたセッションの発言と返答を追記する。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import {
  createDoc, docPath, entry, git, openProject, readDoc, readSession, updateDoc, writeSession,
} from './store.js';

const USER = '👤';
const ASSISTANT = '🤖';
// 人の発言ではない自動投稿
const AUTOMATED = /^<(agent-message|task-notification|side-sessions-event|ci-monitor-event|system-reminder)\b/;
const COMMAND = /^\/(issue|task)(?=\s|$)([\s\S]*)$/;

// 別セッションから開始されたチャットでは、最初の入力がこの前置きに包まれて届く
const HANDOFF = /Task \(from the session that started this one\):\s*\/(issue|task) attach #?(\d+)\s*$/;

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
const label = (type, id) => `${type === 'issue' ? 'Issue' : 'Task'} #${id}`;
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
    if (!state) return null;
    state.turn = [];
    writeSession(project, input.session_id, state);
    if (!AUTOMATED.test(prompt)) {
      const doc = readDoc(project, state.type, state.id);
      const meta = doc && !doc.meta.title ? { title: titleFrom(prompt) } : {};
      updateDoc(project, state.type, state.id, { meta, append: entry(USER, prompt), messages: 1 });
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
    return `[focus] このセッションを ${label(type, id)} に紐付けました。内容: ${docPath(project, type, id)} を読んでから短く応答してください。`;
  }

  const close = args.match(/^close(?:\s+#?(\d+))?$/);
  if (close) {
    const id = close[1] ? Number(close[1]) : state?.type === type ? state.id : null;
    if (id === null) return `[focus] このセッションに紐付く ${type} はありません。番号を指定するようユーザーに伝えてください。`;
    if (!readDoc(project, type, id)) return `[focus] ${label(type, id)} が見つかりません。ユーザーに伝えてください。`;
    updateDoc(project, type, id, { meta: { status: 'closed' } });
    // 発言は、閉じた対象ではなくこのチャットの記録先に残す
    if (state) {
      state.turn = [];
      writeSession(project, input.session_id, state);
      record(state.type, state.id);
    }
    return `[focus] ${label(type, id)} をクローズしました。`;
  }

  if (type === 'issue') {
    const taskRef = args.match(/tasks\/0*(\d+)\.md/);
    let title = titleFrom(args.replace(/@?\S*tasks\/\d+\.md/g, ' '));

    // Task は作業の場。相談は別のチャットで始めてもらう。
    if (state?.type === 'task') {
      state.turn = [];
      writeSession(project, input.session_id, state);
      record('task', state.id);
      const next = `/issue @${docPath(project, 'task', state.id)}${title ? ` ${title}` : ''}`;
      return [
        `[focus] ここは ${label('task', state.id)} のチャットなので、Issue は作成していません。このチャットではその相談を始めないこと。`,
        '別の新しいチャットで開始するようユーザーに案内し、次の入力をコードブロックでそのまま表示してください。',
        next,
      ].join('\n');
    }

    const parent = state?.type === 'issue' ? state.id : null;
    const task = taskRef && readDoc(project, 'task', Number(taskRef[1]));
    if (!title && task) title = task.meta.title;
    const doc = createDoc(project, 'issue', { title, parent, ...(task && { task: task.meta.id }) });
    if (parent === null) {
      bind(doc.id);
      record('issue', doc.id);
      const related = task ? `\n関連Task: ${docPath(project, 'task', task.meta.id)} を読んでください。` : '';
      return `[focus] ${label('issue', doc.id)} を作成しました。以降の発言と返答は自動で ${docPath(project, 'issue', doc.id)} に追記されます(自分で書き込まないこと)。${related}`;
    }
    // サブIssue: このセッションは親のまま。フォーク先で attach する。
    state.turn = [];
    writeSession(project, input.session_id, state);
    record('issue', parent, { append: entry(USER, `${prompt}\n\n→ サブIssue #${doc.id} を作成`) });
    return [
      `[focus] ${label('issue', parent)} のサブとして ${label('issue', doc.id)} を作成しました。`,
      `会話をフォークしてください: mcp__ccd_session__start_session ツールが使えるなら context "fork"、prompt "/issue attach ${doc.id}" で呼び出す。`,
      `使えなければ、会話をフォークして最初に「/issue attach ${doc.id}」と入力するようユーザーに案内する。`,
      'このセッションではサブIssueの中身を話し始めないこと。',
    ].join('\n');
  }

  // task
  const issueRef = args.match(/issues\/0*(\d+)\.md/) || args.match(/(?:^|\s)#(\d+)\b/);
  let title = titleFrom(args.replace(/@?\S*issues\/\d+\.md|(^|\s)#\d+\b/g, ' '));

  // Issue は会話の場。作業は別のチャットで始めてもらう。
  if (state?.type === 'issue') {
    state.turn = [];
    writeSession(project, input.session_id, state);
    record('issue', state.id);
    const target = issueRef && readDoc(project, 'issue', Number(issueRef[1])) ? Number(issueRef[1]) : state.id;
    const next = `/task @${docPath(project, 'issue', target)}${title ? ` ${title}` : ''}`;
    return [
      `[focus] ここは ${label('issue', state.id)} のチャットなので、Task は作成していません。このチャットでは作業を始めないこと。`,
      '別の新しいチャットで開始するようユーザーに案内し、次の入力をコードブロックでそのまま表示してください。',
      next,
    ].join('\n');
  }

  let issue = issueRef ? Number(issueRef[1]) : null;
  if (issue !== null && !readDoc(project, 'issue', issue)) issue = null;
  if (!title && issue !== null) title = readDoc(project, 'issue', issue).meta.title;
  const doc = createDoc(project, 'task', { title, issue, branch: '', worktree: '' });
  bind(doc.id);
  record('task', doc.id);
  const lines = [
    `[focus] ${label('task', doc.id)} を作成しました。以降の発言と返答は自動で ${docPath(project, 'task', doc.id)} に追記されます(自分で書き込まないこと)。`,
  ];
  if (issue !== null) lines.push(`関連Issue: ${docPath(project, 'issue', issue)} を読んでください。`);
  if (git(input.cwd, ['rev-parse', '--is-inside-work-tree']) === 'true') {
    lines.push(`作業はメインとは別のワークツリーで行うこと。まだメインのフォルダにいる場合は、ファイルを変更する前にワークツリー(ブランチ名 focus/task-${doc.id})を作って移動する。`);
  }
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

export function onStop(input) {
  const project = openProject(input.cwd);
  const state = readSession(project, input.session_id) || adopt(project, input);
  if (!state) return;
  const seen = new Set(state.turn);
  const fresh = [];
  for (const text of [...turnTexts(input.transcript_path), input.last_assistant_message || '']) {
    if (!text.trim() || seen.has(hash(text))) continue;
    seen.add(hash(text));
    fresh.push(text.trim());
  }

  const meta = {};
  if (state.type === 'task') {
    const branch = git(input.cwd, ['branch', '--show-current']);
    const top = git(input.cwd, ['rev-parse', '--show-toplevel']);
    // メインのフォルダにいる間はブランチもワークツリーも記録しない
    if (top && fs.realpathSync(top) !== project.folder) Object.assign(meta, { branch, worktree: top });
  }
  if (!fresh.length && !Object.keys(meta).length) return;
  updateDoc(project, state.type, state.id, {
    meta,
    append: fresh.length ? entry(ASSISTANT, fresh.join('\n\n')) : '',
    messages: fresh.length ? 1 : 0,
  });
  writeSession(project, input.session_id, { ...state, turn: [...seen] });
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
      if (context) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
        }));
      }
    } else if (input.hook_event_name === 'Stop') {
      onStop(input);
    }
  } catch (e) {
    process.stderr.write(`focus hook: ${e.message}\n`);
  }
}
