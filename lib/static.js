// 静态文件服务：路径穿越防护 + MIME 映射
// 不依赖任何模块状态
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const PUBLIC_FILES = new Set(['index.html']);
const PUBLIC_DIRS = new Set(['css', 'js', 'vendor']);

function isAllowedPublicPath(relPosix) {
  if (PUBLIC_FILES.has(relPosix)) return true;
  const segments = relPosix.split('/');
  if (segments.length < 2) return false;
  if (!PUBLIC_DIRS.has(segments[0])) return false;
  return segments.every((seg) => seg && seg !== '.' && seg !== '..' && !seg.startsWith('.'));
}

function sendNotFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

function serveStatic(rootDir, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname || '/');
  } catch {
    sendNotFound(res);
    return;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    sendNotFound(res);
    return;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!isAllowedPublicPath(relative)) {
    sendNotFound(res);
    return;
  }
  const resolvedRoot = path.resolve(rootDir);
  const filePath = path.resolve(resolvedRoot, relative);
  if (filePath !== resolvedRoot && !filePath.startsWith(`${resolvedRoot}${path.sep}`)) {
    sendNotFound(res);
    return;
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    sendNotFound(res);
    return;
  }
  fs.realpath(filePath, (realErr, realFile) => {
    if (realErr || (realFile !== realRoot && !realFile.startsWith(`${realRoot}${path.sep}`))) {
      sendNotFound(res);
      return;
    }
    fs.stat(realFile, (statErr, stat) => {
      if (statErr || !stat.isFile()) {
        sendNotFound(res);
        return;
      }
      const mime = MIME[path.extname(realFile).toLowerCase()] || 'application/octet-stream';
      fs.readFile(realFile, (error, content) => {
        if (error) {
          sendNotFound(res);
          return;
        }
        res.writeHead(200, { 'Content-Type': mime });
        res.end(content);
      });
    });
  });
}

module.exports = { serveStatic, MIME, PUBLIC_FILES, PUBLIC_DIRS, isAllowedPublicPath };
