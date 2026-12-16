import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function getDevToolsPortFile() {
  if (process.env.ANTIGRAVITY_CDP_PORT_FILE) return process.env.ANTIGRAVITY_CDP_PORT_FILE;
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.win32.join(process.env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort');
  }
  return path.posix.join(home, '.config', 'Antigravity', 'DevToolsActivePort');
}

function connectCdp(wsUrl, onBinding) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;

    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });

    ws.addEventListener('open', () => resolve({ ws, send }));
    ws.addEventListener('error', (e) => reject(new Error(e?.message || 'CDP WebSocket error')));
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          const { res, rej } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
          else res(msg.result);
        } else if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agyStructOpen') {
          onBinding(String(msg.params.payload || ''));
        }
      } catch {
        // ignore malformed message
      }
    });
    ws.addEventListener('close', () => {
      for (const { rej } of pending.values()) rej(new Error('CDP closed'));
      pending.clear();
    });
  });
}

const INJECT_SOURCE = `(() => {
  if (window.__agyStructHookInstalled) return;
  window.__agyStructHookInstalled = true;

  const STRUCT_RE = /(?:^|[\\\\/])(?:poscar|contcar)(?:[._-][^\\\\/#?]*)?$|\.(?:vasp|cif|xyz|extxyz)(?:[#?].*)?$/i;

  function cleanTarget(raw) {
    return String(raw || '').trim().split('#')[0].split('?')[0];
  }

  function extractTarget(el) {
    if (!el || el.tagName === 'CODE' || el.tagName === 'PRE') return '';
    if (el.dataset && el.dataset.agyStructBtn) return '';
    const href = el.getAttribute && el.getAttribute('href');
    if (href && STRUCT_RE.test(cleanTarget(href))) return href;
    const dataPath = el.getAttribute && (el.getAttribute('data-path') || el.getAttribute('data-file-path') || el.getAttribute('title'));
    if (dataPath && STRUCT_RE.test(cleanTarget(dataPath))) return dataPath.trim();
    if (el.children && el.children.length <= 3) {
      const txt = (el.textContent || '').trim();
      if (txt && txt.length < 160 && !/\\s{2,}|\\n/.test(txt) && STRUCT_RE.test(cleanTarget(txt))) {
        return txt;
      }
    }
    return '';
  }

  function isClickable(el) {
    const tag = el.tagName;
    if (tag === 'A' || tag === 'BUTTON') return true;
    if (el.getAttribute && (el.getAttribute('role') === 'button' || el.getAttribute('href') || el.getAttribute('data-path'))) return true;
    try {
      return getComputedStyle(el).cursor === 'pointer';
    } catch {
      return false;
    }
  }

  function enhanceRoot(root) {
    if (!root || !root.querySelectorAll) return;
    const candidates = root.querySelectorAll('a, button, [role="button"], [data-path], [data-file-path], span, div');
    for (const el of candidates) {
      if (el.shadowRoot) enhanceRoot(el.shadowRoot);
      if (el.dataset && (el.dataset.agyStructBound || el.dataset.agyStructBtn)) continue;
      if (!isClickable(el)) continue;
      const target = extractTarget(el);
      if (!target) continue;
      if (el.closest && el.closest('[data-agy-struct-bound="1"]')) continue;
      el.dataset.agyStructBound = '1';

      el.addEventListener('click', (e) => {
        if (e.altKey && typeof window.__agyStructOpen === 'function') {
          e.preventDefault();
          e.stopPropagation();
          window.__agyStructOpen(target);
        }
      }, true);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.agyStructBtn = '1';
      btn.textContent = '3D';
      btn.title = '在原子结构预览中打开 (或 Alt+点击)';
      btn.style.cssText = 'margin-left:4px;padding:0 6px;font-size:10px;font-weight:600;line-height:16px;border-radius:4px;border:1px solid #1d4ed8;background:#2563eb;color:#ffffff;cursor:pointer;vertical-align:middle;flex-shrink:0;';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof window.__agyStructOpen === 'function') {
          window.__agyStructOpen(target);
        }
      });
      el.insertAdjacentElement('afterend', btn);
    }
  }

  enhanceRoot(document);
  let timer = null;
  const obs = new MutationObserver(() => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      enhanceRoot(document);
    }, 250);
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
})();`;

export function startCdpLinkHook({ onOpenPath, log = () => {} }) {
  let stopped = false;
  const attached = new Map();

  async function tick() {
    if (stopped) return;
    try {
      const portFile = getDevToolsPortFile();
      if (!fs.existsSync(portFile)) return;
      const port = Number((fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0] || '').trim());
      if (!Number.isInteger(port) || port <= 0) return;

      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await resp.json();
      const pages = targets.filter(
        (t) =>
          (t.type === 'page' || t.type === 'iframe') &&
          t.webSocketDebuggerUrl &&
          !/^plugin:\/\/agy-structure-viewer/i.test(t.url || '') &&
          !/^data:/i.test(t.url || '')
      );

      for (const page of pages) {
        if (attached.has(page.id)) continue;
        try {
          const client = await connectCdp(page.webSocketDebuggerUrl, onOpenPath);
          attached.set(page.id, client);
          client.ws.addEventListener('close', () => attached.delete(page.id));
          await client.send('Runtime.enable');
          await client.send('Runtime.addBinding', { name: '__agyStructOpen' });
          await client.send('Runtime.evaluate', { expression: INJECT_SOURCE });
          log(`CDP hook attached to ${page.title || page.id}`);
        } catch {
          attached.delete(page.id);
        }
      }
    } catch {
      // ignore transient errors while Antigravity starts/reloads
    }
  }

  const timer = setInterval(tick, 4000);
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
    for (const { ws } of attached.values()) {
      try { ws.close(); } catch {}
    }
    attached.clear();
  };
}
