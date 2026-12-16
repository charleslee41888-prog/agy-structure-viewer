import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp } from 'sidecar_sdk';
import { startCdpLinkHook } from './cdp-link-hook.mjs';
import { detectAndParse } from './parsers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.join(__dirname, 'index.html');
const DATA_DIR =
  process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-structure-viewer');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build']);

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function resolveVestaExe() {
  const cfg = loadConfig();
  const candidates = [
    process.env.VESTA_PATH,
    cfg.vestaPath,
    'D:\\VESTA-win64\\VESTA-win64\\VESTA.exe',
    'C:\\Program Files\\VESTA\\VESTA.exe',
    'C:\\VESTA\\VESTA.exe',
    '/Applications/VESTA/VESTA.app/Contents/MacOS/VESTA',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return '';
}

function isStructureFileName(name) {
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  if (ext === '.cif' || ext === '.xyz' || ext === '.extxyz' || ext === '.vasp') return true;
  if (lower === 'poscar' || lower === 'contcar') return true;
  if (/^(poscar|contcar)([._-].*)?$/.test(lower)) return true;
  return false;
}

function getCandidateRoots() {
  const cfg = loadConfig();
  const candidates = [
    process.env.ANTIGRAVITY_WORKSPACE_ROOT,
    process.env.WORKSPACE_ROOT,
    ...(Array.isArray(cfg.roots) ? cfg.roots : []),
    os.homedir(),
  ].filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const p of candidates) {
    const resolved = path.resolve(p);
    if (seen.has(resolved.toLowerCase())) continue;
    try {
      if (fs.statSync(resolved).isDirectory()) {
        seen.add(resolved.toLowerCase());
        out.push(resolved);
      }
    } catch {
      // ignore non-existent root
    }
  }
  return out;
}

function scanStructures(rootDir, { maxDepth = 4, maxFiles = 300 } = {}) {
  const results = [];
  function walk(dir, depth) {
    if (results.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name) && !ent.name.startsWith('.')) {
          walk(path.join(dir, ent.name), depth + 1);
        }
      } else if (ent.isFile() && isStructureFileName(ent.name)) {
        const full = path.join(dir, ent.name);
        try {
          const st = fs.statSync(full);
          results.push({
            name: ent.name,
            rel: path.relative(rootDir, full),
            path: full,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  walk(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

let openSeq = 0;
let pendingOpenPath = '';

function resolveInputPath(raw) {
  let s = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (!s) return '';
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      u.hash = '';
      u.search = '';
      s = fileURLToPath(u);
    } catch {
      s = s.replace(/^file:\/\/\/?/i, '').replace(/#.*$/, '').replace(/\?.*$/, '');
    }
  } else {
    s = s.replace(/#L?\d+(?:-L?\d+)?$/i, '');
  }
  const direct = path.resolve(s);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  for (const root of getCandidateRoots()) {
    const joined = path.resolve(root, s);
    if (fs.existsSync(joined) && fs.statSync(joined).isFile()) return joined;
  }
  // Fallback: suffix match across candidate roots (e.g. "flat/near/POSCAR")
  const normSuffix = s.replace(/\//g, '\\').toLowerCase().replace(/^[.\\]+/, '');
  if (normSuffix) {
    for (const root of getCandidateRoots()) {
      const files = scanStructures(root, { maxDepth: 6, maxFiles: 800 });
      const hit = files.find((f) => f.path.toLowerCase().endsWith('\\' + normSuffix) || f.name.toLowerCase() === normSuffix);
      if (hit) return hit.path;
    }
  }
  return '';
}

function queueOpenPath(raw) {
  const resolved = resolveInputPath(raw);
  if (!resolved) return false;
  pendingOpenPath = resolved;
  openSeq += 1;
  return true;
}

const app = new SidecarApp();

app.page('/', () => fs.readFileSync(INDEX_HTML_PATH, 'utf8'));

app.api('/api/open-file', async (data = {}) => {
  const ok = queueOpenPath(data?.path || '');
  return ok ? { ok: true, seq: openSeq, path: pendingOpenPath } : { ok: false, error: '未找到对应结构文件' };
});

app.api('/api/pending', async (data = {}) => {
  const since = Number(data?.since || 0);
  if (openSeq > since && pendingOpenPath) {
    return { ok: true, hasNew: true, seq: openSeq, path: pendingOpenPath };
  }
  return { ok: true, hasNew: false, seq: openSeq };
});

app.api('/api/roots', async () => {
  const vesta = resolveVestaExe();
  return {
    ok: true,
    roots: getCandidateRoots(),
    vestaPath: vesta || 'VESTA.exe',
    vestaAvailable: Boolean(vesta),
  };
});

app.api('/api/scan', async (data = {}) => {
  const dir = data?.dir ? path.resolve(String(data.dir)) : getCandidateRoots()[0];
  if (!dir || !fs.existsSync(dir)) {
    return { ok: false, error: '目录不存在' };
  }
  const files = scanStructures(dir, {
    maxDepth: Math.min(6, Math.max(1, Number(data?.maxDepth || 4))),
    maxFiles: 300,
  });
  return { ok: true, dir, files };
});

app.api('/api/read', async (data = {}) => {
  try {
    if (typeof data?.text === 'string' && data?.fileName) {
      const parsed = detectAndParse(String(data.fileName), data.text);
      return {
        ok: true,
        path: data.path ? String(data.path) : '',
        name: String(data.fileName),
        format: parsed.format,
        frames: parsed.frames,
      };
    }
    const filePath = path.resolve(String(data?.path || ''));
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: '文件不存在' };
    }
    const st = fs.statSync(filePath);
    if (!st.isFile()) return { ok: false, error: '目标不是文件' };
    if (st.size > MAX_FILE_BYTES) {
      return { ok: false, error: `文件过大 (${(st.size / 1024 / 1024).toFixed(1)} MB > 16 MB)` };
    }
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = detectAndParse(filePath, text);
    return {
      ok: true,
      path: filePath,
      name: path.basename(filePath),
      format: parsed.format,
      frames: parsed.frames,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

app.api('/api/open-vesta', async (data = {}) => {
  try {
    const vesta = resolveVestaExe();
    if (!vesta) {
      return { ok: false, error: '未找到 VESTA，请设置环境变量 VESTA_PATH 或在 plugin_data/agy-structure-viewer/config.json 中配置 vestaPath' };
    }
    const filePath = data?.path ? path.resolve(String(data.path)) : '';
    const args = filePath && fs.existsSync(filePath) ? [filePath] : [];
    const child = spawn(vesta, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true, launched: vesta, args };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

const stopHook = startCdpLinkHook({
  onOpenPath: (raw) => {
    const ok = queueOpenPath(raw);
    if (ok) console.log(`[structure-viewer] queued from chat link: ${pendingOpenPath}`);
  },
  log: (msg) => console.log(`[structure-viewer] ${msg}`),
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopHook();
    process.exit(0);
  });
}

app.run();
