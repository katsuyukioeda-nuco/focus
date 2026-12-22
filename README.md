# focus

会話(Issue)と作業(Task)を Markdown で残す CLI。

```bash
npm link
```

```bash
focus
```

`focus` は初回にスキル(`/issue` `/task`)とフックを `~/.claude` に入れ、このフォルダのダッシュボードを起動します。

## Claude での使い方(セッションの中で入力)

| 入力 | 内容 |
| --- | --- |
| `/issue タイトル` | Issue を作成。Issue のセッション中ならサブIssue |
| `/task #1 タイトル` | Task を作成(`#1` は関連 Issue、省略可) |
| `/issue attach 2` | このセッションを既存の Issue に紐付け(`task` も同様) |
| `/issue close` | クローズ(`task` も同様)。`close #2` で番号指定 |

Issue のチャットで `/task` を入力すると Task は作らず、新しいチャットで入力する `/task @Issueのパス` を案内します。Task のチャットで `/issue` を入力した場合も同様に `/issue @Taskのパス` を案内します。

`/issue` か `/task` を入力したセッションだけが、発言と返答を自動で追記されます。

## 保存先

`~/.focus/[フォルダ名-ハッシュ]/` の `issues/` と `tasks/`。ワークツリーからも同じ場所になります。
