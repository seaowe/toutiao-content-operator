import WebSocket from 'ws';
import http from 'http';
import fs from 'fs';

const PORT = 9223;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = 'C:/Users/Administrator/WorkBuddy/Claw/outputs/analytics';
try { fs.mkdirSync(OUT, { recursive: true }); } catch {}

function httpGet(p) {
  return new Promise((res, rej) => {
    const req = http.get({ host: 'localhost', port: PORT, path: p }, r => {
      let d = ''; r.on('data', c => d += c);
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(d); } });
    });
    req.on('error', rej);
    req.setTimeout(4000, () => { req.destroy(); rej(new Error('http timeout')); });
  });
}

let cmdId = 1; const pending = new Map();
function send(ws, method, params = {}) {
  return new Promise((res, rej) => {
    const id = cmdId++; pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 30000);
  });
}
function ev(ws, expr) { return send(ws, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: false }); }
function conn(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url); ws.on('open', () => res(ws));
    ws.on('message', d => { const m = JSON.parse(d); if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } });
    ws.on('error', rej);
  });
}

function httpPut(p) {
  return new Promise((res, rej) => {
    const req = http.request({ host: 'localhost', port: PORT, path: p, method: 'PUT' }, r => {
      let d = ''; r.on('data', c => d += c);
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(d); } });
    });
    req.on('error', rej);
    req.setTimeout(5000, () => { req.destroy(); rej(new Error('put timeout')); });
    req.end();
  });
}
async function openFresh() {
  // 用 PUT /json/new 创建全新标签（不碰已有 mp.toutiao 发布标签）
  try {
    const j = await httpPut('/json/new?' + encodeURIComponent('about:blank'));
    if (j && j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
  } catch (e) {}
  // 兜底：复用现有 about:blank 或非 mp.toutiao 页面
  const list = await httpGet('/json/list');
  const blank = (Array.isArray(list) ? list : []).find(t => t.type === 'page' && !/mp\.toutiao\.com/.test(t.url || '') && t.webSocketDebuggerUrl);
  if (blank) return blank.webSocketDebuggerUrl;
  throw new Error('无可用空白标签');
}

// 数据就绪轮询：概览页（作品数据/粉丝数据）常需 API 异步渲染，固定 sleep 会抢跑只抓到导航栏。
// 改为轮询直到出现数据标记或超时（最长 25s），并把“仅导航栏”的空抓取显式标记，供复盘走容错兜底。
async function extract(ws, url, waitMs, markers = []) {
  await send(ws, 'Page.bringToFront');
  await send(ws, 'Page.navigate', { url });
  const deadline = Date.now() + Math.max(waitMs, 22000);
  let best = { len: 0, text: '' };
  while (Date.now() < deadline) {
    // 触发懒加载：分步滚动
    for (let i = 0; i < 4; i++) { try { await ev(ws, `window.scrollTo(0, ${(i + 1) * 800})`); } catch {} await sleep(400); }
    const r = await ev(ws, `({len:(document.body?document.body.innerText:'').length, text:(document.body?document.body.innerText:'').substring(0,40000), url:location.href})`);
    const v = (r && r.result && r.result.value) || { len: 0, text: '' };
    if (v.len > best.len) best = v;
    if (markers.length && markers.some(m => v.text.includes(m))) {
      console.log(`  [extract] 数据已渲染(len=${v.len})，停止轮询`);
      return v;
    }
    await sleep(1500);
  }
  if (markers.length && !markers.some(m => best.text.includes(m))) {
    console.log(`  ⚠️ [extract] 数据未渲染（疑似仅导航栏 len=${best.len}），复盘将走容错兜底，勿当真实数据`);
  }
  return best;
}

async function main() {
  const wsUrl = await openFresh();
  const ws = await conn(wsUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');

  const candidates = [
    ['作品数据', 'https://mp.toutiao.com/profile_v4/analysis/works-overall/all', ['展现', '阅读', '千次', '播放', '互动']],
    ['粉丝数据', 'https://mp.toutiao.com/profile_v4/analysis/fans/overview', ['粉丝', '净增', '取关', '活跃']],
  ];

  let okCount = 0;
  for (const [name, url, markers] of candidates) {
    try {
      console.log('── 导航:', name, url);
      const data = await extract(ws, url, 6000, markers);
      const f = `${OUT}/${name}.txt`;
      fs.writeFileSync(f, `URL: ${data.url}\n长度: ${data.len}\n\n${data.text}`);
      console.log(`  已保存 ${f} (len=${data.len})`);
      // 打印前 1500 字预览
      console.log('  预览:', data.text.replace(/\n+/g, ' ').substring(0, 1500));
      if (markers.some(m => (data.text || '').includes(m))) okCount++;
    } catch (e) {
      console.log('  失败:', e.message);
    }
  }
  ws.close();
  // 全部概览页均未渲染数据（仅导航栏）→ 视为抓取失败，令自动化走容错兜底而非失真复盘
  if (okCount === 0) { console.log('💥 [fetch] 全部概览页均未渲染数据，exit(1) 触发复盘容错兜底'); process.exit(1); }
  process.exit(0);
}
main().catch(e => { console.error('FATAL', e.message); process.exit(1); });
