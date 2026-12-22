import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { docPath, listDocs, readDoc } from './store.js';

const page = new URL('./web.html', import.meta.url);

export function summary(project) {
  const activity = {};
  const collect = (type) =>
    listDocs(project, type).map(({ meta, body }) => {
      for (const [, day] of body.matchAll(/^## (?:👤|🤖) (\d{4}-\d{2}-\d{2}) \d{2}:\d{2}$/gmu)) {
        activity[day] = (activity[day] || 0) + 1;
      }
      return { ...meta, path: docPath(project, type, meta.id) };
    });
  return { folder: project.folder, dir: project.dir, issues: collect('issue'), tasks: collect('task'), activity };
}

// ブラウザは http のページから file:// を開けないので、サーバー側で開く
function openFolder(dir) {
  const command = { darwin: 'open', win32: 'explorer' }[process.platform] || 'xdg-open';
  spawn(command, [dir], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

export function createServer(project, opener = openFolder) {
  return http.createServer((req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, {
        'content-type': `${type}; charset=utf-8`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(body);
    };
    // 会話の中身を返すので、ローカル以外の Host は拒否する
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return send(403, 'text/plain', 'forbidden');

    const { pathname } = new URL(req.url, 'http://localhost');
    const target = req.method === 'POST' && pathname.match(/^\/api\/open\/(folder|dir)$/);
    if (target) {
      // 独自ヘッダーは別サイトから勝手に送れないので、このページからの操作に限られる
      if (req.headers['x-focus'] !== '1') return send(403, 'text/plain', 'forbidden');
      // まだ何も記録していなければ保存先は存在しない
      if (!fs.existsSync(project[target[1]])) return send(404, 'text/plain', 'not found');
      opener(project[target[1]]);
      return send(200, 'text/plain', 'ok');
    }
    if (pathname === '/') return send(200, 'text/html', fs.readFileSync(page));
    if (pathname === '/api/summary') return send(200, 'application/json', JSON.stringify(summary(project)));
    const match = pathname.match(/^\/api\/(issue|task)\/(\d+)$/);
    const doc = match && readDoc(project, match[1], Number(match[2]));
    if (doc) return send(200, 'application/json', JSON.stringify(doc));
    return send(404, 'text/plain', 'not found');
  });
}

/** 使用中なら次のポートを試す */
export function listen(server, port, tries = 20) {
  return new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e.code === 'EADDRINUSE' && tries > 0) resolve(listen(server, port + 1, tries - 1));
      else reject(e);
    });
    server.listen(port, '127.0.0.1', () => {
      server.removeAllListeners('error');
      server.removeAllListeners('listening');
      resolve(server.address().port);
    });
  });
}
