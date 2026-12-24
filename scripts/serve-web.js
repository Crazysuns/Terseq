/**
 * serve-web.js — 为平板 / 浏览器模式提供静态服务
 * 用法：npm run serve:web
 * iPad 与电脑在同一局域网时，用 Safari 打开终端里打印的地址。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const root = path.join(__dirname, '..');
const port = Number(process.env.PORT) || 5173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, body, type) {
  res.writeHead(status, { 'Content-Type': type || 'text/plain; charset=utf-8' });
  res.end(body);
}

http
  .createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch (err) {
      return send(res, 400, 'Bad Request');
    }
    if (pathname === '/') pathname = '/renderer/index.html';
    const target = path.normalize(path.join(root, pathname));
    if (!target.startsWith(root)) return send(res, 403, 'Forbidden');
    fs.readFile(target, (err, data) => {
      if (err) return send(res, 404, 'Not Found');
      send(res, 200, data, MIME[path.extname(target).toLowerCase()] || 'application/octet-stream');
    });
  })
  .listen(port, '0.0.0.0', () => {
    console.log(`Typora Plus Web: http://localhost:${port}/`);
    Object.values(os.networkInterfaces())
      .flat()
      .filter((item) => item && item.family === 'IPv4' && !item.internal)
      .forEach((item) => console.log(`  iPad / 平板访问: http://${item.address}:${port}/`));
  });
