// lib/exec.js 与 lib/xhs-mcp/client.js 的安全加固测试
// - runProcess：裸命令名解析失败立即报错（不进入 spawn）
// - xhs-mcp client：仅允许 http/https 协议（内网地址属正常用法，不拦）
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { runProcess, resolveExecutable } = require('../lib/exec');
const xhsClient = require('../lib/xhs-mcp/client');

test('runProcess: 不存在的裸命令立即报错，不 spawn', async () => {
  await assert.rejects(
    () => runProcess('definitely-not-a-real-cmd-xyz', []),
    /未找到可执行文件/,
  );
});

test('runProcess: 裸命令 node 解析为绝对路径后正常执行', async () => {
  const resolved = resolveExecutable('node');
  assert.ok(resolved && require('path').isAbsolute(resolved));
  const { stdout } = await runProcess('node', ['-e', 'process.stdout.write("ok")']);
  assert.equal(stdout, 'ok');
});

test('runProcess: 绝对路径不存在时由 spawn error 兜底', async () => {
  await assert.rejects(() => runProcess('/nonexistent/bin/xyz-abc', []));
});

test('xhs-mcp client: 拒绝非 http/https 协议', async () => {
  await assert.rejects(() => xhsClient.health('file:///etc/passwd'), /仅支持 http\/https/);
  await assert.rejects(() => xhsClient.health('gopher://127.0.0.1/'), /仅支持 http\/https/);
});

test('xhs-mcp client: 非法 baseUrl 报清晰错误', async () => {
  await assert.rejects(() => xhsClient.health('not a url at all'), /baseUrl 非法/);
});

test('xhs-mcp client: 内网 http 地址不被拦（连接失败但不是协议错误）', async () => {
  // 127.0.0.1:1 必然连不上；断言报错不是协议拦截
  await assert.rejects(
    () => xhsClient.health('http://127.0.0.1:1'),
    (err) => !/仅支持 http\/https/.test(err.message),
  );
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { serveStatic } = require('../lib/static');

function invokeServeStatic(rootDir, pathname) {
  return new Promise((resolve) => {
    let statusCode = 0;
    let headers = {};
    const res = {
      writeHead(code, hdrs) {
        statusCode = code;
        headers = hdrs || {};
      },
      end(body) {
        resolve({ statusCode, headers, body: Buffer.isBuffer(body) ? body.toString('utf8') : String(body || '') });
      },
    };
    serveStatic(rootDir, res, pathname);
  });
}

test('serveStatic: 仅放行公开前端静态资源，拒绝 .env、后端源码与越权符号链接', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insprira-static-test-'));
  const outsideFile = path.join(os.tmpdir(), `insprira-secret-${Date.now()}.txt`);
  try {
    fs.mkdirSync(path.join(rootDir, 'css'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'js', 'pages'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'vendor'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'lib'), { recursive: true });

    fs.writeFileSync(path.join(rootDir, 'index.html'), '<html>ok</html>');
    fs.writeFileSync(path.join(rootDir, 'css', 'styles.css'), 'body{}');
    fs.writeFileSync(path.join(rootDir, 'js', 'app.js'), 'export default 1;');
    fs.writeFileSync(path.join(rootDir, 'js', 'pages', 'settings.js'), 'export const x = 2;');
    fs.writeFileSync(path.join(rootDir, 'vendor', 'manrope-latin.woff2'), 'woff2bytes');
    fs.writeFileSync(path.join(rootDir, '.env'), 'LLM_API_KEY=synthetic_secret_123\n');
    fs.writeFileSync(path.join(rootDir, 'server.js'), 'console.log("backend");');
    fs.writeFileSync(path.join(rootDir, 'lib', 'env.js'), 'module.exports = {};');
    fs.writeFileSync(path.join(rootDir, 'package.json'), '{"name":"insprira"}');
    fs.writeFileSync(outsideFile, 'OUTSIDE_SECRET');
    fs.symlinkSync(outsideFile, path.join(rootDir, 'js', 'leak.js'));

    // Allowed public frontend assets return 200 with expected MIME types
    const home = await invokeServeStatic(rootDir, '/');
    assert.equal(home.statusCode, 200);
    assert.match(home.headers['Content-Type'], /text\/html/);

    const idx = await invokeServeStatic(rootDir, '/index.html');
    assert.equal(idx.statusCode, 200);

    const css = await invokeServeStatic(rootDir, '/css/styles.css');
    assert.equal(css.statusCode, 200);
    assert.match(css.headers['Content-Type'], /text\/css/);

    const appJs = await invokeServeStatic(rootDir, '/js/app.js');
    assert.equal(appJs.statusCode, 200);
    assert.match(appJs.headers['Content-Type'], /application\/javascript/);

    const nestedJs = await invokeServeStatic(rootDir, '/js/pages/settings.js');
    assert.equal(nestedJs.statusCode, 200);

    const font = await invokeServeStatic(rootDir, '/vendor/manrope-latin.woff2');
    assert.equal(font.statusCode, 200);
    assert.equal(font.headers['Content-Type'], 'font/woff2');

    // Sensitive backend files, dotfiles, encoded traversal, directories, and escaping symlinks return 404
    for (const blockedPath of [
      '/.env',
      '/%2eenv',
      '/server.js',
      '/lib/env.js',
      '/package.json',
      '/js/../.env',
      '/js/%2e%2e/.env',
      '/css/',
      '/js/leak.js',
      '/js/missing.js',
    ]) {
      const r = await invokeServeStatic(rootDir, blockedPath);
      assert.equal(r.statusCode, 404, `expected 404 for ${blockedPath}, got ${r.statusCode}`);
      assert.doesNotMatch(r.body, /synthetic_secret_123|OUTSIDE_SECRET|backend/);
    }
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});
