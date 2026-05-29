// Página HTML do dashboard de logs. Mantida como string única (sem build de
// frontend). Conecta no SSE /events e renderiza runs ao vivo.

export const DASHBOARD_HTML = /* html */ `<!doctype html>
<html lang="pt-br">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Trello Webhook Bot — Logs</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         background: #0d1117; color: #c9d1d9; }
  header { padding: 12px 16px; background: #161b22; border-bottom: 1px solid #30363d;
           position: sticky; top: 0; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  header h1 { font-size: 15px; margin: 0; font-weight: 600; }
  .status { font-size: 12px; color: #8b949e; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #f85149; margin-right: 5px; }
  .dot.on { background: #3fb950; }
  main { display: flex; height: calc(100vh - 49px); }
  #runs { width: 320px; min-width: 220px; border-right: 1px solid #30363d; overflow-y: auto; }
  .run { padding: 10px 14px; border-bottom: 1px solid #21262d; cursor: pointer; }
  .run:hover { background: #161b22; }
  .run.active { background: #1f2937; }
  .run .name { font-weight: 600; color: #e6edf3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .run .meta { font-size: 12px; color: #8b949e; margin-top: 3px; }
  .badge { padding: 1px 6px; border-radius: 10px; font-size: 11px; }
  .badge.running { background: #1f6feb33; color: #58a6ff; }
  .badge.success { background: #23863633; color: #3fb950; }
  .badge.error { background: #da363322; color: #f85149; }
  .badge.no-changes { background: #9e6a0322; color: #d29922; }
  #console { flex: 1; overflow-y: auto; padding: 12px 16px; white-space: pre-wrap; word-break: break-word; }
  #console .l { color: #c9d1d9; }
  #console .l.tool { color: #58a6ff; }
  #console .l.think { color: #8b949e; }
  #console .l.result { color: #3fb950; }
  #console .l.err { color: #f85149; }
  .empty { color: #6e7681; padding: 24px; }
</style>
</head>
<body>
<header>
  <h1>🤖 Trello Webhook Bot</h1>
  <span class="status"><span id="dot" class="dot"></span><span id="conn">conectando…</span></span>
  <span class="status" id="current"></span>
</header>
<main>
  <div id="runs"></div>
  <div id="console"><div class="empty">Selecione um run à esquerda ou aguarde um card ser etiquetado.</div></div>
</main>
<script>
const runsEl = document.getElementById('runs');
const consoleEl = document.getElementById('console');
const dot = document.getElementById('dot');
const conn = document.getElementById('conn');
const current = document.getElementById('current');
const runs = new Map();
let selected = null;
const token = new URLSearchParams(location.search).get('token');
const qs = token ? ('?token=' + encodeURIComponent(token)) : '';

function classify(line) {
  if (line.startsWith('[tool]')) return 'tool';
  if (line.startsWith('[thinking]')) return 'think';
  if (line.startsWith('[result]')) return 'result';
  if (/error|falhou|=== ERROR/i.test(line)) return 'err';
  return '';
}

function renderRuns() {
  const arr = [...runs.values()].sort((a,b) => b.startedAt.localeCompare(a.startedAt));
  runsEl.innerHTML = arr.map(r => \`
    <div class="run \${r.id===selected?'active':''}" data-id="\${r.id}">
      <div class="name">\${escapeHtml(r.cardName)}</div>
      <div class="meta">
        <span class="badge \${r.status}">\${r.status}</span>
        \${escapeHtml(r.repo)} · \${escapeHtml(r.branch)}
      </div>
    </div>\`).join('') || '<div class="empty">Nenhum run ainda.</div>';
  for (const el of runsEl.querySelectorAll('.run')) {
    el.onclick = () => select(el.dataset.id);
  }
}

function select(id) {
  selected = id;
  const r = runs.get(id);
  renderRuns();
  consoleEl.innerHTML = '';
  if (!r) return;
  for (const line of r.lines) appendLine(line);
  current.textContent = r.cardName + ' → ' + r.branch;
}

function appendLine(line) {
  const div = document.createElement('div');
  div.className = 'l ' + classify(line);
  div.textContent = line;
  consoleEl.appendChild(div);
  consoleEl.scrollTop = consoleEl.scrollHeight;
}

function escapeHtml(s){ return String(s).replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }

async function bootstrap() {
  try {
    const res = await fetch('/runs' + qs);
    const list = await res.json();
    for (const r of list) runs.set(r.id, { ...r, lines: [] });
    renderRuns();
    if (list[0]) {
      const full = await (await fetch('/runs/' + list[0].id + qs)).json();
      runs.set(full.id, full);
      select(full.id);
    }
  } catch (e) {}
}

function connect() {
  const es = new EventSource('/events' + qs);
  es.onopen = () => { dot.classList.add('on'); conn.textContent = 'ao vivo'; };
  es.onerror = () => { dot.classList.remove('on'); conn.textContent = 'reconectando…'; };
  es.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === 'run-start') {
      runs.set(e.run.id, { ...e.run, lines: [] });
      if (!selected) selected = e.run.id;
      renderRuns();
      if (selected === e.run.id) select(e.run.id);
    } else if (e.type === 'run-line') {
      const r = runs.get(e.id);
      if (r) r.lines.push(e.line);
      if (selected === e.id) appendLine(e.line);
    } else if (e.type === 'run-end') {
      const r = runs.get(e.run.id);
      if (r) Object.assign(r, e.run);
      renderRuns();
    }
  };
}

bootstrap().then(connect);
</script>
</body>
</html>`;
