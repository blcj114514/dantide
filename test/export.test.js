import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

import { formatTaskExport } from '../src/export.js';

const run = promisify(execFile);

test('CSV handles Chinese text, quotes, newlines, and historical timestamps', () => {
  const comments = [
    { user: '小明', like: 3, content: '一行, "二行"\n继续', ctime: 0 },
    null,
    { user: '小红', content: '补全时间', ctime: 'invalid', publishedAt: '2026-12-03T08:00:00Z' },
  ];
  const output = formatTaskExport('fixture', 'comments', 'csv', comments);
  assert.equal(output.filename, 'fixture_comments.csv');
  assert.equal(output.rowCount, 2);
  assert.equal(output.content, '\ufeff用户,点赞,内容,时间,父评论\r\n小明,3,"一行, ""二行""\n继续",1970-01-01T00:00:00.000Z,\r\n小红,,补全时间,2026-12-03T08:00:00Z,');
});

test('Excel-compatible HTML escapes text and accepts invalid/missing data', () => {
  const output = formatTaskExport('fixture', 'danmaku', 'xls', [
    { time: 0, content: '<高分 & 好评>', sendTime: 'not a timestamp' },
  ]);
  assert.equal(output.filename, 'fixture_danmaku.xls');
  assert.equal(output.rowCount, 1);
  assert.match(output.content, /<td>0<\/td><td>&lt;高分 &amp; 好评&gt;<\/td><td><\/td><td><\/td><td><\/td>/);
  assert.equal(formatTaskExport('fixture', 'comments', 'csv', {}).rowCount, 0);
});

test('HTTP and CLI produce byte-identical CSV and Excel files for the same task', async (t) => {
  // Use a disposable project root so application startup never writes a
  // developer's config.json, logs, or task files during tests.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dantide-export-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.cp(fileURLToPath(new URL('../src', import.meta.url)), path.join(root, 'src'), { recursive: true });
  await fs.copyFile(fileURLToPath(new URL('../package.json', import.meta.url)), path.join(root, 'package.json'));
  const { createServer } = await import(pathToFileURL(path.join(root, 'src/http.js')).href);
  const id = 'test-export-' + randomUUID();
  const dir = path.join(root, 'data', id);
  const token = randomUUID();
  const previousToken = process.env.SMR_LOCAL_TOKEN;
  process.env.SMR_LOCAL_TOKEN = token;
  t.after(() => {
    if (previousToken === undefined) delete process.env.SMR_LOCAL_TOKEN;
    else process.env.SMR_LOCAL_TOKEN = previousToken;
  });

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'youtube_comments.json'), JSON.stringify([
    { user: '读者', like: 1, content: '第一条', publishedAt: '2026-12-03T00:00:00Z' },
    { user: '读者二', content: '第二条', ctime: 'not a timestamp' },
  ]));
  await fs.writeFile(path.join(dir, 'bilibili_danmaku.json'), JSON.stringify([
    { time: 0, content: '开场', sender: '匿名', pool: 0, sendTime: 1 },
  ]));

  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const [type, format, mediaType] of [
    ['comments', 'csv', 'text/csv'],
    ['danmaku', 'xls', 'application/vnd.ms-excel'],
  ]) {
    const filename = id + '_' + type + '.' + format;
    const file = path.join(root, filename);
    await run(process.execPath, ['src/main.js', '--export', id, type, format], { cwd: root });
    const res = await fetch(base + '/api/tasks/' + id + '/export?type=' + type + '&format=' + format, {
      headers: { 'x-smr-token': token },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), mediaType + '; charset=utf-8');
    assert.equal(res.headers.get('content-disposition'), "attachment; filename*=UTF-8''" + filename);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), await fs.readFile(file));
  }
});
