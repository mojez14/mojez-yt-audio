// mojez-yt-audio: YouTube audio resolver + proxy for the mojez site.
// Runs yt-dlp with the bgutil PO-token provider (local server on 127.0.0.1:4416).
import { spawn, execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const PORT = process.env.PORT || 7860;
const POT_PORT = 4416;
const YTDLP = process.env.YTDLP_BIN || 'yt-dlp';

// --- start POT server ---
const POT_DIR = process.env.POT_DIR || '/opt/potsrv';
const pot = spawn('node', [`${POT_DIR}/build/main.js`, '--host', '127.0.0.1'], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
pot.on('exit', (c) => console.error('pot server exited', c));

async function pingPot() {
  try {
    const r = await fetch(`http://127.0.0.1:${POT_PORT}/ping`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

// --- resolve cache: videoId -> {url, title, duration, exp} ---
const cache = new Map();

function runYtDlp(args, timeoutMs = 90000) {
  return execFileP(YTDLP, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
}

async function resolveAudio(videoId) {
  const hit = cache.get(videoId);
  if (hit && hit.exp > Date.now()) return hit;
  const watch = `https://www.youtube.com/watch?v=${videoId}`;
  const common = ['--no-playlist', '--no-warnings', '--no-color',
    '--extractor-args', 'youtube:fetch_pot=always',
    '-f', 'bestaudio[ext=m4a]/bestaudio'];
  const { stdout } = await runYtDlp([...common, '-J', watch]);
  const info = JSON.parse(stdout);
  const fmt = (info.requested_formats && info.requested_formats[0]) || info;
  const url = fmt.url || '';
  const title = info.title || '';
  const duration = info.duration_string || '';
  if (!url.startsWith('http')) throw new Error('no url from yt-dlp');
  const entry = { url, title, duration, exp: Date.now() + 5 * 3600 * 1000 };
  cache.set(videoId, entry);
  return entry;
}

async function search(q, limit = 10) {
  const { stdout } = await runYtDlp([
    '--no-playlist', '--no-warnings', '--no-color', '--flat-playlist',
    '--print', '%(id)s\t%(title)s\t%(duration_string)s',
    `ytsearch${limit}:${q}`,
  ], 60000);
  return stdout.trim().split('\n').filter(Boolean).map((l) => {
    const [id, title, dur] = l.split('\t');
    return { id, title, duration: dur || '' };
  });
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
}

const server = http.createServer(async (req, res) => {
  cors(res);
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (u.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, pot: await pingPot() }));
  }

  if (u.pathname === '/search') {
    try {
      const q = u.searchParams.get('q') || '';
      if (!q.trim()) throw new Error('missing q');
      const items = await search(q, Math.min(+(u.searchParams.get('n') || 10), 15));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(e.message || e) }));
    }
  }

  if (u.pathname === '/resolve') {
    try {
      const id = u.searchParams.get('id') || '';
      const meta = await resolveAudio(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id, title: meta.title, duration: meta.duration }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(e.message || e) }));
    }
  }

  if (u.pathname === '/audio') {
    const id = u.searchParams.get('id') || '';
    try {
      const meta = await resolveAudio(id);
      const headers = {};
      if (req.headers.range) headers.Range = req.headers.range;
      const upstream = await fetch(meta.url, { headers, signal: AbortSignal.timeout(30000) });
      if (!upstream.ok && upstream.status !== 206) {
        cache.delete(id);
        res.writeHead(502, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: `upstream ${upstream.status}` }));
      }
      const pass = {};
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = upstream.headers.get(h);
        if (v) pass[h] = v;
      }
      res.writeHead(upstream.status, pass);
      const reader = upstream.body.getReader();
      const pump = async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(value)) await new Promise((r) => res.once('drain', r));
        }
        res.end();
      };
      req.on('close', () => reader.cancel().catch(() => {}));
      pump().catch(() => { try { res.end(); } catch {} });
      return;
    } catch (e) {
      cache.delete(id);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(e.message || e) }));
    }
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(PORT, '0.0.0.0', () => console.log(`listening on ${PORT}`));
