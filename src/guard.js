// focus の流れを守ってもらうための案内と、Issue 中に残った変更の検出
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git, listDocs, readDoc } from './store.js';

const openList = (project) =>
  ['issue', 'try']
    .flatMap((type) => listDocs(project, type)
      .filter((d) => d.meta.status !== 'closed')
      .slice(-15)
      .map((d) => `- ${type === 'issue' ? 'Issue' : 'Try'} #${d.meta.id} ${d.meta.title || '(無題)'}`))
    .join('\n') || '- (なし)';

export function issueGuide(project, id) {
  const title = readDoc(project, 'issue', id)?.meta.title || '(無題)';
  return [
    `[focus] このチャットは Issue #${id}「${title}」です。`,
    '- ここは情報の整理・調査・確認の場。本格的な実装はしない。調査のための一時的な変更はよいが、終わったら元に戻す。実作業は「/try」(会話をフォークして始まる)に回すよう案内する。',
    '- この Issue と関係ない話が始まったら、新しいチャットで「/issue タイトル」か、既存のものなら「/issue attach 番号」を案内する。',
    '未完了の一覧:',
    openList(project),
  ].join('\n');
}

export function unboundGuide(project) {
  return [
    '[focus] このチャットは Issue にも Try にも紐付いていません(記録されません)。',
    '- 相談や作業の内容なら、まだ案内していない場合に一度だけ案内する。挨拶や一言の質問には不要。',
    '- 「/issue タイトル」(状況の整理・相談)、「/try タイトル」(試す作業)、既存のものは「/issue attach 番号」「/try attach 番号」。',
    '- 作業を始めようとしていても Try と決めつけず、まず Issue で状況を把握する選択肢も示す。',
    '未完了の一覧:',
    openList(project),
  ].join('\n');
}

/** 現在のコミットと、未コミットのファイルの内容を控える */
export function snapshot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const list = (args) => git(top, ['-c', 'core.quotepath=false', ...args]).split('\n').filter(Boolean);
  const files = {};
  const changed = [
    ...list(['diff', '--name-only', 'HEAD']),
    ...list(['ls-files', '--others', '--exclude-standard']),
  ];
  for (const file of changed) {
    if (file.startsWith('.claude/')) continue;
    try {
      files[file] = createHash('sha1').update(fs.readFileSync(path.join(top, file))).digest('hex');
    } catch {
      files[file] = 'deleted';
    }
  }
  return { head: git(top, ['rev-parse', 'HEAD']), files };
}

/** 控えた時点から増えた変更。元に戻したものは含まない */
export function leftovers(before, after) {
  if (!before || !after) return [];
  const files = Object.keys(after.files).filter((f) => before.files[f] !== after.files[f]);
  return before.head === after.head ? files : [...files, '(新しいコミット)'];
}
