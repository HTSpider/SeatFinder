// Dev only: serves the extension folder plus tools/ (the UI test harness) on http://localhost:5177
const http = require('http'), fs = require('fs'), path = require('path');
const roots = { '/tools/': path.join(__dirname), '/': path.join(__dirname, '..', 'extension') };
const types = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const prefix = url.startsWith('/tools/') ? '/tools/' : '/';
  const file = path.join(roots[prefix], url.slice(prefix.length) || 'app.html');
  if (!file.startsWith(roots[prefix])) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(5177, () => console.log('SeatFinder dev server on http://localhost:5177'));
