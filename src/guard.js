// focus の流れを守ってもらうための案内
import { listDocs, readDoc } from './store.js';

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
    '- ここは情報の整理・調査・確認の場。本格的な実装もコミットもしない。調査のための一時的な変更はよいが、終わったら元に戻す。実作業は「/try」(会話をフォークして始まる)に回すよう案内する。',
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
