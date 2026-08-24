#!/usr/bin/env node
/**
 * 国鸿文章发布器（CDP / UI 路径）
 * 用法: publish_article.mjs <payload.json> [--dry] [<cover.png>]
 *
 * 2026-08-17 P0 同源性加固（与微头条 publish_weitoutiao.mjs 对齐）：
 *   平台 08-17 起对编辑器草稿加严校验——正文若仅 ed.innerHTML=... 不进 ProseMirror/syl
 *   编辑器内部 doc，点击发布时平台读不到"平台处理后的草稿" → 必拒「内容为空」。
 *   且 CDP Input.dispatchMouseEvent 对 React 组件常无效 → 发布按钮点了没反应。
 *   修复：正文走 fillArticleBody（execCommand insertHTML + paste + PM EditorView.dispatch 三重同步），
 *        所有点击走 element.click()（触发 React 合成事件），发布后轮询提取文章 id 确认成功。
 */
import WebSocket from 'ws';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

const PORT = 9223;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BROWSER_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];
function findBrowser() { for (const p of BROWSER_CANDIDATES) if (fs.existsSync(p)) return p; return null; }
function portOpen() {
  return new Promise(res => {
    const req = http.get({ host: 'localhost', port: PORT, path: '/json/version' }, r => { r.resume(); res(true); });
    req.on('error', () => res(false));
    req.setTimeout(2000, () => { req.destroy(); res(false); });
  });
}
function killBrowser() {
  // 只结束 msedge；绝不误杀 chrome（用户可能正用 Chrome 登录 mp.toutiao）
  try { spawn('taskkill', ['/F', '/IM', 'msedge.exe'], { stdio: 'ignore' }).unref(); } catch (e) {}
}
async function ensureBrowser() {
  if (await portOpen()) { console.log('浏览器远程调试已就绪(9223)'); return; }
  const exe = findBrowser();
  if (!exe) throw new Error('未找到 Chrome 可执行文件');
  console.log('9223 未监听：结束现有浏览器并以调试端口重启（保留登录态）...');
  killBrowser();
  await sleep(2500);
  const ud = 'C:/Users/Administrator/AppData/Local/Microsoft/Edge/User Data';
  spawn(exe, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + ud, '--no-first-run', '--no-default-browser-check'], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40; i++) { await sleep(1000); if (await portOpen()) { console.log('浏览器启动完成'); return; } }
  throw new Error('浏览器启动超时');
}

function httpGet(p) {
  return new Promise((res, rej) => {
    const req = http.get({ host: 'localhost', port: PORT, path: p }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(d); } });
    });
    req.on('error', rej); req.setTimeout(5000, () => { req.destroy(); rej(new Error('http timeout')); });
  });
}

let cmdId = 1; const pending = new Map();
function conn(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.on('open', () => res(ws));
    ws.on('message', d => {
      const m = JSON.parse(d);
      if (m.id && pending.has(m.id)) { const { r, j } = pending.get(m.id); pending.delete(m.id); m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result); }
    });
    ws.on('error', rej);
    setTimeout(() => rej(new Error('ws timeout')), 20000);
  });
}
function send(ws, m, p = {}) {
  return new Promise((res, rej) => {
    const id = cmdId++; pending.set(id, { r: res, j: rej });
    ws.send(JSON.stringify({ id, method: m, params: p }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout:' + m)); } }, 40000);
  });
}
function ev(ws, expr, awaitPromise = false) { return send(ws, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise }); }

// ========== 元素点击（2026-08-17 修复：element.click() 触发 React 合成事件） ==========
// 替代 CDP Input.dispatchMouseEvent——后者对 React 组件常无效（点击无反应，发布卡死）。
async function clickByText(ws, kw, exact) {
  const r = await ev(ws, `(function(){
    var kw=${JSON.stringify(kw)}; var exact=${exact ? 'true' : 'false'};
    var all=[...document.querySelectorAll('button,div[role=button],a,span,label')];
    var el=all.find(function(e){var t=(e.innerText||'').trim(); return exact ? (t===kw) : (t.indexOf(kw)>=0);});
    if(!el) return {clicked:false, reason:'notfound'};
    try { el.click(); return {clicked:true, text:(el.innerText||'').trim().slice(0,14)}; } catch(e){ return {clicked:false, err:e.message}; }
  })()`, true);
  return (r && r.result && r.result.value) || { clicked: false };
}

// ========== 文章正文填充（2026-08-17 修复 P0：与微头条同源） ==========
// 平台 08-17 加严后，直接 ed.innerHTML=bodyHtml 不进 ProseMirror/syl 编辑器内部 doc，
// 点击发布时平台读不到"平台处理后的草稿"→ 必拒「内容为空」。
// 修复：execCommand(insertHTML) + paste(text/html) + beforeinput/input + ProseMirror EditorView.dispatch 四重插入，确保 doc 同步。
async function fillArticleBody(ws, html) {
  const plainText = (html || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const selRes = await ev(ws, `(function(){
    var sels=[
      'div.ProseMirror[contenteditable="true"]',
      '.syl-editor-content[contenteditable="true"]',
      '.syl-editor-content [contenteditable="true"]',
      'div[contenteditable="true"][data-slate-editor]',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"]'
    ];
    for(var s of sels){ var el=document.querySelector(s); if(el && el.offsetParent!==null) return {found:true, sel:s}; }
    return {found:false};
  })()`, true);
  const info = selRes && selRes.result && selRes.result.value;
  if (!info || !info.found) { console.log('  [正文填充] 未找到文章编辑器 contenteditable'); return false; }
  console.log('  [正文填充] 定位:', info.sel);

  // 聚焦 + 真实鼠标点击把光标送入编辑器
  const rectRes = await ev(ws, `(function(){var el=document.querySelector(${JSON.stringify(info.sel)}); if(!el) return null; var r=el.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height};})()`, true);
  const rect = rectRes && rectRes.result && rectRes.result.value;
  await ev(ws, `(function(){var el=document.querySelector(${JSON.stringify(info.sel)}); if(el){el.scrollIntoView({block:'center'}); el.focus();} return !!el;})()`, true);
  if (rect && rect.w > 0 && rect.h > 0) {
    const cx = Math.round(rect.x + rect.w / 2), cy = Math.round(rect.y + rect.h / 2);
    try { await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 }); } catch (e) {}
    try { await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 }); } catch (e) {}
    await sleep(200);
  }

  const insertRes = await ev(ws, `(async function(){
    try {
      var el=document.querySelector(${JSON.stringify(info.sel)});
      if(!el) return {ok:false, reason:'el gone'};
      var html=${JSON.stringify(html)};
      var plain=${JSON.stringify(plainText)};
      function _len(){ try { return (el.innerText||el.textContent||'').replace(/\\s/g,'').length; } catch(e){ return 0; } }
      function _filled(){ return _len() > 30; }
      // (a) execCommand insertHTML：保留段落结构，ProseMirror 多能响应
      try { if(!_filled()) document.execCommand('insertHTML', false, html); } catch(e){}
      // (b) paste(text/html)：PM 可靠处理 paste
      try { if(!_filled()){ var dt=new DataTransfer(); dt.setData('text/html', html); dt.setData('text/plain', plain); el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt})); } } catch(e){}
      // (c) beforeinput + input 通知富文本框架
      try { if(!_filled()){ el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,inputType:'insertFromPaste',data:html})); } } catch(e){}
      try { if(!_filled()){ el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:html})); } } catch(e){}
      // (d) ProseMirror EditorView 深度查找 + dispatch 替换 doc（insertText 兜底确保非空）
      var viewInfo={found:false};
      try {
        var view=null;
        var attrs=['_editorView','pmView','__view','pmViewDesc','editorView','view','__pmView','EditorView','_view','__editorView','proseMirrorView'];
        for(var k of attrs){ try { var vv=el && el[k]; if(vv && typeof vv==='object' && vv.state && vv.dispatch){ view=vv; viewInfo.by='attr:'+k; break; } } catch(e){} }
        if(!view && el){
          var seen=new Set(); var obj=el;
          while(obj && obj!==Object.prototype && obj!==HTMLElement.prototype && obj!==Node.prototype && !seen.has(obj)){
            seen.add(obj);
            try {
              var names=Object.getOwnPropertyNames(obj);
              for(var n of names){ try { var vv=obj[n]; if(vv && typeof vv==='object' && vv.constructor){ var cn=vv.constructor.name||''; if((cn==='EditorView'||cn==='ProseMirrorView'||cn==='SylEditorView'||cn==='RichTextEditorView'||cn==='SylEditor'||cn.indexOf('EditorView')>=0) && vv.state && vv.dispatch){ view=vv; viewInfo.by='proto:'+cn+'.'+n; break; } } } catch(e){} }
            } catch(e){}
            if(view) break; obj=Object.getPrototypeOf(obj);
          }
        }
        if(!view && window.ProseMirror){ try { if(ProseMirror.EditorView && ProseMirror.EditorView.findFromNode) view=ProseMirror.EditorView.findFromNode(el); } catch(e){} }
        viewInfo.found=!!(view && view.state && view.dispatch);
        if(viewInfo.found){
          try { if(!_filled()){ view.dispatch(view.state.tr.insertText(plain)); } viewInfo.docLen=view.state.doc.textContent.length; } catch(e){ viewInfo.dispatchErr=e.message; }
        }
      } catch(e){ viewInfo.err=e.message; }
      await new Promise(function(r){setTimeout(r,500);});
      return {ok:true, len:(el.innerText||'').length, head:(el.innerText||el.textContent||'').slice(0,60), viewInfo:viewInfo};
    } catch(e){ return {ok:false, err:e.message}; }
  })()`, true);
  const ir = insertRes && insertRes.result && insertRes.result.value;
  if (ir) {
    console.log('  [正文填充] DOM长度=' + ir.len + ' | 读回:' + JSON.stringify((ir.head || '').slice(0, 40)));
    if (ir.viewInfo) console.log('  [正文填充] EditorView found=' + ir.viewInfo.found + ' by=' + (ir.viewInfo.by || '') + ' docLen=' + (ir.viewInfo.docLen || 0) + (ir.viewInfo.dispatchErr ? ' dispatchErr=' + ir.viewInfo.dispatchErr : ''));
  }
  await sleep(800);
  const check = await ev(ws, `(function(){ try { var el=document.querySelector(${JSON.stringify(info.sel)}); var dom=el?(el.innerText||el.textContent||''):''; var pm=''; try { var v=window.__guohong_pmview||(el&&(el._editorView||el.pmView||el.__view)); if(v&&v.state&&v.state.doc) pm=v.state.doc.textContent.slice(0,40); } catch(e){} return {dom:dom.slice(0,40), pm:pm}; } catch(e){ return {dom:'',pm:'',err:e.message}; } })()`, true);
  const got = check && check.result && check.result.value;
  console.log('  [正文填充] 最终读回 | DOM:', JSON.stringify((got && got.dom || '').slice(0, 30)), '| PM.doc:', JSON.stringify((got && got.pm || '').slice(0, 30)));
  return !!(got && ((got.dom || '').replace(/\s/g, '').length > 30 || (got.pm || '').length > 30));
}

// ========== UI 路径发布（2026-08-17 修复 P0：点击发布按钮走页面 fetch，放弃 API 直发） ==========
// 返回 { ok, id, src }。发布按钮/确认对话框均用 element.click()（React 合成事件）。
async function publishArticleViaUI(ws) {
  // 1) 点击发布按钮（按优先级匹配，避免误中工具栏/侧栏的"发布文章"等元素）
  let clicked = await clickByText(ws, '预览并发布');
  if (!clicked.clicked) clicked = await clickByText(ws, '发布文章');
  if (!clicked.clicked) clicked = await clickByText(ws, '发布');
  console.log('  [UI发布] 点击发布按钮:', JSON.stringify(clicked));
  if (!clicked.clicked) { console.log('  [UI发布] 未找到发布按钮'); return { ok: false }; }
  await sleep(3000);
  // 2) 确认对话框（按优先级匹配）
  let conf = await clickByText(ws, '确认发布');
  if (!conf.clicked) conf = await clickByText(ws, '确认');
  if (!conf.clicked) conf = await clickByText(ws, '确定');
  if (!conf.clicked) conf = await clickByText(ws, '发布');
  console.log('  [UI发布] 确认对话框:', JSON.stringify(conf));
  // 3) 轮询成功 + 提取文章 id（最多 20s）
  let art = null;
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const tr = await ev(ws, `(function(){
      var m=location.href.match(/[?&](?:id|article_id|pgc_id)=(\\d+)/);
      if(m) return {id:m[1], src:'url'};
      var txt=(document.body.innerText||'').slice(0,2000);
      if(/发布成功|已发布|草稿已发布|内容已发布|提交成功/.test(txt)) return {id:null, src:'toast'};
      return null;
    })()`, true);
    const tv = tr && tr.result && tr.result.value;
    if (tv) { art = tv; if (tv.id || tv.src === 'toast') break; }
  }
  const ok = !!(art && (art.id || art.src === 'toast'));
  console.log('  [UI发布] 结果 ok=' + ok + ' src=' + (art && art.src) + ' id=' + (art && art.id));
  return { ok, id: art && art.id, src: art && art.src };
}

async function openFreshEditor() {
  await ensureBrowser();
  const list = await httpGet('/json/list');
  let any = list.find(t => t.type === 'page' && /mp\.toutiao\.com/.test(t.url || ''));
  if (!any) {
    const first = list.find(t => t.type === 'page');
    if (first) {
      const ws0 = await conn(first.webSocketDebuggerUrl);
      await send(ws0, 'Target.createTarget', { url: 'https://mp.toutiao.com/' });
      await ws0.close();
      await sleep(2000);
      const list2 = await httpGet('/json/list');
      any = list2.find(t => t.type === 'page' && /mp\.toutiao\.com/.test(t.url || ''));
    }
    if (!any) throw new Error('no mp.toutiao.com page found in Edge');
  }
  const ws = await conn(any.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Target.createTarget', { url: 'https://mp.toutiao.com/profile_v4/graphic/publish' });
  await sleep(2500);
  const list2 = await httpGet('/json/list');
  const p = list2.find(t => t.type === 'page' && /profile_v4\/graphic\/publish/.test(t.url || ''));
  if (!p) {
    console.error('available pages:', list2.map(t => ({ type: t.type, url: t.url, id: t.id })));
    throw new Error('new editor page not found');
  }
  await ws.close();
  return p.webSocketDebuggerUrl;
}

async function waitForPageLoad(ws, urlPattern, maxWait = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxWait) {
    const r = await ev(ws, `location.href`, false);
    if (r?.result?.value?.includes(urlPattern)) return true;
    await sleep(500);
  }
  return false;
}

async function main() {
  const DRY_RUN = process.argv.includes('--dry');
  const argPath = process.argv.find(a => a.endsWith('.json'));
  let payload = null;
  if (argPath && fs.existsSync(argPath)) {
    payload = JSON.parse(fs.readFileSync(argPath, 'utf8'));
  }

  const coverArg = process.argv.find(a => /\.(png|jpe?g)$/i.test(a));
  const COVER = payload?.cover || coverArg || null;
  const NO_COVER = process.argv.includes('--no-cover') || !!(payload && payload.noCover) || !COVER;
  console.log('封面模式:', NO_COVER ? '无图(不配封面)' : '带封面');

  const absCover = COVER ? path.resolve(COVER) : null;
  if (!NO_COVER && !absCover) { console.error('cover missing: 未指定封面图且未声明 --no-cover'); process.exit(1); }
  if (!NO_COVER && !fs.existsSync(absCover)) { console.error('cover missing:', absCover); process.exit(1); }

  const title = payload?.title || '暑期研学热，国鸿生态园为何受家长关注？';

  // 2026-08-17 防错闸门（与微头条对称）：文章标题发布前做唯一性 + 合规硬检，不通过直接中止（不调平台 API，避免 API_REJECT / 违规扣分）
  {
    const norm = t => (t || '').replace(/[\s，。、！？!?.,~·\-—]/g, '').toLowerCase();
    const ART_LEDGER = path.resolve('outputs/published_articles.json');
    let artTitles = [];
    try { const o = JSON.parse(fs.readFileSync(ART_LEDGER, 'utf8')); artTitles = Object.values(o).filter(v => v && typeof v === 'object' && v.title).map(v => v.title); } catch (e) {}
    const t = norm(title);
    const collide = artTitles.some(r => { const n = norm(r); if (!n) return false; if (t === n) return true; const longer = t.length >= n.length ? t : n; const shorter = t.length >= n.length ? n : t; return shorter.length >= 6 && longer.includes(shorter); });
    if (collide) { console.error('[质量闸门] 文章标题与历史重复，中止发布（不调 API）：', title); process.exit(1); }
    if (/(最|第一|唯一|绝对|100%|国家级|根治|治愈|防癌|特效|包治)/.test(title)) { console.error('[质量闸门] 文章标题含合规高危词，中止发布：', title); process.exit(1); }
  }
  const bodyHtml = payload?.bodyHtml || '<p>暑假是孩子们走出课堂、亲近自然的好时机。近年来，研学游持续升温，家长更看重安全、真实、有收获的农场体验。</p><p>国鸿生态园位于江西南昌蒋巷，依托自有农场和生态养殖资源，推出了亲子研学、农耕体验、小动物互动等主题活动，受到不少家庭欢迎。</p><p>在食安方面，国鸿坚持自有基地直供，从种养到餐桌全程可追溯，让家长放心。</p><p>这个暑假，不妨带孩子来国鸿生态园，感受田野里的课堂。</p>';
  const scheduleTime = payload?.scheduleTime;

  console.log('opening fresh editor...');
  const wsUrl = await openFreshEditor();
  const ws = await conn(wsUrl);
  await send(ws, 'Runtime.enable');
  try { await send(ws, 'Page.bringToFront'); } catch (e) {}
  await send(ws, 'DOM.enable');
  await send(ws, 'Network.enable', { maxTotalBufferSize: 50000000, maxResourceBufferSize: 20000000, maxPostDataSize: 10000000 });

  const network = [];
  ws.on('message', d => {
    try {
      const m = JSON.parse(d);
      if (m.method === 'Network.requestWillBeSent') {
        const r = m.params.request || {};
        network.push({ type: 'req', ts: m.params.timestamp, url: r.url, method: r.method, postData: r.postData });
      }
      if (m.method === 'Network.responseReceived') {
        const r = m.params.response || {};
        network.push({ type: 'resp', ts: m.params.timestamp, url: r.url, status: r.status, mime: r.mimeType });
      }
    } catch (e) { }
  });

  await waitForPageLoad(ws, '/profile_v4/graphic/publish');
  await sleep(3500);
  console.log('editor loaded');

  // Fill title
  console.log('filling title...');
  const titleRes = await ev(ws, `(function(){
    const all=[...document.querySelectorAll('input,textarea')];
    const el=all.find(e=>e.placeholder&&e.placeholder.includes('标题'));
    if(!el)return 'notfound';
    el.focus(); el.select();
    document.execCommand('delete', false, null);
    const ok=document.execCommand('insertText', false, ${JSON.stringify(title)});
    el.blur();
    return {tag:el.tagName, value:el.value, len:el.value.length, ok};
  })()`, true);
  console.log('title:', JSON.stringify(titleRes?.result?.value));
  await sleep(800);

  // Fill body (2026-08-17 修复 P0：走 fillArticleBody 同步 PM doc，替代 innerHTML 直写)
  console.log('filling body (robust)...');
  const bodyFilled = await fillArticleBody(ws, bodyHtml);
  console.log('body filled:', bodyFilled);
  await sleep(1000);

  // 【铁律回归 2026-07-30】引用AI 确保勾选(声明AI,降低违规扣分) + 头条首发 确保取消。
  console.log('ticking declarations (头条首发 OFF / 引用AI ON — 铁律回归)...');
  const tickRes = await ev(ws, `(function(){
    const inputs=[...document.querySelectorAll('input[type=checkbox]')];
    const ai=inputs.find(i=>((i.closest('label,div,span')?.innerText||'').replace(/\\s+/g,'').includes('引用AI')));
    if(ai && !ai.checked){ ai.click(); }
    const ex=inputs.find(i=>((i.closest('label,div,span')?.innerText||'').replace(/\\s+/g,'').includes('头条首发')));
    if(ex && ex.checked){ ex.click(); }
    return {
      引用AI: ai?{found:true,checked:ai.checked}:{found:false},
      头条首发: ex?{found:true,checked:ex.checked}:{found:false}
    };
  })()`, true);
  console.log('declarations:', JSON.stringify(tickRes?.result?.value));
  await sleep(600);

  // Upload cover（仅带封面模式）— 全部点击改 element.click()
  if (!NO_COVER) {
    console.log('opening cover upload...');
    await ev(ws, `(function(){
      const el=document.querySelector('.article-cover-add')||document.querySelector('[class*="cover-add"]');
      if(el){ ['mousedown','mouseup','click'].forEach(e=>el.dispatchEvent(new MouseEvent(e,{bubbles:true,cancelable:true,view:window}))); }
      return !!el;
    })()`, true);
    await sleep(2500);

    console.log('clicking local upload button (element.click)...');
    const up = await clickByText(ws, '本地上传');
    console.log('local upload:', JSON.stringify(up));
    await sleep(1500);

    // Set file input（DOM 直设，可靠）
    const root = await send(ws, 'DOM.getDocument', { depth: 0 });
    const fileNode = await send(ws, 'DOM.querySelector', { nodeId: root.root.nodeId, selector: '.btn-upload-handle input[type=file]' });
    if (!fileNode.nodeId) {
      const fallback = await send(ws, 'DOM.querySelector', { nodeId: root.root.nodeId, selector: 'input[type=file]' });
      if (!fallback.nodeId) throw new Error('file input not found');
      await send(ws, 'DOM.setFileInputFiles', { nodeId: fallback.nodeId, files: [absCover] });
    } else {
      await send(ws, 'DOM.setFileInputFiles', { nodeId: fileNode.nodeId, files: [absCover] });
    }
    console.log('file set, waiting for upload...');

    let uploaded = false;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      const r = await ev(ws, `(function(){ const txt=document.body.innerText||''; return {hasUpload:txt.includes('已上传'), hasImg:document.querySelectorAll('img').length>2}; })()`, true);
      if (r?.result?.value?.hasUpload) { uploaded = true; console.log('upload detected at iteration', i); break; }
    }
    if (!uploaded) console.warn('upload may not have completed yet');

    console.log('selecting uploaded thumbnail (coordinate — 兜底，原坐标法对头条封面弹窗稳定)...');
    const thumbInfo = await ev(ws, `(function(){
      const modal=document.querySelector('.byte-drawer-wrapper')||document.body;
      const imgs=[...modal.querySelectorAll('img')].filter(i=>i.src&&(i.src.includes('tos-cn-i-')||i.src.includes('image-tt-private')));
      const first=imgs[0];
      if(!first) return {count:imgs.length};
      const rc=first.getBoundingClientRect();
      return {count:imgs.length, src:first.src.slice(0,80), cx:Math.round(rc.x+rc.width/2), cy:Math.round(rc.y+rc.height/2)};
    })()`, true);
    console.log('thumbnail:', JSON.stringify(thumbInfo?.result?.value));
    const thumb = thumbInfo?.result?.value;
    if (thumb && thumb.cx) {
      await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: thumb.cx, y: thumb.cy, button: 'left', clickCount: 1 });
      await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: thumb.cx, y: thumb.cy, button: 'left', clickCount: 1 });
      await sleep(500);
    }

    console.log('clicking confirm in cover modal (coordinate — 兜底)...');
    const okInfo = await ev(ws, `(function(){
      const all=[...document.querySelectorAll('button,div,span,a')];
      const ok=all.find(e=>{const t=(e.innerText||'').trim(); return t==='确定'||t==='确认'||t==='保存';});
      if(!ok) return 'notfound';
      const rc=ok.getBoundingClientRect();
      return {tag:ok.tagName, text:(ok.innerText||'').trim(), cx:Math.round(rc.x+rc.width/2), cy:Math.round(rc.y+rc.height/2)};
    })()`, true);
    console.log('confirm button:', JSON.stringify(okInfo?.result?.value));
    const ok = okInfo?.result?.value;
    if (ok && ok.cx) {
      await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: ok.cx, y: ok.cy, button: 'left', clickCount: 1 });
      await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: ok.cx, y: ok.cy, button: 'left', clickCount: 1 });
    }
    await sleep(6000);

    const coverState = await ev(ws, `(function(){
      const imgs=[...document.querySelectorAll('img')].map(i=>i.src).filter(s=>s&&(s.includes('tos-cn-i-')||s.includes('image-tt-private')||s.includes('byteimg')));
      const coverBox=document.querySelector('.article-cover')||document.querySelector('[class*="coverType"]')||document.querySelector('.pgc-figure-cover');
      return {imgCount:imgs.length, coverText:coverBox&&(coverBox.innerText||'').trim().slice(0,60)};
    })()`, true);
    console.log('cover state:', JSON.stringify(coverState?.result?.value));
  } else {
    console.log('no-cover: 选择「无封面」(radio, 头条号改版后文案=无封面) ...');
    const nc = await ev(ws, `(function(){
      var spans=[].slice.call(document.querySelectorAll('span.byte-radio-inner-text'));
      var t=spans.find(function(s){return (s.innerText||'').trim()==='无封面';});
      if(!t) return {found:false, reason:'无封面选项未找到'};
      var wrap=t.closest('label')||t.parentElement;
      function fire(el){ try{ el.click(); }catch(e){} try{ el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window})); }catch(e){} }
      fire(wrap);
      var inp=wrap.querySelector('input[type=radio]');
      if(inp) fire(inp);
      return {found:true, text:(t.innerText||'').trim()};
    })()`, true);
    console.log('no-cover 选项:', JSON.stringify(nc && nc.result && nc.result.value));
    await sleep(800);
    const verified = await ev(ws, `(function(){
      var spans=[].slice.call(document.querySelectorAll('span.byte-radio-inner-text'));
      var t=spans.find(function(s){return (s.innerText||'').trim()==='无封面';});
      if(!t) return {checked:false, reason:'opt not found'};
      var lbl=t.closest('label')||t.parentElement;
      var inp=lbl.querySelector('input[type=radio]');
      return {checked:!!(inp&&inp.checked)};
    })()`, true);
    console.log('no-cover 验证:', JSON.stringify(verified && verified.result && verified.result.value));
  }

  if (DRY_RUN) {
    console.log('DRY RUN: not publishing');
    const shot = await send(ws, 'Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync('outputs/article_dry_run.png', Buffer.from(shot.data, 'base64'));
    fs.writeFileSync('outputs/article_dry_network.json', JSON.stringify(network, null, 2));
    process.exit(0);
  }

  // 2026-08-18 二次复盘加固：前置去重（PRE_CHECK）——沿用微头条铁律。
  // 点发布按钮之前先回读平台文章管理列表，标题首 12 字命中 → 认账已发、绝不点发布、写台账 ok=true 后 exit。
  // 杜绝后端补救永远落后于发布动作的假阴性死循环（08-18"南昌暑期..."事故根因）。
  try {
    const pre = await confirmArticleByList(title);
    if (pre && pre.ok) {
      console.log('  [pre-check] 平台列表已命中本次标题 → 认账已发、跳过发布按钮');
      try {
        recordPublishFailure({ dateStr, slotIdx, reason: 'ARTICLE_OK', title, expectedImages: 1, actualImages: 1, success: true, reconciledBy: 'list-precheck' });
      } catch (e) {}
      try {
        const shot = await send(ws, 'Page.captureScreenshot', { format: 'png', fromSurface: true });
        fs.writeFileSync('outputs/article_precheck_already_published.png', Buffer.from(shot.data, 'base64'));
      } catch (e) {}
      try { await ws.close(); } catch (e) {}
      process.exit(0);
    }
    // 【2026-08-18 根治·偏置翻转】UNCERTAIN（列表未确认加载/未匹配）→ 允许发布，不跳过
    // 2026-08-19 修复：与微头条对齐，UNCERTAIN 不再安全跳过（会导致文章永不发布）
    if (pre && pre.status === 'UNCERTAIN') {
      console.log('  [PRE_CHECK] 平台文章列表未确认加载 → 允许发布（不跳过）');
    }
  } catch (e) {
    console.log('  [pre-check] 前置去重异常，沿用正常发布流程:', e.message);
  }

  // 发布（UI 路径，2026-08-17 P0 修复）
  const artPub = await publishArticleViaUI(ws);

  // 2026-08-18 防错加固（与微头条 confirmPublishByList 对称）：
  // artPub.ok 是前端单点判定，false 不代表真失败（如点击无回执/页面未跳转）。
  // 失败分支改走平台侧独立回读兜底：开新标签打开作者文章列表，若顶部出现本次标题首行 → 认定已发布。
  let reconciledOk = artPub.ok;
  let reconciledBy = 'ui';
  if (!reconciledOk) {
    try {
      const hit = await confirmArticleByList(title);
      if (hit && hit.ok) { reconciledOk = true; reconciledBy = 'list-reconcile'; console.log('  [reconcile] 平台列表回读命中，认定已发布（SOFT_CONFIRM）'); }
      else if (hit && hit.status === 'UNCERTAIN') { console.log('  [reconcile] 平台回读不确定 → 不重试点击，避免重复'); }
    } catch (e) { console.log('  [reconcile] 回读异常，沿用 UI 判定:', e.message); }
  }

  // 闭环：成功发布 → 记成功；失败 → 记失败升级
  if (reconciledOk) {
    recordPublishFailure({ dateStr, slotIdx, reason: 'ARTICLE_OK', title, expectedImages: 1, actualImages: 1, success: true, reconciledBy });
  } else {
    recordPublishFailure({ dateStr, slotIdx, reason: 'ARTICLE_PUBLISH_FAILED', title, expectedImages: 1, actualImages: absCover ? 1 : 0, reconciledBy });
  }

  // 截图 + 网络留存（事故复盘）
  try {
    const shot = await send(ws, 'Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync('outputs/article_published_state.png', Buffer.from(shot.data, 'base64'));
  } catch (e) {}
  fs.writeFileSync('outputs/article_publish_network.json', JSON.stringify(network, null, 2));

  // 确定文章 id：优先网络 pgc_id，其次 UI 路径提取
  const publishReq = network.find(e => e.type === 'req' && /article\/publish/.test(e.url || '') && (e.postData || '').includes('pgc_id='));
  const pgcMatch = publishReq ? (publishReq.postData || '').match(/pgc_id=([^&]+)/) : null;
  console.log('pgc_id:', pgcMatch ? pgcMatch[1] : (artPub.id || 'not found'));
  console.log('network events:', network.length);

  try { await ws.close(); } catch (e) {}
  process.exit(reconciledOk ? 0 : 1);
}

// ========== 平台侧独立回读兜底（2026-08-18 防错加固，与微头条 confirmPublishByList 对称）==========
// 前端 artPub.ok 为单点判定，不可作为发布成功的唯一真相。
// 失败分支开新标签回读作者文章管理列表，命中本次标题即认定真实发布（SOFT_CONFIRM）。
// 全程 try/catch + finally 关标签：任何异常都返回 false 并沿用原 UI 判定，绝不引入新不确定性，happy path 零改动。
//
// 2026-08-18 二次复盘修复：原回读 URL 错用了 /graphic/publish（发布编辑器），开到了空白编辑器
// 看不到已发列表 → reconcile 永远不命中 → 08-18 又来假阴性（"南昌暑期亲子研学"已真实发布但脚本判 ok=false）。
// 修正：回读走 /graphic/articles（文章管理列表），并改在点发布按钮之前做 PRE_CHECK
// ——沿用微头条已固化的"前置去重"模式，已发即认账不点发布，杜绝后端补救永远落后。
async function confirmArticleByList(expTitle) {
  const norm = (s) => (s || '').replace(/[\s，。、！？!?.,~·\-—]/g, '').toLowerCase();
  const t = norm(expTitle);
  if (!t || t.length < 6) return { ok: false, status: 'NO_TITLE' };
  const anchor = t.slice(0, 12);
  let tws = null;
  try {
    // 必须开"文章管理列表"页，不能开发布编辑器
    const nt = await httpGet('/json/new?' + encodeURIComponent('https://mp.toutiao.com/profile_v4/graphic/articles'));
    if (!nt || !nt.webSocketDebuggerUrl) return { ok: false, status: 'UNCERTAIN' };
    tws = await conn(nt.webSocketDebuggerUrl);
    // 至多 3 次重试：等 SPA 渲染完再判定，避免未加载即误判
    for (let i = 0; i < 3; i++) {
      await sleep(4000);
      const r = await ev(tws, `(function(){
        var body = (document.body && document.body.innerText || '').slice(0, 8000);
        var onList = location.href.indexOf('graphic/articles') >= 0;
        return { body: body, onList: onList, len: (body||'').length };
      })()`, true);
      const d = (r && r.result && r.result.value) || {};
      const bn = norm(d.body || '');
      if (bn.includes(anchor)) return { ok: true, status: 'FOUND' };
      // 列表已确认加载（URL 在列表页 + 正文非空）→ 标题不在其中 = 确证未发布，可安全发
      if (d.onList && (d.len || 0) > 500) return { ok: false, status: 'NOT_FOUND' };
    }
    // 列表始终未确认加载 → UNCERTAIN（安全跳过，防重复）
    return { ok: false, status: 'UNCERTAIN' };
  } catch (e) {
    console.log('  [reconcile] confirmArticleByList 异常:', e.message);
    return { ok: false, status: 'UNCERTAIN' };
  } finally {
    try { if (tws) await tws.close(); } catch (e) {}
  }
}

// ========== 闭环发布成功校验 + 反合理化护栏（2026-08-15 整改，文章封面）==========
const FAIL_LOG = path.resolve('outputs', 'analytics', 'publish_failures.jsonl');
const FAIL_FLAG = path.resolve('outputs', 'analytics', 'publish_failure_flag.json');
function recordPublishFailure(rec) {
  try { fs.mkdirSync(path.dirname(FAIL_LOG), { recursive: true }); } catch (e) {}
  const row = { ts: new Date().toISOString(), scope: 'article', ...rec };
  try { fs.appendFileSync(FAIL_LOG, JSON.stringify(row) + '\n', 'utf8'); } catch (e) {}
  if (!rec.warning && !rec.success) {
    try { fs.writeFileSync(FAIL_FLAG, JSON.stringify({ ts: Date.now(), last: row }, null, 2)); } catch (e) {}
  }
  console.log(`  ⚠️ [文章记录] reason=${rec.reason} warning=${!!rec.warning} success=${!!rec.success}`);
}

const dateStr = process.argv[2] || new Date().toISOString().slice(0, 10);
const slotIdx = parseInt(process.argv[3] ?? '0', 10);
if (slotIdx < 0 || slotIdx >= 12) { console.error('slotIdx must be 0-11'); process.exit(1); }
if (!process.argv[2]) console.warn('[warn] 未传入日期参数，dateStr 回退为', dateStr);

main().catch(e => { console.error('ERR', e.message, e.stack); process.exit(1); });
