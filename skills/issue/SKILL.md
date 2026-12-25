---
name: issue
description: focus の Issue(会話の記録)を作成する。サブIssueの作成、紐付け、題名の変更、クローズ、破棄も行う。
argument-hint: "[タイトル | attach 番号 | rename 題名 | close | discard]"
disable-model-invocation: true
---

<!-- focus-skill -->

作成と記録は focus のフックが済ませている。コンテキストの `[focus]` で始まる指示に従い、短く応答する。

- Issue のファイルを自分で作成・編集しない。
- ここは相談の場。調査のための一時的な変更はよいが、本格的な実装もコミットもせず `/try` に回す。
- `[focus]` の指示が無い場合は、フックが動いていないので `focus` コマンドを実行するようユーザーに伝える。

$ARGUMENTS
