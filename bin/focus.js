#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runHook } from '../src/hook.js';
import { install } from '../src/install.js';
import { createServer, listen } from '../src/server.js';
import { ensureProject, openProject } from '../src/store.js';

const HELP = `使い方: focus [--port 4747] [--yes]

このフォルダの Issue と Try を表示するローカル Web サーバーを起動します。
  --port     ポート番号(使用中なら次の番号)
  --yes      確認せずにスキルとフックをインストール`;

if (process.argv[2] === 'hook') {
  await runHook();
} else {
  try {
    const { values } = parseArgs({
      options: {
        port: { type: 'string', default: '4747' },
        yes: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
    if (values.help) {
      console.log(HELP);
    } else {
      await install({ yes: values.yes });
      const project = openProject(process.cwd());
      ensureProject(project);
      const port = await listen(createServer(project), Number(values.port));
      const url = `http://localhost:${port}`;
      console.log(`focus: ${url}\n保存先: ${project.dir}\n終了は Ctrl+C`);
    }
  } catch (e) {
    console.error(`focus: ${e.message}`);
    process.exitCode = 1;
  }
}
