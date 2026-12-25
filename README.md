# focus

会話(Issue)と作業(Try)を Markdown で残す CLI。

```bash
npm link
```

```bash
focus
```

`focus` は初回にスキル(`/issue` `/try`)とフックを `~/.claude` に入れ、このフォルダのダッシュボードを起動します。

## Claude での使い方(セッションの中で入力)

| 入力 | 内容 |
| --- | --- |
| `/issue タイトル` | Issue を作成。Issue のセッション中ならサブIssue |
| `/try #1 タイトル` | Try を作成(`#1` は関連 Issue、省略可)。Issue や Try のセッション中なら会話をフォーク |
| `/issue attach 2` | このセッションを既存の Issue に紐付け(`try` も同様) |
| `/issue rename 新しい題名` | 題名を変更(`try` も同様)。`rename #2 新しい題名` で番号指定 |
| `/issue close` | クローズ(`try` も同様)。`close #2` で番号指定。Try ではワークツリーの削除も提案 |
| `/issue discard` | なかったことにする。ファイルを削除(元に戻せない)。`try` や番号指定も `close` と同様 |

Issue のチャットで `/try` を入力すると、その Issue の Try を作って会話をフォークします。Try のチャットで `/try` を入力した場合は、同じ親 Issue の Try になります。Try のチャットで `/issue` を入力すると Issue は作らず、新しいチャットで入力する `/issue @Tryのパス` を案内します。

`/issue` か `/try` を入力したセッションだけが、発言と返答を自動で追記されます。

## フローの案内

- 紐付いていないチャットでは、内容に応じて Issue や Try を案内します(`focus` を起動したことのあるフォルダのみ)。
- Issue のチャットでは、関係ない話は別の Issue へ、実作業は Try へ案内します。

## 保存先

`~/.focus/[フォルダ名-ハッシュ]/` の `issues/` と `tries/`。番号は Issue と Try で通しです。ワークツリーからも同じ場所になります。
