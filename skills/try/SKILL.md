---
name: try
description: focus の Try(作業の記録)を作成し、別ワークツリーで作業を始める。
argument-hint: "[#Issue番号] [タイトル | attach 番号 | rename 題名 | close | discard]"
disable-model-invocation: true
---

<!-- focus-skill -->

作成と記録は focus のフックが済ませている。コンテキストの `[focus]` で始まる指示に従う。

- Try のファイルを自分で作成・編集しない。
- ワークツリーが必要な場合は、EnterWorktree ツールがあればそれを使い、無ければ `git worktree add` で作成する。
- `[focus]` の指示が無い場合は、フックが動いていないので `focus` コマンドを実行するようユーザーに伝える。

$ARGUMENTS
