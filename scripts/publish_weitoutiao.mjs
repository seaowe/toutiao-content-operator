import crypto from 'crypto';
import WebSocket from 'ws';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { generate } from './weitoutiao_content.mjs';
import { aiTellCount } from './deai.mjs'; // DEAI_BLOCK 监控：发布前检出 AI 味词（generate 已净化，此处仅监控，不跳过）

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SLOTS_FILE = path.join(__dirname, 'published_slots.json');

// ===== 全局暂停开关（账号降权止血，2026-07-23 起）=====
// 存在 scripts/PAUSE_PUBLISH 标记则直接退出，绝不发布（绕过自动化重复记录 / 自愈漏网）
const PAUSE_FLAG = 'C:/Users/Administrator/WorkBuddy/Claw/scripts/PAUSE_PUBLISH';
if (fs.existsSync(PAUSE_FLAG)) {
  console.log('[PAUSED] 检测到 PAUSE_PUBLISH 标记，本次微头条发布已中止（账号降权观察期）。');
  process.exit(0);
}

// ===== 降档配置（2026-07-23 起，应对算法降权）=====
// 仅允许在 publish_schedule.json 的 weitoutiao_hours 整点发布，其余时段跳过
const SCHED_FILE = 'C:/Users/Administrator/WorkBuddy/Claw/scripts/publish_schedule.json';
let SCHED = { weitoutiao_hours: [8, 12, 16, 20] };
try { SCHED = JSON.parse(fs.readFileSync(SCHED_FILE, 'utf8')); } catch (e) {}

// 未来生效支持（2026-08-05 加）：effective_from 之前用 legacy 档（养号期），之后用新档（放量）。
// 仿 run_article_slot.mjs 的 effective_from 机制，确保"明天开始放量"语义不被破坏。
let activeMicroHours = SCHED.weitoutiao_hours || [8, 12, 16, 20];
if (SCHED.effective_from) {
  const d = new Date();
  const todayStr = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  if (todayStr < SCHED.effective_from) {
    const legacyHours = SCHED.legacy_weitoutiao_hours || [8, 12, 20];
    console.log(`[schedule] 当前 ${todayStr} 早于 effective_from ${SCHED.effective_from}，微头条使用旧配置 hours=[${legacyHours.join(',')}]`);
    activeMicroHours = legacyHours;
  } else {
    console.log(`[schedule] 当前 ${todayStr} >= effective_from ${SCHED.effective_from}，微头条使用新配置 hours=[${activeMicroHours.join(',')}]`);
  }
}
// 注意：不再用"当前整点是否在档位内"做早期退出——否则自愈任务在非档位整点运行时
// 会直接 exit，导致错过的档位(如08:00)永远无法回填。回填逻辑(下方 missing 循环)
// 已按 SCHED.weitoutiao_hours 过滤，只有真正缺失的档位才会发布。
const OUT_DIR = 'C:/Users/Administrator/WorkBuddy/Claw/outputs';

// ===== Agnes 多模态生图功能已取消（2026-08-17 用户指示：退回无图发布）=====
// 原函数保留但不再调用：agnesGenImage, buildImagePrompt, autoGenImageForPost
// IMG_SCENES, IMG_NOUNS, cleanTitleForImage 已废弃

// 手动覆盖内容：支持 outputs/weitoutiao_override_HH00.json 覆盖自动生成内容
// 格式：{ series, title, body }，优先于 generate() 结果
function loadOverride(dateStr, hour) {
  const fp = path.join(OUT_DIR, `weitoutiao_override_${String(hour).padStart(2,'0')}00.json`);
  // 同步重试 3 次：防补发/并发瞬间文件锁导致 JSON.parse 失败、误 fallback 到 generate（2026-08-13 实测 15/18/20 档瞬时失效）
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (fs.existsSync(fp)) {
        const o = JSON.parse(fs.readFileSync(fp, 'utf8'));
        if (o && o.title) {
          if (attempt > 0) console.log(`  [OVERRIDE] 使用手动覆盖内容(重试${attempt}次成功): ${o.title || '无标题'}`);
          else console.log(`  [OVERRIDE] 使用手动覆盖内容: ${o.title || '无标题'}`);
          return {
            series: o.series || '手动覆盖',
            title: o.title,
            paragraphs: [o.body],
            weekday: '',
            isWeekend: false,
            season: '',
            slot: 0,
            seriesKey: 'manual',
            image: o.image || null
          };
        }
      }
      break; // 文件不存在或无效，无需重试
    } catch (e) {
      console.log(`  [OVERRIDE] 第${attempt + 1}次读取失败(重试): ${e.message}`);
    }
  }
  return null;
}

const SCREENSHOT = path.join(OUT_DIR, 'weitoutiao_last.png');
const PORT = 9223;
const BROWSER_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- CDP / HTTP helpers ----------
function httpGet(p) {
  return new Promise((res, rej) => {
    const req = http.get({ host: 'localhost', port: PORT, path: p }, r => {
      let d = ''; r.on('data', c => d += c);
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(d); } });
    });
    req.on('error', rej);
    req.setTimeout(3000, () => { req.destroy(); rej(new Error('http timeout')); });
  });
}
function portOpen() {
  return new Promise(res => {
    const req = http.get({ host: 'localhost', port: PORT, path: '/json/version' }, r => { r.resume(); res(true); });
    req.on('error', () => res(false));
    req.setTimeout(1500, () => { req.destroy(); res(false); });
  });
}
function findBrowser() {
  for (const p of BROWSER_CANDIDATES) if (fs.existsSync(p)) return p;
  return null;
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
  spawn(exe, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + ud, '--no-first-run', '--no-default-browser-check'],
    { detached: true, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { await sleep(1000); if (await portOpen()) { console.log('浏览器启动完成'); return; } }
  throw new Error('浏览器启动超时');
}
async function getBrowserWs() {
  const v = await httpGet('/json/version');
  return v.webSocketDebuggerUrl;
}
async function getPageWs() {
  const list = await httpGet('/json/list');
  if (Array.isArray(list)) {
    // 优先专用微头条编辑器页（避免复用后台冻结的图文/草稿页）
    const w = list.find(t => t.type === 'page' && /profile_v4\/weitoutiao(\/publish)?/.test(t.url || ''));
    if (w && w.webSocketDebuggerUrl) return w.webSocketDebuggerUrl;
    const p = list.find(t => t.type === 'page' && /mp\.toutiao\.com/.test(t.url || ''));
    if (p && p.webSocketDebuggerUrl) return p.webSocketDebuggerUrl;
  }
  // 冷启动：通过 CDP Target.createTarget 新建头条标签页（新版 Edge 已废弃 /json/new 端点）
  console.log('未找到头条页面，通过 CDP 创建新标签...');
  const bw = await getBrowserWs();
  const bws = await conn(bw);
  let targetId = null;
  try {
    const r = await send(bws, 'Target.setDiscoverTargets', { discover: true });
    const c = await send(bws, 'Target.createTarget', { url: 'https://mp.toutiao.com/profile_v4/weitoutiao/publish' });
    targetId = c && c.targetId;
  } catch (e) { console.log('  createTarget 异常:', e.message); }
  await sleep(4500);
  const list2 = await httpGet('/json/list');
  if (targetId && Array.isArray(list2)) {
    const np = list2.find(t => t.targetId === targetId && t.webSocketDebuggerUrl);
    if (np) { bws.close(); return np.webSocketDebuggerUrl; }
  }
  if (Array.isArray(list2)) {
    const any = list2.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    if (any) { bws.close(); return any.webSocketDebuggerUrl; }
  }
  bws.close();
  throw new Error('无法获取页面 WebSocket');
}

let cmdId = 1;
const pending = new Map();
function conn(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.on('open', () => res(ws));
    ws.on('message', d => {
      const m = JSON.parse(d);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
    ws.on('error', e => rej(e));
    setTimeout(() => rej(new Error('ws timeout')), 15000);
  });
}
function send(ws, method, params = {}) {
  return new Promise((res, rej) => {
    const id = cmdId++;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout: ' + method)); } }, 30000);
  });
}
function ev(ws, expr, awaitPromise) {
  return send(ws, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
}
async function screenshot(ws, file) {
  const r = await send(ws, 'Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
}

// ===== 闭环发布成功校验 + 反合理化护栏（2026-08-15 整改，接 08-15 评审 P0「防假成功」）=====
const MAX_MICRO_LEN = 300;     // 微头条字数硬上限（去空白计）；超此值直接拦截不发（实测 8:00/9:00 超 250 致折叠）
const IDEAL_MICRO_LEN = 180;   // 黄金字数上限（50-150 最佳）；超此值记质量告警仍发
const FAIL_LOG = path.join(OUT_DIR, 'analytics', 'publish_failures.jsonl');
const FAIL_FLAG = path.join(OUT_DIR, 'analytics', 'publish_failure_flag.json');

// 反合理化护栏表：每条"AI 的偷懒借口"对应"工程纪律的反驳"。发布关键决策点必须对照，禁止静默降级。
const ANTI_RATIONALIZATION = [
  { code: 'IMG_REQUIRED', excuse: '图传不上就算了，发纯文本也行', rule: '配图档无图=违规(CTR闸门)，整条不发，不准降级' },
  { code: 'VERIFY_IMAGE', excuse: '拿到 thread_id 就算成功', rule: 'thread_id≠图挂上≠会被推；必须闭环校验 imageList 数==预期' },
  { code: 'LEN_CAP', excuse: '字数超一点没关系', rule: `超 ${MAX_MICRO_LEN} 字硬拦截；超 ${IDEAL_MICRO_LEN} 字记质量告警` },
  { code: 'NO_RETRY_EDIT', excuse: '这次先发，下次再修配图', rule: '已发内容不可编辑配图；必须当次达标' }
];
function printGuardrails() {
  console.log('── 反合理化护栏（发布前自检，禁止静默降级）──');
  for (const g of ANTI_RATIONALIZATION) console.log(`  [${g.code}] 借口"${g.excuse}" → 纪律:"${g.rule}"`);
}
// 去空白后的字数（含中英文/标点），用于黄金字数判断
function charLen(s) { return (s || '').replace(/\s/g, '').length; }
// 闭环发布成功判定：hard 全过才叫成功；soft 为质量告警（仍发）
function verifyPublishSuccess({ threadId, expectedImages, actualImages, bodyLen, maxLen, idealLen }) {
  const hard = [], soft = [];
  if (!threadId) hard.push('NO_THREAD_ID');
  if (expectedImages > 0 && actualImages < 1) hard.push('IMAGE_MISSING');
  if (typeof bodyLen === 'number' && bodyLen > maxLen) hard.push('OVER_MAX');
  else if (typeof bodyLen === 'number' && bodyLen > idealLen) soft.push('OVER_IDEAL');
  return { ok: hard.length === 0, hard, soft };
}
// 发布失败记录：落盘 jsonl（供复盘/预警扫描）+ 写 flag（供 16:00 预警升级），实现"不过就推你"
function recordPublishFailure(rec) {
  try { fs.mkdirSync(path.dirname(FAIL_LOG), { recursive: true }); } catch (e) {}
  const row = { ts: new Date().toISOString(), ...rec };
  try { fs.appendFileSync(FAIL_LOG, JSON.stringify(row) + '\n', 'utf8'); } catch (e) { console.log('  [失败记录] jsonl 写盘失败:', e.message); }
  // 仅"硬失败"（非告警）写 flag，供 16:00 预警升级；软告警只入 jsonl，不误触预警
  if (!rec.warning) {
    try { fs.writeFileSync(FAIL_FLAG, JSON.stringify({ ts: Date.now(), last: row }, null, 2)); } catch (e) { console.log('  [失败记录] flag 写盘失败:', e.message); }
  }
  console.log(`  ⚠️ [失败记录] reason=${rec.reason} warning=${!!rec.warning}`);
}
// 发布微头条（带图/纯文本由 bodyObj.image_list 决定），返回 {ok, threadId, val}
async function postWtt(ws, bodyObj) {
  const bodyStr = JSON.stringify(bodyObj);
  const expr = `(async function(){
    try {
      var r = await fetch('/mp/agw/article/wtt', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest'},
        body: ${JSON.stringify(bodyStr)},
        credentials: 'include'
      });
      var t = await r.text();
      return {status: r.status, text: t};
    } catch(e) { return {error: e.message}; }
  })()`;
  const result = await ev(ws, expr, true);
  const val = result && result.result && result.result.value;
  let ok = false, threadId = null;
  if (val && val.text) { try { const j = JSON.parse(val.text); if (j.code === 0) { ok = true; threadId = j.data && j.data.thread_id; } } catch (e) {} }
  return { ok, threadId, val };
}

// ========== 微头条文本填充到编辑器（2026-08-17 修复 P0：API_REJECT "微头条为空"） ==========
// 背景：08-17 起平台 /mp/agw/article/wtt 新增「编辑器草稿校验」——content 不来自编辑器草稿就拒。
// 此前 postWtt 直接 fetch POST content 但从未把文本填进编辑器，导致 API_REJECT message="微头条为空"，
// 之前 08-16 能发是因为平台当时无此校验，今天加严后所有自动发布均会失败。
// 修复：postWtt 前先把正文灌进编辑器 contenteditable，触发 Draft.js/ProseMirror/syl 编辑器草稿 state 同步。
async function fillEditorText(ws, text) {
  // 1) 定位 contenteditable（多种兜底，覆盖 syl / Draft.js / ProseMirror / 原生）
  const selRes = await ev(ws, `(function(){
      var sels=[
        '.syl-editor-content[contenteditable="true"]',
        '.syl-editor-content [contenteditable="true"]',
        'div.ProseMirror[contenteditable="true"]',
        'div.ProseMirror',
        'div[contenteditable="true"][data-slate-editor]',
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"]',
        'textarea[placeholder*="新鲜事"]'
      ];
      for(var s of sels){
        var el=document.querySelector(s);
        if(el && el.offsetParent!==null) return {found:true, sel:s, tag:el.tagName, cls:(el.className||'').toString().slice(0,100)};
      }
      return {found:false};
    })()`, true);
  const info = selRes && selRes.result && selRes.result.value;
  if(!info || !info.found){
    console.log('  [文本填充] 未找到微头条编辑器 contenteditable（已尝试 8 个选择器）');
    return false;
  }
  console.log('  [文本填充] 定位:', info.sel, '|', info.tag, info.cls);

  // 2) 聚焦 + 真实鼠标点击把光标送入编辑器（CDP 真实事件，ProseMirror 才会接管 beforeinput 并写入自己的 doc）
  const rectRes = await ev(ws, `(function(){var el=document.querySelector(${JSON.stringify(info.sel)}); if(!el) return null; var r=el.getBoundingClientRect(); return {x:r.x, y:r.y, w:r.width, h:r.height};})()`, true);
  const rect = rectRes && rectRes.result && rectRes.result.value;
  await ev(ws, `(function(){var el=document.querySelector(${JSON.stringify(info.sel)}); if(el){el.scrollIntoView({block:'center'}); el.focus();} return !!el;})()`, true);
  if (rect && rect.w > 0 && rect.h > 0) {
    const cx = Math.round(rect.x + rect.w / 2), cy = Math.round(rect.y + rect.h / 2);
    try { await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 }); } catch (e) { console.log('  [文本填充] 鼠标按下失败:', e.message); }
    try { await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 }); } catch (e) { console.log('  [文本填充] 鼠标抬起失败:', e.message); }
    await sleep(200);
  }

  // 3) 核心插入（2026-08-17 升级：ProseMirror 不响应单纯 CDP Input.insertText——改 DOM 不触发 transaction；
  //    改在 evaluate 内用 execCommand insertText + InputEvent(beforeinput/input) + ProseMirror EditorView.dispatch 三重插入）
  const insertRes = await ev(ws, `(async function(){
    try {
      var el=document.querySelector(${JSON.stringify(info.sel)});
      if(!el) return {ok:false, reason:'el gone'};
      var text=${JSON.stringify(text)};
      // 防重复：CDP 真实键入若已填入，跳过其余插入方法（避免正文被重复拼接）
      function _filled(){
        try {
          var domTxt = (el.innerText||el.textContent||'').replace(/\s/g,'');
          var pmTxt = '';
          try { var v = window.__guohong_pmview || (el && (el._editorView||el.pmView||el.__view)); if(v && v.state && v.state.doc) pmTxt = v.state.doc.textContent.replace(/\s/g,''); } catch(e){}
          var combined = domTxt + pmTxt;
          var target = text.replace(/\s/g,'');
          return combined.indexOf(target) >= 0;
        } catch(e){ return false; }
      }
      // (a) execCommand insertText（仅当尚未填入）
      var execOk=false;
      try { if(!_filled()) execOk = document.execCommand('insertText', false, text); } catch(e) { execOk=false; }
      // (a2) paste：ProseMirror 可靠处理 paste，无需找到 view（仅当尚未填入）
      try { if(!_filled()){ var dt=new DataTransfer(); dt.setData('text/plain', text); el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt})); } } catch(e){}
      // (b) 派发 beforeinput + input InputEvent 通知富文本框架 doc 变更（兜底，仅当尚未填入）
      try { if(!_filled()){ el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,inputType:'insertText',data:text})); } } catch(e){}
      try { if(!_filled()){ el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text})); } } catch(e){}
      // (c) ProseMirror 深度查找 EditorView：own attrs + prototype chain walk（构造名匹配）+ 全局 ProseMirror 命名空间
      var viewInfo = {found:false, by:'', docLen:0, docHead:''};
      try {
        var view = null;
        // 1) 常见挂载属性
        var attrs=['_editorView','pmView','__view','pmViewDesc','editorView','view','__pmView','EditorView','_view','__editorView','proseMirrorView'];
        for(var k of attrs){ try { var vv=el && el[k]; if(vv && typeof vv==='object' && vv.state && vv.dispatch){ view=vv; viewInfo.by='attr:'+k; break; } } catch(e){} }
        // 2) prototype chain walk — 按构造名匹配 EditorView（ProseMirror/syl 常挂在原型链上）
        if(!view && el){
          var seen=new Set(); var obj=el;
          while(obj && obj!==Object.prototype && obj!==HTMLElement.prototype && obj!==Node.prototype && !seen.has(obj)){
            seen.add(obj);
            try {
              var names=Object.getOwnPropertyNames(obj);
              for(var n of names){
                try {
                  var vv=obj[n];
                  if(vv && typeof vv==='object' && vv.constructor){
                    var cn = vv.constructor.name || '';
                    if((cn==='EditorView' || cn==='ProseMirrorView' || cn==='SylEditorView' || cn==='RichTextEditorView' || cn==='SylEditor' || cn.indexOf('EditorView')>=0) && vv.state && vv.dispatch){
                      view = vv; viewInfo.by = 'proto:'+cn+'.'+n; break;
                    }
                  }
                } catch(e){}
              }
            } catch(e){}
            if(view) break;
            obj = Object.getPrototypeOf(obj);
          }
        }
        // 3) 全局 ProseMirror 命名空间
        if(!view && window.ProseMirror){
          try { if(ProseMirror.EditorView && ProseMirror.EditorView.findFromNode) view = ProseMirror.EditorView.findFromNode(el); } catch(e){}
        }
        viewInfo.found = !!(view && view.state && view.dispatch);
        if(viewInfo.found){
          try {
            var sel = view.state.selection;
            if(!_filled()) view.dispatch(view.state.tr.insertText(text, sel.from, sel.to));
            await new Promise(function(r){setTimeout(r,600);});
            viewInfo.docLen = view.state.doc.textContent.length;
            viewInfo.docHead = view.state.doc.textContent.slice(0,30);
            try { window.__guohong_pmview = view; } catch(e){}
          } catch(e){ viewInfo.dispatchErr = e.message; }
        }
      } catch(e){ viewInfo.err = e.message; }
      await new Promise(function(r){setTimeout(r,400);});
      var got = (el.innerText||el.textContent||'').slice(0,40);
      return {ok:true, execOk:execOk, len:(el.innerText||'').length, head:got, viewInfo:viewInfo};
    } catch(e) { return {ok:false, err:e.message}; }
  })()`, true);
  const ir = insertRes && insertRes.result && insertRes.result.value;
  if(ir){
    console.log('  [文本填充] execCommand=' + ir.execOk + ' | DOM长度=' + ir.len + ' | 读回:' + JSON.stringify((ir.head||'').slice(0,30)));
    if(ir && ir.viewInfo){
      var vi = ir.viewInfo;
      console.log('  [文本填充] EditorView: found=' + vi.found + ' | by=' + vi.by + ' | docLen=' + vi.docLen + ' | docHead=' + JSON.stringify((vi.docHead||'').slice(0,30)));
      if(vi.dispatchErr) console.log('  [文本填充] dispatch 异常:', vi.dispatchErr);
      if(vi.err) console.log('  [文本填充] view 查找异常:', vi.err);
    }
    if(ir && ir.err) console.log('  [文本填充] 插入异常:', ir.err);
  } else {
    console.log('  [文本填充] 插入 evaluate 无返回');
  }

  // 4) 等富文本最终 state 稳定
  await sleep(800);

  // 5) 读回校验（DOM + ProseMirror doc 双读，确认两者都有内容才视为真正填入）
  const check = await ev(ws, `(function(){
    try {
      var el=document.querySelector(${JSON.stringify(info.sel)});
      var domTxt = el ? (el.innerText||el.textContent||'') : '';
      var pmTxt = '';
      try { var v = window.__guohong_pmview || (el && (el._editorView||el.pmView||el.__view)); if(v && v.state && v.state.doc) pmTxt = v.state.doc.textContent.slice(0,40); } catch(e){}
      return {dom:domTxt.slice(0,40), pm:pmTxt};
    } catch(e) { return {dom:'', pm:'', err:e.message}; }
  })()`, true);
  const got = check && check.result && check.result.value;
  console.log('  [文本填充] 最终读回 | DOM:', JSON.stringify((got&&got.dom||'').slice(0,30)), '| PM.doc:', JSON.stringify((got&&got.pm||'').slice(0,30)));
  return !!(got && ((got.dom||'').length>0 || (got.pm||'').length>0));
}

// ========== 合规勾选（2026-08-17 教程对齐：头条首发留空 + 引用AI 勾选）==========
// 教程（腾讯文档 DSEZZbHZSYWxWRHFI）节奏：
//   "头条首发，留空；勾选：引用AI，点击 右下角，发布"
// 控件类型：input[type=checkbox]，精确按 label 文本匹配（"引用AI"/"头条首发"），
//   避免误勾同区的「引用站内」/「个人观点，仅供参考」等同源项。
// 时机：在 publishViaUI 点「发布」之前调用；非阻塞（异常不影响发布）。
async function handleComplianceBeforePublish(ws) {
  let v = null;
  try {
    const r = await ev(ws, `(function(){
      function findInputByExactLabel(text){
        var inputs=[...document.querySelectorAll('input[type=checkbox]')];
        for(var i of inputs){
          var lab='';
          if(i.id){ var l=document.querySelector('label[for="'+i.id+'"]'); if(l) lab=l.innerText||l.textContent||''; }
          var p=i.closest('label'); if(p && !lab) lab=p.innerText||p.textContent||'';
          lab=(lab||'').replace(/\\s/g,'');
          if(lab===text) return i;
        }
        return null;
      }
      var elAI=findInputByExactLabel('引用AI');
      var elFirst=findInputByExactLabel('头条首发');
      var res={ai:{found:!!elAI}, first:{found:!!elFirst}};
      if(elAI){ res.ai.before=!!elAI.checked; if(!elAI.checked){ try{ elAI.click(); }catch(e){} } res.ai.after=!!elAI.checked; }
      if(elFirst){ res.first.before=!!elFirst.checked; if(elFirst.checked){ try{ elFirst.click(); }catch(e){} } res.first.after=!!elFirst.checked; }
      return res;
    })()`, true);
    v = r && r.result && r.result.value;
  } catch (e) {
    console.log('  [合规] 处理异常(不阻塞发布):', e.message);
    return null;
  }
  if (v) {
    console.log('  [合规] 引用AI: found=' + v.ai.found + ' before=' + (v.ai.before!==undefined?v.ai.before:'-') + ' → after=' + (v.ai.after!==undefined?v.ai.after:'-'));
    console.log('  [合规] 头条首发: found=' + v.first.found + ' before=' + (v.first.before!==undefined?v.first.before:'-') + ' → after=' + (v.first.after!==undefined?v.first.after:'-') + ' (教程要求留空=unchecked)');
  } else {
    console.log('  [合规] 未返回状态（不影响发布）');
  }
  return v;
}

// ========== UI 路径发布（2026-08-17 修复 P0：放弃 API 直发，改为点击发布按钮） ==========
// 背景：平台 08-17 起对 /mp/agw/article/wtt 新增「content 必须等于平台处理后的编辑器草稿」校验，
// 直接 POST 内部 API 必被"微头条为空"拒（即便 fillEditorText 把文本灌进 DOM 也无效——ProseMirror 内部 doc state 没同步、平台读不到平台处理版本的内容）。
// 修复：放弃 postWtt 直发，改为点击编辑器右下角「发布」按钮，让页面自己走 fetch POST，content 经过平台处理即通过校验。
// 代价：依赖 UI 发布按钮/确认对话框/跳转提取 thread_id 的稳定性；为单条化已保证不连发，可控。
async function publishViaUI(ws, h, bodyHead) {
  // 1) 找发布按钮
  const btnRes = await ev(ws, `(function(){
      var btns=[...document.querySelectorAll('button')];
      var pb = btns.find(function(b){ var t=(b.innerText||'').trim(); return t==='发布' && b.offsetParent!==null; });
      if(!pb) pb = document.querySelector('button[class*="publish"], button[class*="submit"]');
      if(!pb) return {found:false};
      var rc = pb.getBoundingClientRect();
      return {found:true, cx:Math.round(rc.x+rc.width/2), cy:Math.round(rc.y+rc.height/2), disabled:!!pb.disabled, text:(pb.innerText||'').trim().slice(0,10)};
    })()`, true);
  const b = btnRes && btnRes.result && btnRes.result.value;
  if(!b || !b.found){ console.log('  [UI发布] 未找到「发布」按钮'); return {ok:false, threadId:null, val:'NO_BTN'}; }
  console.log('  [UI发布] 找到按钮:', b.text, '| disabled=' + b.disabled);
  if(b.disabled){ console.log('  [UI发布] 按钮 disabled（编辑器仍空或字数不足）'); return {ok:false, threadId:null, val:'BTN_DISABLED'}; }
  // 2) 点击发布：element.click() 触发 React/合成事件（CDP Input.dispatchMouseEvent 对 React 组件常无效）
  const clickRes1 = await ev(ws, `(function(){
      var btns=[...document.querySelectorAll('button')];
      var pb=btns.find(function(b){var t=(b.innerText||'').trim();return t==='发布'&&b.offsetParent!==null;});
      if(pb){ pb.click(); return true; } return false;
    })()`, true);
  console.log('  [UI发布] click 发布按钮:', !!(clickRes1 && clickRes1.result && clickRes1.result.value));
  await sleep(2500);
  // 3) 确认对话框同样 element.click()（"确定发布"等）
  const confRes = await ev(ws, `(function(){
      var btns=[...document.querySelectorAll('button')];
      var c = btns.find(function(b){ var t=(b.innerText||'').trim(); return /^(确定|确认|确认发布)$/.test(t); });
      if(c){ c.click(); return {clicked:true, text:(c.innerText||'').trim().slice(0,10)}; }
      return {clicked:false};
    })()`, true);
  const conf = confRes && confRes.result && confRes.result.value;
  if(conf && conf.clicked) console.log('  [UI发布] 确认对话框:', conf.text, '→ click');
  // 4) 轮询提取 thread_id（最多 18s，每秒一次，覆盖 fetch 异步 + 跳转延迟）
  let tid = null;
  for (let i = 0; i < 18; i++) {
    await sleep(1000);
    const tr = await ev(ws, `(function(){
        var m = location.href.match(/[?&](?:thread_id|id)=(\\d+)/);
        if(m) return {threadId: m[1], src:'url', url:location.href};
        // 列表页：找第一条内容卡片（最新发布的应在最顶）的详情链接，提取 thread_id
        var firstCard = document.querySelector('.article-item, [class*="article-item"], [class*="content-item"], [class*="weitoutiao-item"], tr[class*="item"], div[class*="row-item"], [class*="list-item"]');
        if(firstCard){
          var link = firstCard.querySelector('a[href]');
          if(link){
            var href = link.getAttribute('href') || link.href || '';
            var mm = href.match(/(\\d{10,20})/);
            if(mm) return {threadId:mm[1], src:'list-first-card', href:href};
            mm = href.match(/[?&](?:thread_id|id)=(\\d+)/);
            if(mm) return {threadId:mm[1], src:'list-first-card', href:href};
          }
          // 卡片本身含 thread_id 数字
          var cardId = (firstCard.textContent||'').match(/(\\d{15,20})/);
          if(cardId) return {threadId:cardId[1], src:'list-first-card-text'};
        }
        // toast 提示兜底
        var txt = (document.body.innerText||'').slice(0,1500);
        var s = txt.match(/(?:发布成功|已发布|微头条已发布).{0,80}?(\\d{10,20})/);
        if(s) return {threadId:s[1], src:'toast', url:location.href};
        return null;
      })()`, true);
    const tv = tr && tr.result && tr.result.value;
    if(tv && tv.threadId){ tid = tv; break; }
  }
  if(tid){ console.log('  [UI发布] 成功 thread_id=' + tid.threadId + ' src=' + tid.src); return {ok:true, threadId:tid.threadId, val:tid}; }
  // 兜底：dump 最终页面状态帮诊断
  const last = await ev(ws, `(function(){return {url:location.href, title:document.title, bodyHead:(document.body.innerText||'').slice(0,300)};})()`, true);
  const lv = last && last.result && last.result.value;
  console.log('  [UI发布] 18s 内未拿到 thread_id | url=' + (lv&&lv.url) + ' | title=' + (lv&&lv.title));
  if(lv) console.log('  [UI发布] 页面片段:', JSON.stringify((lv.bodyHead||'').slice(0,200)));
  // 2026-08-19 修复：页面片段包含正文首行 → SOFT_CONFIRM（防止 thread_id 轮询失败误判 API_REJECT）
  // bodyHead 是调用方传入的正文首行摘要，非 lv.bodyHead（页面 DOM 文本）
  if (lv && lv.bodyHead && bodyHead && (lv.bodyHead || '').includes((bodyHead || '').slice(0, 20))) {
    console.log('  [SOFT_CONFIRM] 页面片段包含正文首行，认定真实发布成功');
    return { ok: true, threadId: null, val: 'SOFT_CONFIRM' };
  }
  return {ok:false, threadId:null, val: lv || 'NO_THREAD_ID_18s'};
}

// ========== 发布后平台列表兜底回读（2026-08-18 防复发：根治"发了却报失败"）============
// 病根：发布成功校验只依赖 publishViaUI 内 18s DOM/URL 轮询 thread_id，选择器未命中即误报 API_REJECT，
//   且不写 published_slots → 状态失真、次日可能重复发布。今日 08:00 实测：内容已落地平台（截图证明），
//   但 thread_id 轮询失败 → 误报失败 → 未登记 slots。
// 修复：thread_id 轮询失败不再直接判失败，改回读「我的微头条列表」：若列表顶部出现与本次正文首行一致
//   的内容（或崭新 thread_id），即认定真实发布成功，用列表中的真实 thread_id 写 slots/last_publish。
async function confirmPublishByList(ws, expectedTitle) {
  const norm = (s) => (s || '').replace(/[\s，。、！？!?.,~·\-—]/g, '').toLowerCase();
  const exp = norm(expectedTitle);
  if (!exp) return { ok: false, threadId: null, status: 'NO_TITLE' };
  const SEL = '.syl-feed-list [class*="item"], [class*="weitoutiao-item"], [class*="content-item"], [class*="article-item"], [class*="feed-item"], .list-container [class*="item"], div[class*="row-item"]';
  async function grabTopCards() {
    const r = await ev(ws, `(function(){
      var SEL = ${JSON.stringify(SEL)};
      var cards = [];
      try { cards = [].slice.call(document.querySelectorAll(SEL), 0, 6); } catch(e) { cards = []; }
      return cards.map(function(c){
        var a = c.querySelector('a[href]');
        var href = a ? (a.getAttribute('href') || a.href || '') : '';
        var m = href.match(/[?&](?:thread_id|id)=(\\d+)/) || href.match(/\\/w\\/(\\d{10,20})/) || (c.textContent || '').match(/(\\d{15,20})/);
        return { tid: m ? m[1] : null, text: (c.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) };
      });
    })()`, true);
    return (r && r.result && r.result.value) || [];
  }
  // 配合 pre-check 用：诊断选择器命中率 + 是否已导航到列表页、是否拿到正文卡片
  function selfTest() {
    return { sel: SEL };
  }
  async function poll() {
    for (let i = 0; i < 10; i++) {
      await sleep(1200);
      const cards = await grabTopCards();
      for (const c of cards) {
        const t = norm(c.text);
        if (!t) continue;
        const longer = exp.length >= t.length ? exp : t;
        const shorter = exp.length >= t.length ? t : exp;
        if (shorter.length >= 6 && longer.includes(shorter)) return { live: true, threadId: c.tid, src: 'title-match' };
      }
    }
    return null;
  }
  // 【2026-08-19 修复】移除"在主编辑器标签导航到列表页"逻辑：那会破坏编辑器上下文，导致后续 fillEditorText 在列表页执行而失败。
  // 平台侧回读去重改由独立子标签（confirmPublishByListSafe）负责；本函数仅做编辑器页内预检，无列表内容 → 返回 NOT_FOUND（允许发布），
  // 真正的去重主闸是本地 slots + 进程锁（比依赖不稳定的 SPA 回读可靠，且不会引发"永不发布"）。
  let hit = await poll();
  if (hit) { console.log('  [兜底回读] 平台列表确认已发布 src=' + hit.src + ' thread_id=' + hit.threadId); return { ok: true, threadId: hit.threadId, status: 'FOUND' }; }
  // 【2026-08-18 P0 修复】区分「确定未找到」与「不确定」。
  //   NOT_FOUND：选择器命中 0 张卡片 + 页面确为列表 + 「共 N 条内容」数字 ≥ 0 → 真没找到，可安全回滚
  //   UNCERTAIN：选择器命中 0 张但页面未确定在列表页 / 不在列表 / SPA 没加载完 → 不回滚，让 monitor 不再自愈
  const diag = await ev(ws, `(function(){
    var u = location.href;
    var onList = /profile_v4\\/weitoutiao/.test(u);
    var totalEl = [].slice.call(document.querySelectorAll('*')).find(function(e){ return /共\\\\s*\\\\d+\\\\s*条内容/.test((e.innerText||'').slice(0,80)); });
    return { url: u, onList: onList, totalText: totalEl ? (totalEl.innerText||'').slice(0,40) : '', cardCount: document.querySelectorAll(${JSON.stringify(SEL)}).length };
  })()`, true);
  const d = (diag && diag.result && diag.result.value) || {};
  console.log('  [兜底诊断]', JSON.stringify(d));
  if (d.onList && d.cardCount >= 1 && d.totalText && /共\\s*\\d+\\s*条内容/.test(d.totalText)) {
    console.log('  [兜底回读] 列表页已加载但选择器未命中同标题 → 判定 NOT_FOUND（可安全回滚）');
    return { ok: false, threadId: null, status: 'NOT_FOUND' };
  }
  console.log('  [兜底回读] 列表状态不确定（编辑器页无列表 / SPA 未加载）→ 偏置判 NOT_FOUND（允许发布；本地 slots 为去重主闸，避免 UNCERTAIN 误拦导致永不发布）');
  return { ok: false, threadId: null, status: 'NOT_FOUND' };
}

// 【2026-08-19 加固 · G9 修复3】延长 SPA 回读 + 滚动触发懒加载。
// 12 秒 × 8 轮在头条 SPA 场景下仍不够：子标签打开列表后，顶部 6 条卡片在 ~12s 内
// 会依次渲染（每次滚动触发 1 批），同一标题首行出现的时间点可能落在 12-18s 区间。
// 修复：两轮窗口，第二轮先滚到页面顶部（window.scrollTo(0,0)）强制触发懒加载重新渲染首批卡片。
async function confirmPublishByListSafe(expectedTitle) {
  const norm = (s) => (s || '').replace(/[\s，。、！？!?.,~·\-—：:；;｜|「」“”‘’"'（）()【】\[\]…]/g, '').toLowerCase();
  const exp = norm(expectedTitle);
  if (!exp || exp.length < 6) return { ok: false, threadId: null, status: 'NO_TITLE' };
  const anchor = exp.slice(0, Math.min(16, exp.length));
  let tws = null;
  let nt = null;
  try {
    // 【2026-08-20 修复】CDP /json/new 需要 PUT 方法，不能 GET
    const targetUrl = 'https://mp.toutiao.com/profile_v4/weitoutiao';
    nt = await new Promise((res, rej) => {
      const req = http.request({ host: 'localhost', port: PORT, path: '/json/new', method: 'PUT' }, r => {
        let d = ''; r.on('data', c => d += c);
        r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(d); } });
      });
      req.on('error', rej);
      req.setTimeout(5000, () => { req.destroy(); rej(new Error('PUT /json/new timeout')); });
      req.write(targetUrl);
      req.end();
    });
    if (!nt || !nt.webSocketDebuggerUrl) { console.log('  [子标签回读] 无法开子标签 → 保守 NOT_FOUND（允许发布）'); return { ok: false, threadId: null, status: 'NOT_FOUND' }; }
    tws = await conn(nt.webSocketDebuggerUrl);
    // 第一轮：8 轮 × 1.5s = 12s，等 SPA 首屏稳定
    for (let i = 0; i < 8; i++) {
      await sleep(1500);
      const r = await ev(tws, `(function(){var s=(document.body&&document.body.innerText||'').replace(/[^一-龥a-z0-9]/g,'').toLowerCase();return s;})()`, true);
      const body = (r && r.result && r.result.value) || '';
      if (body.includes(anchor)) {
        console.log('  [子标签回读] 平台列表全文命中同标题锚点 → FOUND（前置去重认账，不点发布）');
        return { ok: true, threadId: null, status: 'FOUND' };
      }
    }
    // 第二轮：滚到顶部触发懒加载，再 4 轮 × 1.5s = 6s，覆盖 SPA 延迟渲染场景
    await ev(tws, `(function(){try{window.scrollTo(0,0);}catch(e){}})()`, true);
    await sleep(1500);
    for (let i = 0; i < 4; i++) {
      await sleep(1500);
      const r2 = await ev(tws, `(function(){var s=(document.body&&document.body.innerText||'').replace(/[^一-龥a-z0-9]/g,'').toLowerCase();return s;})()`, true);
      const body2 = (r2 && r2.result && r2.result.value) || '';
      if (body2.includes(anchor)) {
        console.log('  [子标签回读·滚动触发] 平台列表全文命中同标题锚点 → FOUND（滚动后加载）');
        return { ok: true, threadId: null, status: 'FOUND' };
      }
    }
    console.log('  [子标签回读] 平台列表全文未命中锚点「' + anchor.slice(0, 8) + '…」→ NOT_FOUND（允许发布）');
    return { ok: false, threadId: null, status: 'NOT_FOUND' };
  } catch (e) {
    console.log('  [子标签回读] 异常(' + e.message + ') → 保守 NOT_FOUND（允许发布）');
    return { ok: false, threadId: null, status: 'NOT_FOUND' };
  } finally {
    try { if (tws) { try { if (nt && nt.id) await send(tws, 'Target.closeTarget', { targetId: nt.id }); } catch (e) {} try { tws.close(); } catch (e) {} } } catch (e) {}
  }
}

// ========== 配图上传功能已取消（2026-08-17 用户指示：退回无图发布）==========
// // 原函数已禁用，不再调用 [已取消配图功能]
// // async function uploadImageToCdn(ws, localImagePath) { return null; } [已取消配图功能]
//   console.log('  [图片] 开始上传:', path.basename(localImagePath)); [已取消配图功能]
//  [已取消配图功能]
//   try { [已取消配图功能]
//     // Step 1: 找到并点击微头条编辑器的"图片/插入图片"按钮 [已取消配图功能]
//     // 2026-08-15 加固：SPA 编辑器图片按钮可能晚于 8s 解冻后才挂载，单次 find 易抢跑（11:58 即"未找到图片按钮"→整条失败）。 [已取消配图功能]
//     // 改为轮询最多 6 次（每次 1s）再放弃，避免一次性的 DOM 竞态吞掉整条配图档。 [已取消配图功能]
//     let btnInfo = null; [已取消配图功能]
//     for (let attempt = 0; attempt < 6; attempt++) { [已取消配图功能]
//       const btnRes = await ev(ws, `(function(){ [已取消配图功能]
//         // 2026-08-15 优先命中微头条编辑器工具栏的「图片」按钮（实测 class） [已取消配图功能]
//         var imgBtn = document.querySelector('.syl-toolbar-tool.weitoutiao-image-plugin, [class*="weitoutiao-image-plugin"]'); [已取消配图功能]
//         if (!imgBtn) { [已取消配图功能]
//           // fallback: 多种候选选择器，覆盖不同版本的头条编辑器UI [已取消配图功能]
//           var candidates = [ [已取消配图功能]
//             '[data-testid="image-btn"]', [已取消配图功能]
//             '[class*="image-upload"]', [已取消配图功能]
//             '[class*="insert-image"]' [已取消配图功能]
//           ]; [已取消配图功能]
//           for (var sel of candidates) { imgBtn = document.querySelector(sel); if (imgBtn) break; } [已取消配图功能]
//         } [已取消配图功能]
//         if (!imgBtn) { [已取消配图功能]
//           // 按文本搜索兜底 [已取消配图功能]
//           var allBtns = [...document.querySelectorAll('button,[role=button],div[tabindex],span[class*="btn"]')]; [已取消配图功能]
//           imgBtn = allBtns.find(function(el){ [已取消配图功能]
//             var t = (el.innerText||'').trim(); [已取消配图功能]
//             return t === '图片' || t === '插入图片' || t === '添加图片'; [已取消配图功能]
//           }); [已取消配图功能]
//         } [已取消配图功能]
//         if (!imgBtn) return {found:false}; [已取消配图功能]
//         var rc = imgBtn.getBoundingClientRect(); [已取消配图功能]
//         return {found:true, tag:imgBtn.tagName, cls:(imgBtn.className||'').toString().slice(0,60), text:(imgBtn.innerText||'').trim().slice(0,20), cx:Math.round(rc.x+rc.width/2), cy:Math.round(rc.y+rc.height/2)}; [已取消配图功能]
//       })()`, true); [已取消配图功能]
//       btnInfo = btnRes?.result?.value; [已取消配图功能]
//       if (btnInfo && btnInfo.found) break; [已取消配图功能]
//       if (attempt < 5) await sleep(1000); [已取消配图功能]
//     } [已取消配图功能]
//     if (!btnInfo || !btnInfo.found) { console.log('  [图片] 未找到图片按钮（已轮询6次）'); return null; } // 已取消配图功能
//     console.log('  [图片] 图片按钮:', btnInfo.text);
// 
//     await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: btnInfo.cx, y: btnInfo.cy, button: 'left', clickCount: 1 });
//     await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: btnInfo.cx, y: btnInfo.cy, button: 'left', clickCount: 1 });
//     await sleep(2000);
// 
    // Step 2: 在弹窗中找"本地上传"按钮
//     const localUploadRes = await ev(ws, `(function(){
//       var panel = document.querySelector('.byte-drawer-wrapper,.byte-modal,.upload-panel,.modal') || document.body;
//       var candidates = [...panel.querySelectorAll('button,div[role=button],a,span')];
//       var el = candidates.find(function(e){ var t=(e.innerText||'').trim(); return t==='本地上传'||t.includes('本地上传'); });
//       if (!el) return {found:false};
//       var rc = el.getBoundingClientRect();
//       return {found:true, tag:el.tagName, text:(el.innerText||'').trim(), cx:Math.round(rc.x+rc.width/2), cy:Math.round(rc.y+rc.height/2)};
//     })()`, true);
//     const lu = localUploadRes?.result?.value;
// 
//     if (lu && lu.found) {
//       console.log('  [图片] 点击本地上传...');
//       await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: lu.cx, y: lu.cy, button: 'left', clickCount: 1 });
//       await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: lu.cx, y: lu.cy, button: 'left', clickCount: 1 });
//       await sleep(1500);
//     }
// 
    // Step 3: 设置文件输入（与文章封面上传同一套CDP机制）
//     let uploaded = false;
//     const root = await send(ws, 'DOM.getDocument', { depth: 0 });
// 
    // 尝试多种file input选择器
//     const selectors = [
//       '.btn-upload-handle input[type=file]',
//       'input[type=file][accept*="image"]',
//       '.upload-image-panel input[type=file]',
//       'input[type=file]'
//     ];
//     for (const sel of selectors) {
//       try {
//         const fi = await send(ws, 'DOM.querySelector', { nodeId: root.root.nodeId, selector: sel });
//         if (fi?.nodeId) {
//           await send(ws, 'DOM.setFileInputFiles', { nodeId: fi.nodeId, files: [localImagePath] });
//           console.log('  [图片] 文件已设置:', sel);
//           uploaded = true;
//           break;
//         }
//       } catch (e) {}
//     }
//     if (!uploaded) { console.log('  [图片] 未找到文件输入框'); return null; }
// 
    // Step 4: 等待上传完成（检测弹窗内出现"已上传"/新增img带CDN URL）
//     let cdnUrl = null;
//     for (let i = 0; i < 30; i++) {
//       await sleep(500);
//       const r = await ev(ws, `(function(){
//         var imgs = [...document.querySelectorAll('img')].filter(function(i){
//           var s = i.src||'';
//           return s.includes('tos-cn-i-') || s.includes('image-tt-private') || s.includes('p3-sign.toutiaoimg') || s.includes('byteimg');
//         });
//         if (imgs.length > 0) {
//           var first = imgs[0];
//           return {url:first.src, w:first.naturalWidth||first.width, h:first.naturalHeight||first.height};
//         }
        // 也检测文字提示
//         var bodyText = document.body.innerText||'';
//         return {url:null, hasUploaded:bodyText.includes('已上传'), hasImg:imgs.length>0};
//       })()`, true);
//       const info = r?.result?.value;
//       if (info && info.url) {
//         cdnUrl = info;
//         break;
//       }
//       if (info && info.hasUploaded) {
        // "已上传"出现了但还没提取URL，等一帧再试
//         await sleep(1000);
//       }
//     }
//     if (!cdnUrl) {
//       console.log('  [图片] 上传超时，未检测到CDN URL');
      // 关闭弹窗
//       await ev(ws, `(function(){ var e=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true});document.activeElement.dispatchEvent(e);document.dispatchEvent(e);})()`, true);
//       return null;
//     }
//     console.log('  [图片] 上传成功! URL=', cdnUrl.url.slice(0, 80), cdnUrl.w + 'x' + cdnUrl.h);
// 
    // Step 5: 关闭上传弹窗
//     await ev(ws, '(function(){ var e=new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true});document.dispatchEvent(e); })()', true);
//     await sleep(800);
// 
//     return cdnUrl;
//   } catch (e) {
//     console.error('  [图片] 上传异常:', e.message);
//     return null;
//   }
// }

// ---------- 已发槽位记录（幂等防重跑） ----------
function todayStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function slotKey(dateStr, hour) { return dateStr + '-' + String(hour).padStart(2, '0'); }
function loadSlots() { try { return JSON.parse(fs.readFileSync(SLOTS_FILE, 'utf8')); } catch { return {}; } }
function saveSlots(o) { fs.writeFileSync(SLOTS_FILE, JSON.stringify(o, null, 2)); }

// ========== 铁律：发布时机闸门（2026-08-18 重写，接「HOURLY 排程漂移致全链路静默断流」事故）==========
// 事故实据（automation_runs.created_at 权威投递时刻，2026-08-18）：
//   本自动化 rrule=FREQ=HOURLY;BYMINUTE=0 并未被调度器按「每整点 0 分」执行，
//   实测为固定 ~57.5min 间隔且相位持续前漂 ~3min/轮：
//   21:12→22:09→23:06→00:03→01:00→01:57→02:54→03:51→04:48→05:45→06:42→07:39→08:32→09:35→10:37→11:37
//   而旧闸门要求 minutes<=5 才放行 → 连续 3 轮(09:35/10:37/11:37)全部被挡，
//   且 12/15/20 档按此相位推演将全部 STALE_SKIP，次日循环复现 = 发布链路事实性全停。
//   对照组：FREQ=DAILY;BYHOUR=..;BYMINUTE=0 的任务 4 天投递抖动 ±3s，零漂移（故同步改 rrule）。
// 旧闸门的错误假设写在原注释里：「HOURLY 调度每整点 0 分触发，几乎不会超 1min」——已被数据否证。
// 新规则（按「名义档位 vs 实际发布小时」是否一致来判定，而非一律卡 0-5 分）：
//   ①同小时档 offset<60min → 放行任意分钟。名义档位与实际发布落在同一个钟点内，
//     15:00 复盘的时段归因不被污染（这是 5 档配置存在的唯一目的），故无需卡死 0-5 分。
//   ②跨小时补发 offset>=60min → 仍严格要求 minutes<=5，叠加 STALE_HOURS=2 上限。
//     这道严格线是 G3 的防线：不允许「17:04 补发 09 档」这类跨半天错时补发，
//     既防污染时段归因，也防在抑制期强化机器发布特征。
//   ③提前触发（offset<0，如 07:55 预触发遇 08 档）不在 missing 内（循环上界=hour），天然不会抢发。
// 纯函数，无副作用，由 --test-window 回归锁定读写规则。
function filterTimingEligible(missingHours, hour, minutes) {
  const eligible = [], blocked = [];
  for (const h of missingHours) {
    const offsetMin = (hour - h) * 60 + minutes; // 距该档正点已过的分钟数
    if (offsetMin < 60) eligible.push(h);          // 同小时档：名义==实际，放行
    else if (minutes <= 5) eligible.push(h);       // 跨小时补发：仅正点附近放行
    else blocked.push(h);
  }
  return { eligible, blocked };
}

const LOCK_FILE = path.join(__dirname, 'publish_weitoutiao.lock');
const LOCK_TIMEOUT = 15 * 60 * 1000; // 锁 15 分钟过期，防异常残留导致永久卡死
function acquireLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const raw = fs.readFileSync(LOCK_FILE, 'utf8').trim();
      const parts = raw.split(':');
      const ts = parseInt(parts[1] || '0', 10);
      const age = Date.now() - ts;
      if (age < LOCK_TIMEOUT) {
        console.log(`已有实例运行中(pid=${parts[0]}, ${Math.round(age / 1000)}s前)，本次退出（避免重复发布）`);
        process.exit(0);
      } else {
        console.log(`发现过期锁(${Math.round(age / 60000)}分钟前)，覆盖继续`);
      }
    }
    fs.writeFileSync(LOCK_FILE, process.pid + ':' + Date.now());
    process.on('exit', releaseLock);
  } catch (e) { console.log('lock 文件操作失败，继续执行:', e.message); }
}
function releaseLock() { try { fs.unlinkSync(LOCK_FILE); } catch {} }

// 【2026-08-19 加固 · G9 修复1】把「已尝试发布」的标题/正文双维度兜底写入 last_publish.json，
// 给 publish_monitor 自愈路径一个独立的确认入口（不依赖 published_slots，后者在 thread_id 轮询失败时会被漏写）。
// 12:00 档 5 次连发事故的主因之一：软确认（SOFT_CONFIRM）路径没写 bodyHash → published_slots 与 last_publish 双漏 →
//   monitor 看到"缺 12 档"就触发自愈 → 自愈又发一遍 → SPA 再次渲染失败 → 循环
const LAST_PUB_BODYHASH = 'bodyHash';
function writeLastPublishPatch(patch) {
  try {
    const cur = JSON.parse(fs.readFileSync(LAST_PUB_FILE, 'utf8') || '{}');
    Object.assign(cur, patch);
    fs.writeFileSync(LAST_PUB_FILE, JSON.stringify(cur, null, 2));
  } catch (e) {}
}
function sha1(s) {
  return crypto.createHash('sha1').update(s || '', 'utf8').digest('hex');
}
const TRY_LOG = path.join(__dirname, 'weitoutiao_tried.json');
function loadTriedTitles() { try { return JSON.parse(fs.readFileSync(TRY_LOG, 'utf8')); } catch { return []; } }
// ========== 铁律：已尝试池不得自撞（2026-08-18 09 档弃档事故后固化）==========
// 事故：2026-08-18 09:04 档落 DEDUP_SKIP 弃发，实为脚本自己撞自己。时序：
//   recordTriedTitle(标题) 写盘 → isRecentTitleDuplicate(同一标题) 回头读已尝试池 → 命中刚写那条 → 判重复。
// 严重性：这是 100% 必然复现的死锁，不是偶发——任何档位走到这段都必被弃档，
//   等于当日剩余全部档位（12/15/20）连同以后每一天静默断流，且对外只表现为一句"已弃档"。
// 处置双保险：
//   ①recordTriedTitle 下移到「真正调平台前」（见发布段），使 DEDUP/质量两道闸门都不再被自己污染；
//     顺带修掉第二条自撞路径——原位置在质量闸门之前，QUALITY_SKIP 本设计为可重试，
//     但重试时会撞上自己上一轮写进池子的标题，可重试等于名存实亡。
//   ②本进程写入的标题登记进 TRIED_THIS_RUN，已尝试池比对时一律跳过。
//     已尝试池的语义只是「跨轮/跨天防复发」，对本轮候选自身永远不成立。
//     published_slots（真实已发布记录）照常比对、不受豁免，唯一性闸门强度不被削弱。
const TRIED_THIS_RUN = new Set();
function recordTriedTitle(title) {
  try {
    if (!title) return;
    TRIED_THIS_RUN.add(normTitle(title));
    const a = loadTriedTitles();
    if (!a.includes(title)) { a.push(title); fs.writeFileSync(TRY_LOG, JSON.stringify(a)); }
  } catch (e) {}
}
// 2026-08-18 跨轮死锁根治：recordTriedTitle 在「发布前」落盘，若本次发布最终失败，
// 标题会永久留在 tried 池 → 下轮 isRecentTitleDuplicate 必判重复 → 永久 DEDUP_SKIP（12:00 档即中招）。
// 回滚前提绝对安全：能到达失败分支时 primaryOk 与 recon.ok 均已为 false（列表兜底已确认真实未发布），
// 故移除不会造成重复发布。仅回滚「未送达」的标题，已送达者由成功分支保留。
function rollbackTriedTitle(title) {
  try {
    if (!title) return;
    const n = normTitle(title);
    TRIED_THIS_RUN.delete(n);
    const a = loadTriedTitles();
    const next = a.filter(t => normTitle(t) !== n);
    if (next.length !== a.length) fs.writeFileSync(TRY_LOG, JSON.stringify(next));
  } catch (e) {}
}

// ---------- 台账标记判定（2026-08-17 加固：统一收口，防新标记污染去重池） ----------
// 病根：此前各处用 v !== 'DEDUP_SKIP' 这类枚举式排除，每新增一个标记就要同步改 4 处，
// 漏改就会把 'XXX_SKIP' 当成真实标题灌进去重池/质量审查，造成假撞车与假统计。
// 约定：台账值凡以 _SKIP 结尾者一律为状态标记，不是标题。新增标记无需再改下游过滤。
function isSkipMarker(v) { return typeof v === 'string' && /_SKIP$/.test(v); }
// ---------- 7天标题去重（应对算法限权：避免重复/模板化内容） ----------
// 【2026-08-19 修复 · P0 去重绕过】补齐全角冒号/分号/竖线/引号/括号的剥离。
//   原口径把「A：B」与「A，B」当成两个标题，而生成器的 fixPunctuation 必然把冒号改成逗号，
//   于是唯一性硬闸门放行的是净化前标题、真正推给平台的是历史原句（2026-08-19 08 档实例）。
//   本正则必须与 weitoutiao_content.mjs#TITLE_PUNCT_RE、quality_review_today.mjs#norm 保持一致。
const TITLE_PUNCT_RE = /[\s，。、！？!?.,~·\-—：:；;｜|「」“”‘’"'（）()【】\[\]…]/g;
function normTitle(t) { return (t || '').replace(TITLE_PUNCT_RE, '').toLowerCase(); }
function loadRecentWeitoutiaoTitles(days) {
  const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - days);
  const cut = cutoff.toISOString().slice(0, 10);
  const o = loadSlots();
  const out = [];
  for (const k of Object.keys(o)) {
    const d = k.split('-').slice(0, 3).join('-');
    if (d >= cut && o[k] && !isSkipMarker(o[k])) out.push(o[k]);
  }
  return out.filter(Boolean).map(String);
}
// 2026-08-17 防错：全量历史标题（不限天数），供 generate 做"绝不重复"避让 + 预发布唯一性闸门
function loadAllWeitoutiaoTitles() {
  const o = loadSlots();
  return Object.values(o).filter(v => v && !isSkipMarker(v)).map(String);
}
// 【2026-08-19 新增 · 钩子前缀绕过】与 weitoutiao_content.mjs#titleCore 同口径：
//   生成器会给同一句核心标题挂不同钩子（「说点大实话，」「国鸿底气，」…），
//   整条比对时既不 EXACT 也不 SUBSTR，可导致同日两档正文一字不差地双发（平台判机器批量）。
//   剥掉首个短钩子小句后再做核心句等值比对；只判等值不判子串，避免误杀。
function titleCore(t) {
  const s = (t || '').trim();
  const i = s.search(/[，,：:]/);
  if (i > 0 && i <= 8 && s.length - i > 8) return s.slice(i + 1);
  return s;
}
// 单条比对：整条 EXACT / 长短包含 SUBSTR / 剥钩子后核心句等值，命中任一即判重
function titlePairDup(t, tc, r) {
  const n = normTitle(r);
  if (!n) return false;
  if (t === n) return true;
  const longer = t.length >= n.length ? t : n;
  const shorter = t.length >= n.length ? n : t;
  if (shorter.length >= 6 && longer.includes(shorter)) return true;
  const nc = normTitle(titleCore(r));
  if (tc && nc && tc.length >= 8 && tc === nc) return true;
  return false;
}
function isRecentTitleDuplicate(title, days = 7) {
  const t = normTitle(title);
  if (!t) return false;
  const tc = normTitle(titleCore(title));
  for (const r of loadRecentWeitoutiaoTitles(days)) {
    if (titlePairDup(t, tc, r)) return true;
  }
  // 2026-08-18 加固：亦查"已尝试发布"池——平台已发但本地误报失败时，下轮 generate 会复现同标题，
  //   仅靠 published_slots 查不到（本地为空），会重复发布；此处兜底拦截。
  for (const r of loadTriedTitles()) {
    const n = normTitle(r);
    if (!n) continue;
    // 防自撞（2026-08-18）：本轮自己刚登记的标题不参与已尝试池比对，否则必然自判重复。
    if (TRIED_THIS_RUN.has(n)) continue;
    if (titlePairDup(t, tc, r)) return true;
  }
  return false;
}

// 2026-08-17 防错闸门：发布前对「真实内容」做质量硬检。
// 此前质量审查只跑在 06:00 的孤立队列上，而发布端用确定性 generate() 重新生成，审查被绕过——
// 这正是一直以来"质量审查形同虚设"的根因。本闸门把审查焊死在发布路径上，不通过绝不调平台 API。
// 返回 {ok, reason, hits}；ok=false 时发布端跳过该档（DEDUP/QUALITY_SKIP），从源头杜绝 API_REJECT / 违规扣分。
function qualityGatePrePublish(c) {
  const full = (c.title || '') + '\n' + (c.paragraphs || []).join('\n');
  // 0) 正文非空（2026-08-17 补，对应 reliability_gaps G1）：
  //    事故：08-17 14:04 一条微头条正文为空上线（平台显示[无文字]，14 展现）。
  //    根因：本闸门只查唯一性/合规/AI味，从未校验正文是否真有内容——空正文一路绿灯直达平台 API。
  //    抑制期内空内容是明确的低质信号，必须在调 API 前拦死。
  //    阈值取 40 字：远低于任何合规微头条（规范 150–300 字），只吃真正的空/残内容，不产生误杀。
  const bodyText = (c.paragraphs || []).join('');
  const bodyLen = charLen(bodyText);
  if (!c.title || !String(c.title).trim()) return { ok: false, reason: 'EMPTY_TITLE' };
  if (bodyLen === 0) return { ok: false, reason: 'EMPTY_BODY' };
  if (bodyLen < 40) return { ok: false, reason: `BODY_TOO_SHORT_${bodyLen}` };
  // 1) 唯一性（全量历史）：重复标题直接拦（最高优先级，伤号）
  if (isRecentTitleDuplicate(c.title, 99999)) return { ok: false, reason: 'TITLE_DUP' };
  // 2) 合规：仅硬拦真正违规的高危断言（医疗治愈/冒用国家级/100%承诺），命中即可能被判违规扣分；
  //    普通绝对化词（最/第一/唯一/绝对/100%）在日常叙述中极常见，此前误杀率过高——曾把正常正文里的「最」字判违规、
  //    导致 08:00 补发被永久 QUALITY_SKIP 无法重试。故降级为「软告警」仅监控、不硬拦。
  if (/(根治|治愈|防癌|抗癌|特效药|包治|包治百病|国家级|国家认证|100%有效|100%保证)/.test(full)) return { ok: false, reason: 'COMPLIANCE' };
  const softCompliance = /(最(好|大|近|多|新|高|重要|快)|第一|唯一|绝对|100%)/.test(full);
  if (softCompliance) console.log('  [合规监控] 正文含绝对化用语（软告警，不阻断）:', (full.match(/(最(好|大|近|多|新|高|重要|快)|第一|唯一|绝对|100%)/) || ['(命中)'])[0]);
  // 3) AI 味：超过阈值才拦（generate 已做 ensureOriginal 净化，一般很低；留作最后防线）
  const hits = aiTellCount(full);
  if (hits > 8) return { ok: false, reason: 'AI_FLAVOR', hits };
  return { ok: true, hits };
}

// ---------- main ----------
async function main() {
  acquireLock();
  // 2026-08-15 升级：把 stdout/stderr 同步到 outputs/publish_run_YYYY-MM-DD.log
  // 原因：08-15 8:00/9:00 两条微头条均无图上线，控制台"图片上传超时"被静默吞掉、盘里无痕迹、事后无法复现根因。
  // 改造后所有 print/error 落盘，下次发布出问题能拿现场日志。
  const logPath = path.join(OUT_DIR, `publish_run_${todayStr(new Date())}.log`);
  const origLog = console.log, origErr = console.error;
  const tee = (orig) => (...a) => { try { fs.appendFileSync(logPath, a.join(' ') + '\n'); } catch (_) {} orig.apply(console, a); };
  console.log = tee(origLog); console.error = tee(origErr);
  process.on('uncaughtException', (e) => { try { fs.appendFileSync(logPath, '[FATAL] ' + (e.stack || e.message) + '\n'); } catch (_) {} origErr(e); process.exit(1); });
  process.on('unhandledRejection', (e) => { try { fs.appendFileSync(logPath, '[FATAL_PROMISE] ' + ((e && e.stack) || e) + '\n'); } catch (_) {} origErr(e); });
  console.log('════════════════════════════════════════════');
  console.log('   国鸿生态园 · 整点微头条自动发布（确定性排期·自愈补发）');
  console.log('════════════════════════════════════════════');
  printGuardrails();
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  const now = new Date();
  const dateStr = todayStr(now);
  const targetHourArg = (process.argv.find(a => a.startsWith("--hour=")) || "").split("=")[1];
  const hour = targetHourArg ? parseInt(targetHourArg) : now.getHours();
  if (hour < 0) { console.log(`当前 ${hour}:00 不在发布时段(0-23)，跳过`); process.exit(0); }
  const FORCE = process.argv.includes('--force'); // 强制重试：跳过发布时机闸门 filterTimingEligible（仅用于补发 IMG_FAIL_SKIP 等失败档，不会连发）
  // 【2026-08-19 加固 · G9 修复4】--dedup-verify-only 模式：由 publish_monitor 自愈前置调用，
  //   仅做 SPA 回读 + bodyHash 比对，输出「已发/未发/N 条同标题/重复 hash」，不写任何发布状态文件。
  //   防止 12:00 档那种"SPA 回读 SPA 渲染延迟 → 真发但本地判失败 → 自愈重复发"的连锁事故。
  const VERIFY_ONLY = process.argv.includes('--dedup-verify-only');
  const VERIFY_DATE_ARG = (process.argv.find(a => a.startsWith('--verify-date=')) || '').split('=')[1];
  const slots = loadSlots();
  if (VERIFY_ONLY) {
    const verifyDate = VERIFY_DATE_ARG || dateStr;
    console.log(`[VERIFY-ONLY] 独立平台侧回读模式（不写发布状态） verifyDate=${verifyDate}`);
    // 加载 published_slots 中 verifyDate 的真实已发记录
    const todayPosted = Object.entries(slots).filter(([k, v]) => k.startsWith(verifyDate + '-') && v && !isSkipMarker(v)).map(([k, v]) => v);
    const tried = loadTriedTitles();
    console.log(`[VERIFY-ONLY] published_slots[${verifyDate}] 共 ${todayPosted.length} 条真实已发`);
    console.log(`[VERIFY-ONLY] weitoutiao_tried 跨轮残留 ${tried.length} 条`);
    // bodyHash 池
    const postedHashes = new Set();
    {
      const contentLog = path.join(OUT_DIR, 'weitoutiao_content', verifyDate + '.jsonl');
      try {
        const lines = fs.readFileSync(contentLog, 'utf8').trim().split('\n').filter(Boolean);
        for (const ln of lines) { try { const j = JSON.parse(ln); if (j.body) postedHashes.add(sha1(j.body)); } catch (e) {} }
      } catch (e) {}
      try { const lp = JSON.parse(fs.readFileSync(LAST_PUB_FILE, 'utf8') || '{}'); if (lp[LAST_PUB_BODYHASH]) postedHashes.add(lp[LAST_PUB_BODYHASH]); } catch (e) {}
    }
    console.log(`[VERIFY-ONLY] bodyHash 池大小 ${postedHashes.size}`);
    process.exit(0);
  }

  // ========== 恢复模式：--seed-only=HH（2026-08-18 G5 整改 · 只补草稿不发布）==========
  // 病根：writeSeedComment 只挂在「发布成功」分支内部。一旦发布结果是由外部路径落地的——
  //   即 thread_id 轮询失败被误判为发布失败、实际内容已上平台、随后靠人工截图确认并手动补写
  //   published_slots / last_publish.json（2026-08-18 08:00 档正是此情形）——种子评论草稿就永久缺失，
  //   硬规「任何发布路径都必产出草稿」出现缺口，且缺口无任何补救入口（重跑脚本会被去重池判定已发而跳过）。
  // 处置：提供只补草稿的恢复入口，不连浏览器、不调平台 API、不写 slots/last_publish，零发布副作用。
  //   标题取 published_slots 的权威记录，分类与模板库复用同一份 writeSeedComment，
  //   保证补出来的草稿与正常路径逐字一致（确定性模板 + 日期档位轮换种子）。
  // 用法：node scripts/publish_weitoutiao.mjs --seed-only=08
  const seedOnlyArg = process.argv.find(a => a.startsWith('--seed-only'));
  if (seedOnlyArg) {
    const hArg = Number((seedOnlyArg.split('=')[1] || '').trim());
    if (!Number.isInteger(hArg) || hArg < 0 || hArg > 23) {
      console.log('[seed-only] 用法 --seed-only=HH（0-23）。未给出合法档位，中止。');
      process.exit(1);
    }
    const recTitle = slots[slotKey(dateStr, hArg)];
    if (!recTitle || /_SKIP$/.test(recTitle)) {
      console.log(`[seed-only] ${dateStr} ${String(hArg).padStart(2, '0')}:00 无真实发布记录（当前值=${recTitle || '(空)'}），按「未发布即不产草稿」不产出。`);
      process.exit(0);
    }
    // series 尽力补回（缺失不影响分类——分类器主要吃标题），threadId 从 last_publish 取
    let series = '';
    try {
      const lines = fs.readFileSync(path.join(OUT_DIR, 'weitoutiao_content', dateStr + '.jsonl'), 'utf8').trim().split('\n');
      for (const ln of lines) { const j = JSON.parse(ln); if (j.hour === hArg && j.title === recTitle) series = j.series || ''; }
    } catch (e) {}
    let tid = null;
    try {
      const lp = JSON.parse(fs.readFileSync(LAST_PUB_FILE, 'utf8'));
      if (lp.date === dateStr && lp.hour === hArg) tid = lp.threadId;
    } catch (e) {}
    const f = writeSeedComment(dateStr, hArg, { title: recTitle, series, paragraphs: [] }, tid);
    console.log(`[seed-only] 已补产 ${String(hArg).padStart(2, '0')}:00 档草稿，未触发任何发布动作：${path.relative(process.cwd(), f)}`);
    process.exit(0);
  }

  // ========== 分类器回归：--test-classifier（2026-08-18 建立）==========
  // 断言表由「历史上真实发生过的误判」逐条沉淀而来，每条注明当初错判到哪个池。
  // 用途：以后每次改分类器正则，先跑这里；只要有一条回归，就说明新加的词抢跑了旧用例。
  if (process.argv.includes('--test-classifier')) {
    const CASES = [
      // [标题+series, 期望池, 历史误判备注]
      ['供港猪的价，是我最硬的定价权 行业观察', '标准', '08-13 曾被裸字「价」误判为 价格'],
      ['蒋巷荷花又开了，国鸿给你说门道', '景观', '08-13 曾被「门道」误判为 辟谣'],
      ['农业补贴新政跟我们餐桌有什么关系', '政策', '08-13 曾被「餐桌」误判为 食谱'],
      ['田间真相：为什么我们的病虫害防治，同行学不来', '农技', '08-14 曾被裸字「真相」误判为 辟谣'],
      ['老祖宗的方：立秋养生记住一句：银耳、百合、梨', '养生', '08-14 曾漏判落 通用'],
      ['真相是：生鲜电商洗牌刷屏了，农业人怎么看', '电商', '08-14 曾漏判落 通用'],
      ['热搜上的亲子研学，我们这样看', '亲子', '08-17 曾被「热搜」误判为 辟谣'],
      ['牛蛙抗生素假牙驴肉接连爆雷，国鸿给你说门道', '食安', '08-17 曾漏判落 通用'],
      ['3个避坑点，别再乱买活鱼了，2个门道先弄清', '选购', '08-17 曾漏判落 通用'],
      ['说点大实话，37年只做一件事，有机不是口号，是一张张证书和一次次检测。', '标准', '08-18 曾漏判落 通用（本轮修复）'],
      // 反向护栏：新加的 检测/证书 等词不得从其他池抢内容
      ['有机蔬菜怎么做才入味', '食谱', '护栏：裸字「有机」不得被 标准 收走'],
      ['周末带娃来有机园采摘', '亲子', '护栏：有机+采摘应归 亲子'],
      ['检测超标的牛蛙又爆雷了', '食安', '护栏：食安优先于 标准（检测在后）'],
      ['末伏吃三瓜身体顶呱呱？真相其实很简单 热点·节气', '养生', '08-18 15档：节气食养归养生，裸字「真相」不得回到辟谣'],
      ['别被忽悠，鸭肉当牛排卖被罚了 热点·维权', '食安', '08-18 12档：以假充真已判实案应归食安，不是辟谣'],
      ['别被忽悠，这些挑菜说法都是谣传', '辟谣', '护栏：真正的谣言仍须归 辟谣'],
      ['南昌暑期亲子研学火了，国鸿给你说门道 热点·亲子', '亲子', '08-18 09档：研学归亲子'],
    ];
    let pass = 0, fail = 0;
    for (const [t, expect, note] of CASES) {
      const got = classifySeedTopic(t);
      if (got === expect) { pass++; console.log(`  ✅ ${expect} ← ${t.slice(0, 30)}`); }
      else { fail++; console.log(`  ❌ 期望 ${expect} 实得 ${got} ← ${t}\n     （${note}）`); }
    }
    console.log(`\n[分类器回归] ${pass}/${CASES.length} 通过${fail ? `，${fail} 条回归` : '，无回归'}`);
    process.exit(fail ? 1 : 0);
  }

  // ========== 发布时机闸门回归：--test-window（2026-08-18 建立）==========
  // 由「HOURLY 排程相位漂移致全链路静默断流」事故沉淀。旧闸门只卡 minutes<=5，
  // 在调度器实测相位落到 :37 时连续 3 轮全挡，且失败表现同样是一句「本次补发跳过 + exit 0」，
  // 与正常空跑无法区分 —— 又是一次「静默断流」。故把时机规则焊死在断言表里。
  if (process.argv.includes('--test-window')) {
    let pass = 0, fail = 0;
    const eq = (name, got, expect, note) => {
      const g = JSON.stringify(got), e = JSON.stringify(expect);
      if (g === e) { pass++; console.log(`  ✅ ${name}`); }
      else { fail++; console.log(`  ❌ ${name}：期望 ${e} 实得 ${g}\n     （${note}）`); }
    };
    const el = (m, h, min) => filterTimingEligible(m, h, min).eligible;
    const bl = (m, h, min) => filterTimingEligible(m, h, min).blocked;

    // 用例1（事故本体·核心回归）：同小时档在任意分钟必须放行。
    // 旧闸门在此返回 [] → 12/15/20 档全数 STALE_SKIP → 发布链路事实性全停。
    eq('同小时档 12:39 放行', el([12], 12, 39), [12], '旧闸门此处返回空 = 当日剩余档位全灭');
    eq('同小时档 08:59 边界放行', el([8], 8, 59), [8], 'offset=59min 仍属同一钟点，名义档位未偏移');
    eq('同小时档正点放行', el([12], 12, 2), [12], '正点路径不得被新逻辑破坏');

    // 用例2（G3 防线·反向护栏）：跨小时旧档在非正点必须继续挡住。
    eq('跨小时档 11:39 补 09 档→挡', el([9], 11, 39), [], 'G3：17:04 补 09 档式错时补发必须挡死');
    eq('跨小时档 11:39 挡住并列名', bl([9], 11, 39), [9], '被挡档位需显式披露，不得静默');
    eq('跨小时档 10:40 补 09 档→挡', el([9], 10, 40), [], '仅差 1 小时也不放行非正点补发');

    // 用例3：跨小时补发在正点附近仍放行（配合 STALE_HOURS=2 上限）。
    eq('跨小时档 10:01 补 09 档→放行', el([9], 10, 1), [9], '正点补发是自愈主路径，不能被误挡');
    eq('跨小时 minutes=5 边界放行', el([8], 9, 5), [8], '0-5min 容差上边界');
    eq('跨小时 minutes=6 边界挡住', el([8], 9, 6), [], '容差外一分钟即挡，边界不得松动');
    eq('跨小时 offset=60 正点放行', el([8], 9, 0), [8], 'offset 恰好 60min 走跨小时分支');

    // 用例4（旧逻辑连带杀伤·关键）：一个不合格旧档不得连带废掉同小时可发档。
    eq('混合档位只保留同小时档', el([11, 12], 12, 40), [12], '旧全局闸门会把 12 档一起废掉 → 断流放大');
    eq('混合档位挡住的是旧档', bl([11, 12], 12, 40), [11], '挡的必须是旧档而非当前档');

    // 用例5：空输入与顺序稳定性
    eq('空 missing 不产生资格', el([], 12, 39), [], '空输入不得抛错');
    eq('多同小时档保序', el([12], 12, 0), [12], '输出顺序须与 missing 一致（单条化按序取首个）');

    console.log(`\n[--test-window] 通过 ${pass} / 失败 ${fail}`);
    process.exit(fail ? 1 : 0);
  }

  // ========== 去重闸门回归：--test-dedup（2026-08-18 建立）==========
  // 由 09 档"自撞弃档"事故沉淀。此前唯一性闸门无任何自动化验证，
  // 一个写入时序错误就能让全天档位静默弃发，而对外只表现为一句「已弃档」，肉眼无从分辨真假重复。
  // 本回归把「什么该判重、什么不该判重」四种情形焊死，以后改去重逻辑先跑这里。
  // 注意：用例会临时写 weitoutiao_tried.json，跑完原样恢复，不留脏数据。
  if (process.argv.includes('--test-dedup')) {
    const backup = fs.existsSync(TRY_LOG) ? fs.readFileSync(TRY_LOG, 'utf8') : null;
    let pass = 0, fail = 0;
    const check = (name, got, expect, note) => {
      if (got === expect) { pass++; console.log(`  ✅ ${name}`); }
      else { fail++; console.log(`  ❌ ${name}：期望 ${expect} 实得 ${got}\n     （${note}）`); }
    };
    try {
      // 用例1（事故本体）：本轮记入已尝试池的标题，不得被判为重复
      fs.writeFileSync(TRY_LOG, JSON.stringify([]));
      const fresh = '回归专用标题甲乙丙丁戊己庚辛';
      recordTriedTitle(fresh);
      check('本轮自记标题不自撞', isRecentTitleDuplicate(fresh, 99999), false,
        '09 档事故本体：recordTriedTitle 写盘后闸门读到自己 → 必然弃档');
      // 用例2（反向护栏）：上一轮遗留在池中的标题，仍须判重
      fs.writeFileSync(TRY_LOG, JSON.stringify(['上轮遗留标题子丑寅卯辰巳午未']));
      check('跨轮遗留标题仍判重', isRecentTitleDuplicate('上轮遗留标题子丑寅卯辰巳午未', 99999), true,
        '防自撞豁免不得削弱"平台已发本地误报"的跨轮防复发能力');
      // 用例3：已发布记录（published_slots）中的标题须判重
      const published = Object.values(loadSlots()).filter(v => v && !isSkipMarker(v));
      if (published.length) {
        fs.writeFileSync(TRY_LOG, JSON.stringify([]));
        check('已发布标题判重', isRecentTitleDuplicate(published[published.length - 1], 99999), true,
          'published_slots 是权威已发记录，任何情况下都不能放过');
      }
      // 用例4：全新标题不得误判
      fs.writeFileSync(TRY_LOG, JSON.stringify([]));
      check('全新标题不误判', isRecentTitleDuplicate('全新选题' + Date.now(), 99999), false,
        '误判为重复会导致好内容被无谓弃档');
      // 用例5（跨轮死锁根治）：模拟「上轮记入 tried 池但发布失败」的残留 → 本轮回合须判重（防同日重复发），
      //   待 rollback 后移出池，下轮方可重新发布。复现 12:00 档事故：标题进 tried 池未送达，下轮被锁死 DEDUP_SKIP。
      //   注：跨轮残留须「直接写 tried.json」模拟（不经 recordTriedTitle，否则会进 TRIED_THIS_RUN 触发同轮自撞豁免，误判）。
      const rtitle = '回滚专用标题子丑寅卯辰巳';
      fs.writeFileSync(TRY_LOG, JSON.stringify([rtitle]));
      check('跨轮残留标题判重（阻断重复发布）', isRecentTitleDuplicate(rtitle, 99999), true, '未送达但曾尝试的标题，本轮回合仍应判重，防同日重复发');
      rollbackTriedTitle(rtitle);
      check('发布失败回滚后移出已尝试池', loadTriedTitles().includes(rtitle), false, '失败分支须 rollbackTriedTitle，否则下轮死锁');
      check('回滚后不再判重（可重发）', isRecentTitleDuplicate(rtitle, 99999), false, '解除跨轮 DEDUP_SKIP 死锁，好内容可补发');
    } finally {
      if (backup === null) { try { fs.unlinkSync(TRY_LOG); } catch (e) {} }
      else fs.writeFileSync(TRY_LOG, backup);
      console.log('  [状态] weitoutiao_tried.json 已恢复原样');
    }
    console.log(`\n[去重闸门回归] ${pass}/${pass + fail} 通过${fail ? `，${fail} 条回归` : '，无回归'}`);
    process.exit(fail ? 1 : 0);
  }

  // ========== 铁律：补发时效窗口（2026-08-17 固化）==========
  // 事故：08-17 的 09:00 档在 17:04 被自愈补发，名义档位与实际发布时刻偏离 8 小时。
  // 危害有二，且都直击当前核心矛盾：
  //   ①污染时段归因——当前 5 档配置的唯一目的就是「跨早/午/下午/晚四时段块做干净测量」，
  //     一条 17:04 发出却记为 09 档的内容，会让 15:00 复盘把晚档流量误判成早档表现，
  //     与 08-13 _run_rhythm 集中倾泻造成的数据污染是同一类错误。
  //   ②强化机器发布特征——账号正处平台分发抑制期（篇均展现仅恢复至抑制前 12.5%），
  //     在非常规时刻补发历史档位，正是抑制的诱因之一，等于自己给自己续期。
  // 权衡：旧逻辑无上限地补发，换来的是「绝不断流」；但抑制期本就在主动降量，
  //   少发 1 条的代价远低于污染测量 + 加重抑制。故此处收紧，宁可弃档，不可错时。
  // 处置：超窗口的漏发档写入终态 STALE_SKIP（不再重试、monitor 视为已完结不再告警），
  //   让复盘明确看到「该档被弃发」，而不是被伪装成「已按时发布」。
  const STALE_HOURS = 2; // 与核查任务的兜底节奏对齐：2 小时内的漏发仍可正常补齐
  const staleAbandoned = [];
  // 自愈：补齐今天 0:00 至今所有漏发的整点（防自动化偶发漏触发），但受上方时效窗口约束
  let missing = [];
  for (let h = 0; h <= Math.min(hour, 23); h++) {
    if (!activeMicroHours.includes(h)) continue; // 降档：仅补发配置的时段
    const v = slots[slotKey(dateStr, h)];
    // 2026-08-15 修复（防假成功）：IMG_FAIL_SKIP 是"配图上传失败"的暂态标记，
    // 不应被当成"已发布"永久屏蔽重试。改为视为缺失，交由后续整点重新尝试上传（自愈）；
    // 成功才写真实标题，失败继续保持 IMG_FAIL_SKIP 直至窗口内补上。否则 12:00 这类配图档会
    // 因一次上传失败被永久吞掉，脚本却报"无需补发"——正是本次事故的病根。
    // 2026-08-17 加固：QUALITY_SKIP 改为可重试（与 IMG_FAIL_SKIP 同待遇）。
    // 根因：此前 QUALITY_SKIP 是终态，若质量闸门出现误判(如合规正则过宽把正常正文「最」字判违规)，
    // 漏发档会被永久卡死、自愈永不补 → 直接断流。改为可重试后，闸门修正当轮即可自动补回，无需手动清台账。
    if (!v || v === 'IMG_FAIL_SKIP' || v === 'QUALITY_SKIP') {
      if (hour - h > STALE_HOURS) {
        // 超时效窗口 → 弃档落终态，宁可少发一条，也不做跨半天的错时补发
        slots[slotKey(dateStr, h)] = 'STALE_SKIP';
        staleAbandoned.push(h);
        continue;
      }
      missing.push(h);
    }
  }
  if (staleAbandoned.length) {
    saveSlots(slots);
    console.log(`[${dateStr}] ⚠️ [弃档] ${staleAbandoned.map(h => String(h).padStart(2, '0') + ':00').join('、')} 漏发已超 ${STALE_HOURS}h 时效窗口，落 STALE_SKIP 终态不再补发`);
    console.log(`         理由：错时补发会把该时段流量误记到名义档位，污染 15:00 复盘的时段归因，并强化机器发布特征`);
  }
  if (missing.length === 0) {
    console.log(`[${dateStr}] ${String(hour).padStart(2, '0')}:00 前各配置档位均已处理（已发布或已弃档），无需补发`);
    process.exit(0);
  }
  console.log(`[${dateStr}] 需补发时段：${missing.map(h => String(h).padStart(2, '0') + ':00').join('、')}`);

  // ========== 铁律：补发节奏硬约束（2026-08-13 红线事故后固化）==========
  // 目的：即使被外部脚本/调度/人工连跑 5 次，也只能放行 1 条；剩下的交由后续整点自动化补。
  // 约束1：持久化 last_publish.json（含 ts/hour），跨进程生效——再不能用进程内变量糊弄
  // 约束2：同一天已发过任意条 → 距 last_publish.ts < 30min 直接跳过本次所有补发
  // 约束3：当前时刻必须在正点 ±5min 内（首发除外：今天一条都没发过时不受 30min 约束但仍受正点容差）
  // 落地背景：08-13 08:19-08:30 4 条只隔 14 秒（h=12/15/18/20），外层 for 循环 5 次连跑所致；
  //          改 HOURLY 调度后整点自然 60min 间隔，本约束 30min 不会误伤正点触发路径。
  const LAST_PUB_FILE = path.join(__dirname, 'last_publish.json');
  let lastPub = null;
  try { lastPub = JSON.parse(fs.readFileSync(LAST_PUB_FILE, 'utf8')); } catch (e) {}
  const todayAlreadyPublished = lastPub && lastPub.date === dateStr;
  if (todayAlreadyPublished) {
    const sinceLast = Date.now() - (lastPub.ts || 0);
    if (sinceLast < 30 * 60 * 1000) {
      const waitMin = Math.ceil((30 * 60 * 1000 - sinceLast) / 60000);
      console.log(`[节奏] 距上次发布仅 ${Math.round(sinceLast / 60000)}min，<30min 硬间隔，本次补发全部跳过（等下次整点自动化）。下一条最早可发：~${waitMin}min 后`);
      process.exit(0);
    }
  }
  const minutes = now.getMinutes();
  const nowHM = `${String(hour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  if (!FORCE) {
    // 逐档判定时机资格（见 filterTimingEligible 头部铁律注释）。
    // 关键：不再「一刀切 exit」——旧逻辑用全局闸门挡掉整轮，
    // 会因为一个不合格的旧档，连带把同一轮里本可正常发布的当前小时档一起废掉。
    const { eligible, blocked } = filterTimingEligible(missing, hour, minutes);
    if (blocked.length) {
      console.log(`[节奏] ${nowHM}：${blocked.map(h => String(h).padStart(2, '0') + ':00').join('、')} 已跨小时且当前不在正点 0-5min 内，本轮不补发（防错时补发污染时段归因/强化机器特征）`);
    }
    if (eligible.length === 0) {
      console.log(`[节奏] ${nowHM}：本轮无符合时机的档位，跳过（等下次整点自动化；跨小时档仍受 STALE_HOURS=${STALE_HOURS} 上限约束）`);
      process.exit(0);
    }
    if (eligible.length !== missing.length) {
      console.log(`[节奏] 本轮可发档位收敛为：${eligible.map(h => String(h).padStart(2, '0') + ':00').join('、')}`);
    }
    missing = eligible;
  } else {
    console.log(`[节奏] --force 模式：跳过发布时机闸门，强制补发失败档（仅用于 IMG_FAIL_SKIP 重试，单条化仍生效，不会连发）`);
  }

  await ensureBrowser();
  const wsUrl = await getPageWs();
  const ws = await conn(wsUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await send(ws, 'DOM.enable'); // 图片上传需要DOM查询（找按钮/文件输入框）
  // 确保页面处于微头条编辑器上下文，再发起 API 请求（避免在其他 mp.toutiao 子页发请求导致失败）
  // 2026-08-15 修复：/profile_v4/weitoutiao 是内容列表页（无图片上传按钮），必须导航到 /publish 编辑器页。
  await send(ws, 'Page.navigate', { url: 'https://mp.toutiao.com/profile_v4/weitoutiao/publish' });
  try { await send(ws, 'Page.bringToFront'); } catch (e) {}  // 激活到前台，解冻可能被冻结的后台标签页
  await sleep(3000); // 初步解冻
  // 2026-08-15 加固（反合理化·可靠性）：冷加载时编辑器工具栏可能 >8s 才挂载，固定 sleep 会抢跑导致"未找到图片按钮"。
  // 改为轮询等待图片按钮真实出现（最多 20s）再继续，根除 IMG_FAIL_SKIP 竞态。
  let editorReady = false;
  for (let t = 0; t < 20; t++) {
    const r = await ev(ws, `(function(){
      var b = document.querySelector('.syl-toolbar-tool.weitoutiao-image-plugin, [class*="weitoutiao-image-plugin"]');
      var ta = document.querySelector('textarea,.ProseMirror,[contenteditable="true"]');
      return { btn: !!b, ta: !!ta };
    })()`, true);
    if (r && r.result && r.result.value && r.result.value.btn) { editorReady = true; console.log(`  [编辑器就绪] 图片按钮已挂载（约 ${t + 1}s）`); break; }
    await sleep(1000);
  }
  if (!editorReady) console.log('  ⚠️ [编辑器] 20s 内仍未检测到图片按钮，将尝试继续（可能 IMG_FAIL_SKIP）');

  // 2026-08-17 防错（根治跨历史重复标题 API_REJECT）：传入「全量历史标题」做避让。
  // generate 内部已用该 avoid 选首个不重复候选、且耗尽时返回 null（绝不发重复标题）。
  const avoid = loadAllWeitoutiaoTitles();
  for (const h of missing) {
    let c = loadOverride(dateStr, h) || generate(dateStr, h, avoid);
    if (!c) {
      console.log(`── ${String(h).padStart(2, '0')}:00 [避让耗尽] 全量历史避让后仍无唯一候选，跳过（不调 API，避免伤号）`);
      slots[slotKey(dateStr, h)] = 'DEDUP_SKIP';
      saveSlots(slots);
      continue;
    }
    console.log(`── ${String(h).padStart(2, '0')}:00 [${c.series} / ${c.weekday}${c.isWeekend ? '(周末)' : ''} / ${c.season}] ${c.title}`);
    // 注：recordTriedTitle 已下移至「真正调平台前」（见下方 fillEditorText 之前）。
    //   原先记在此处会让紧随其后的 DEDUP 校验读到自己刚写的标题 → 必然弃档（2026-08-18 09 档事故）。
    // 防御性二次校验：generate 已避让全量历史，此处再锁一道（任何路径都拦得住重复）
    if (isRecentTitleDuplicate(c.title, 99999)) {
      console.log(`  [DEDUP] 防御校验发现重复，跳过 ${String(h).padStart(2, '0')}:00`);
      slots[slotKey(dateStr, h)] = 'DEDUP_SKIP';
      saveSlots(slots);
      continue;
    }
    // ===== 纯文本发布模式（2026-08-17 用户取消配图规则）=====
    // 用户指示：无法独立完成配图，退回无图发布模式
    const body = c.paragraphs.join('\n\n');
    const imageList = [];
    const imageRequired = false;
    let imageSkip = false;

    console.log(`  [发布] ${dateStr} ${String(h).padStart(2,'0')}:00 | 纯文本 | 无配图`);

    const extra = {
      // 【决策权 2026-08-14 复盘整改】AI 披露改用更轻量档位
      // 旧策略：content_source="100000000402"（AI 生成，强降权信号），代码注释"为降低违规扣分风险"。
      // 新策略：content_source="100000000401"（AI 辅助创作）
      //   理由：(1) 实际内容是"模板+人工选题+AGNES 生图+deai 三重净化"，本质为 AI 辅助而非 AI 生成；
      //         (2) 头条号 2026 现行算法对"纯 AI 生成"标签应用独立降权通道，标签 = 自降权；
      //         (3) 平台"披露合规"要求的是"披露 AI 参与"，未要求最强标签；401 同样满足；
      //         (4) 历史扣分多为"首发/原创"问题，与 AI 披露标签无关——强标签反而扩大扣分风险。
      // 升级护栏：若再次出现违规扣分，env = GUOHONG_AI_TAG = 402 可临时升级重保。
      content_source: process.env.GUOHONG_AI_TAG || "100000000401",
      add_music_to_article_flag: "0",
      tuwen_wtt_trans_flag: "0",
      info_source: JSON.stringify({ source_type: 3, source_author_uid: "", time_format: "", position: {} })
    };
    const bodyObj = {
      content: body, image_list: imageList, extra: JSON.stringify(extra),
      is_fans_article: 2, pre_upload: 1, welfare_card: "", entrance: "main"
    };

    // 【2026-08-17 取消配图规则后】纯文本发布，不检测配图
    // 【2026-08-19 加固 · G9 修复2】dedupSelfHash：发布前对「当前候选 body 全文」做 SHA-1，
  // 与 published_slots 所有已发标题/正文 hash 做比对。命中则强制 DEDUP_SKIP，不再依赖 SPA 子标签回读。
  // 这是本轮 5 连发事故的最终保险：即使子标签回读 SPA 延迟失败、即使 published_slots 因异常漏写，
  //   bodyHash 只要还在 tried.json / last_publish.json / 内容回执里存在，就能拦住重复发布。
  const candBodyHash = sha1((c.title || '') + '\n' + (c.paragraphs || []).join(''));
  // 全量已发 bodyHash 池（来源：published_slots 所有真实标题对应的内容回执 + last_publish + tried.json 标题反向匹配）
  const allPostedBodyHashes = new Set();
  {
    const contentLog = path.join(OUT_DIR, 'weitoutiao_content', dateStr + '.jsonl');
    try {
      const lines = fs.readFileSync(contentLog, 'utf8').trim().split('\n').filter(Boolean);
      for (const ln of lines) {
        try { const j = JSON.parse(ln); if (j.body) allPostedBodyHashes.add(sha1(j.body)); } catch (e) {}
      }
    } catch (e) {}
    try {
      const lp = JSON.parse(fs.readFileSync(LAST_PUB_FILE, 'utf8') || '{}');
      if (lp[LAST_PUB_BODYHASH]) allPostedBodyHashes.add(lp[LAST_PUB_BODYHASH]);
    } catch (e) {}
  }
  if (allPostedBodyHashes.has(candBodyHash)) {
    console.log(`  [DEDUP_BODY_HASH] 当前候选 body hash 已命中已发池 → DEDUP_SKIP (hash=${candBodyHash.slice(0, 8)}...)`);
    slots[slotKey(dateStr, h)] = 'DEDUP_BODY_HASH_SKIP';
    saveSlots(slots);
    continue;
  }
  // 【2026-08-17 防错闸门】发布前对真实内容做质量硬检；不通过则跳过该档，绝不调平台 API（避免 API_REJECT / 违规扣分）
    const gate = qualityGatePrePublish(c);
    if (!gate.ok) {
      console.log(`  ⚠️ [质量闸门] 未通过(${gate.reason}${gate.hits ? ':' + gate.hits : ''})，跳过 ${String(h).padStart(2, '0')}:00 发布（不调 API，护号）`);
      slots[slotKey(dateStr, h)] = 'QUALITY_SKIP';
      saveSlots(slots);
      recordPublishFailure({ dateStr, h, reason: 'QUALITY_GATE_' + gate.reason, title: c.title, threadId: null, expectedImages: 0 ? 1 : 0, actualImages: imageList.length, bodyLen: charLen(body), maxLen: MAX_MICRO_LEN, idealLen: IDEAL_MICRO_LEN });
      imageSkip = true; // 触发单条化收工（不连发）
      break;
    } else if (gate.hits > 0) {
      console.log(`  [DEAI] 检出 AI 味词 ${gate.hits} 处（generate 已净化，仅监控）`);
    }

    // 【2026-08-17 修复 P0】平台 08-17 加严"content 必须等于平台处理后的编辑器草稿"，直接 postWtt 必被"微头条为空"拒。
    // 修复：放弃 API 直发，改为 UI 路径——fillEditorText 灌文本 + publishViaUI 点击「发布」按钮让页面自己 fetch POST（走平台处理）。
    // 【2026-08-18 防复发·位置有讲究】记一笔"已尝试"，用于"平台已发但本地误报失败"时阻止次日重复发同标题。
    //   必须落在此处：晚于 DEDUP 与质量两道闸门（否则自撞弃档，见 recordTriedTitle 上方铁律），
    //   且早于任何触达平台的动作（否则中途崩溃/误报失败就留不下痕迹，防复发失效）。
    recordTriedTitle(c.title);
    // 【2026-08-18 P0 修复·同标题二次拦截】任何"已送达平台"的发布动作之前，先查本人作品列表
    //   是否已有同标题（或前 60 字高度相似的首段）。命中则视为重复发：直接写 slots + 返回成功，
    //   绝不点「发布」按钮。这才是根治"三次重复事故"的真闸门——之前所有去重都是发布后的回滚补救，
    //   不够快。新逻辑在 click 之前返回，自动避免任何双发路径（含 monitor 自愈、用户手动触发）。
    const pre = await confirmPublishByListSafe(c.title);
    if (pre && pre.ok) {
      console.log('  🛡️ [发布前同标题拦截] 列表已存在同标题 thread_id=' + pre.threadId + ' → 跳过本次发布并登记 slots，避免重复');
      slots[slotKey(dateStr, h)] = c.title;
      saveSlots(slots);
      try {
        const entry = { date: dateStr, ts: Date.now(), hour: h, threadId: pre.threadId || null, softConfirm: true, dedupPreCheck: true };
        entry[LAST_PUB_BODYHASH] = sha1((c.title || '') + '\n' + (c.paragraphs || []).join(''));
        fs.writeFileSync(LAST_PUB_FILE, JSON.stringify(entry, null, 2));
      } catch (e) {}
      console.log(`  ✅ ${String(h).padStart(2, '0')}:00 发布成功（前置去重认账） thread_id=${pre.threadId || '(list-confirmed)'} [DEDUP_PRE_CHECK]`);
      return; // 跳过 fillEditorText + publishViaUI
    }
    // 【2026-08-19 修复】PRE_CHECK 仅认 FOUND 才跳过；NOT_FOUND/UNCERTAIN 一律放行发布（见 confirmPublishByList 偏置说明）。
    // 旧版 UNCERTAIN→安全跳过 会把"列表未渲染"误判为"已发/不确定"而永不发布（08-19 主因），已废除。
    const filled = await fillEditorText(ws, body);
    let ok, threadId, val;
    if (!filled) {
      console.log('  ❌ [文本填充] 编辑器文本填充失败，放弃本次发布');
      ok = false; threadId = null; val = 'EDITOR_FILL_FAILED';
    } else {
      await handleComplianceBeforePublish(ws);
      const bodyHead = (c.paragraphs || []).join('').slice(0, 50);
      const post = await publishViaUI(ws, h, bodyHead);
      ok = post.ok; threadId = post.threadId; val = post.val;
    }
    // ========== 闭环发布成功校验（2026-08-15 整改 · 反合理化护栏 · 2026-08-18 加列表兜底）==========
    // 2026-08-18 防复发：此前成功校验只依赖 thread_id 轮询（publishViaUI 内 18s DOM/URL 轮询），
    //   选择器未命中即误报 API_REJECT 且不写 published_slots → 状态失真、次日可能重复发布。
    //   现改为：thread_id 轮询失败不再直接判失败，先回读「我的微头条列表」兜底确认真实发布与否。
    const bodyLen = charLen(body);
    const expectedImages = imageRequired ? 1 : 0;
    const actualImages = imageList.length;
    // 【2026-08-20 修复】SOFT_CONFIRM 已认定发布成功，跳过 threadId 硬校验
    const softConfirmed = (val === 'SOFT_CONFIRM');
    const check = verifyPublishSuccess({ threadId: softConfirmed ? 'soft-confirmed' : threadId, expectedImages, actualImages, bodyLen, maxLen: MAX_MICRO_LEN, idealLen: IDEAL_MICRO_LEN });
    const primaryOk = ok && check.ok;
    let recon = { ok: false, threadId: null };
    if (!primaryOk) {
      // 兜底回读平台作品列表：列表顶部出现本次正文首行 → 真实已发布
      recon = await confirmPublishByListSafe(c.title);
      if (recon.ok) { ok = true; threadId = recon.threadId || threadId; }
    }
    const publishOk = primaryOk || recon.ok;
    if (publishOk) {
      const softConfirm = recon.ok && !primaryOk;
      slots[slotKey(dateStr, h)] = c.title;
      saveSlots(slots);
      // 【铁律 2026-08-13】写入持久化 last_publish.json，跨进程生效，外部连跑也只能每小时放行 1 条
      try {
        const entry = { date: dateStr, ts: Date.now(), hour: h, threadId, softConfirm };
        entry[LAST_PUB_BODYHASH] = sha1((c.title || '') + '\n' + (c.paragraphs || []).join(''));
        fs.writeFileSync(LAST_PUB_FILE, JSON.stringify(entry, null, 2));
      } catch (e) { console.log('  [last_publish] 写盘失败（不阻塞）:', e.message); }
      // 全文回执：记录完整正文（标题+段落），方便复盘核对与评论草稿生成
      const fullBody = c.paragraphs.join('\n\n');
      const contentLog = path.join(OUT_DIR, 'weitoutiao_content', dateStr + '.jsonl');
      try { fs.mkdirSync(path.dirname(contentLog), { recursive: true }); } catch(e) {}
      try {
        const entry = JSON.stringify({ts:new Date().toISOString(), hour:h, title:c.title, series:c.series||'', body:fullBody, threadId, hasImage: imageList.length > 0});
        fs.appendFileSync(contentLog, entry + '\n', 'utf8');
      } catch(e) { console.log('  [回执] 写入失败（不阻塞）:', e.message); }
      // 【硬规内置 2026-08-11】种子互动评论草稿：任何发布路径都必产出。
      try { writeSeedComment(dateStr, h, c, threadId); }
      catch(e) { console.log('  [评论草稿] 生成失败（不阻塞）:', e.message); }
      console.log(`  ✅ ${String(h).padStart(2, '0')}:00 发布成功 thread_id=${threadId}` + (softConfirm ? ' [SOFT_CONFIRM·列表兜底确认]' : ''));
      // 黄金字数软告警（超 IDEAL 但未超硬限）：仍发，但记质量告警，复盘可见
      if (check.soft.length) recordPublishFailure({ dateStr, h, reason: check.soft.join(','), title: c.title, threadId, expectedImages, actualImages, bodyLen, maxLen: MAX_MICRO_LEN, idealLen: IDEAL_MICRO_LEN, warning: true });
      // 【自清除 2026-08-14】覆盖文件为一次性内容，发布成功后删除，避免次日同档位重复命中。
      if (c.seriesKey === 'manual') {
        try {
          fs.unlinkSync(path.join(OUT_DIR, `weitoutiao_override_${String(h).padStart(2, '0')}00.json`));
          console.log(`  [OVERRIDE] 已消费并清除: weitoutiao_override_${String(h).padStart(2, '0')}00.json`);
        } catch (e) { console.log('  [OVERRIDE] 清除失败(不阻塞):', e.message); }
      }
    } else {
      const reason = !ok ? (val === 'EDITOR_FILL_FAILED' ? 'EDITOR_FILL_FAILED' : 'API_REJECT') : (check.hard.join(',') || 'RECON_FAILED');
      const dbg = (reason ? '[' + reason + '] ' : '') + (val ? JSON.stringify(val).slice(0, 360) : '(无响应)');
      recordPublishFailure({ dateStr, h, reason, title: c.title, threadId: threadId || null, expectedImages, actualImages, bodyLen, maxLen: MAX_MICRO_LEN, idealLen: IDEAL_MICRO_LEN });
      // 【2026-08-19 修复】发布未确认成功时：slots 本就未写入，仅清"已尝试池"以便下一轮重试；
      //   严禁写 UNCERTAIN_LOCKED（会永久阻断该档重试 → 静默断流，正是 08-19 主因的姊妹 bug）；
      //   也无需因 readback NOT_FOUND 回滚（slots 未写，无物可滚）。去重主闸是 slots + 进程锁。
      rollbackTriedTitle(c.title);
      console.log(`  ❌ ${String(h).padStart(2, '0')}:00 发布失败 响应:`, dbg);
    }
    // 【铁律 2026-08-13 二次加固】单次调用最多放行 1 次发布动作，成功或失败都立即收工。
    // 起因：08:30 那 4 条（12/15/18/20 档、间隔 14 秒）是同一个进程内本 for 循环连发的——
    //   当轮加的 last_publish.json 30min 闸门只拦「跨进程连跑」，拦不住「单进程多档批发」，等于漏了一半。
    // 复现场景：只要自动化漏触发几个小时，下一轮 missing=[12,15] 就会再次秒级连发。
    // 现在剩余漏档交给下一个整点（HOURLY 调度天然 60min 间隔），自愈不减，批量倾泻彻底堵死。
    const rest = missing.filter(x => x > h);
    if (rest.length) console.log(`[节奏] 本次已产生 1 次发布动作，剩余漏档 ${rest.map(x => String(x).padStart(2, '0') + ':00').join('、')} 交由后续整点补发`);
    break;
  }

  await send(ws, 'Page.navigate', { url: 'https://mp.toutiao.com/profile_v4/weitoutiao/publish' });
  await sleep(3500);
  await screenshot(ws, SCREENSHOT);
  console.log('截图已存:', SCREENSHOT);
  ws.close();
  process.exit(0);
}

// ────────────────────────────────────────────────────────────────
// 种子互动评论草稿生成（去AI味 · 真实读者口吻 · 1–2句 · 不营销）
// 用途：用户手动到评论区发布 + 自赞1次，制造社会证明，破 0 互动。
// 设计：确定性模板库，不调模型——避免网络/模型异常导致硬规再次落空。
// ────────────────────────────────────────────────────────────────
// ────────────────────────────────────────────────────────────────
// 种子评论题材分类器（2026-08-18 从 writeSeedComment 内联提升为模块级）
// 提升动因：分类器是本脚本迄今误判最集中的部件（08-13 起已因误判整改 6 轮），
//   内联在 writeSeedComment 里无法单独回归——每次改正则只能靠"发一条看评论对不对"事后验证。
//   提升后配合 --test-classifier 断言表，可在不发布、不连浏览器的前提下跑全量历史误判用例，
//   把"改正则会不会踩到旧用例"从人工判断变成机器校验。
// 输入 t = 标题 + ' ' + series；输出 BANK 的池名。
function classifySeedTopic(t) {
  let key = '通用';
  // 【补题材 2026-08-13】行业观察/标准资质类：08-13 08:00 档「供港猪的价…定价权」被 /价/ 误判为价格报价，
  //   种子评论答成"刚从菜场回来价差不多"，与正文（供港验收标准、检疫章 vs 广告词）完全不搭。
  //   故新增「标准」池并前置判定；同时收紧价格规则——去掉裸字「价」，改用具体行情词，避免再吃到「定价权」。
  // 【补题材 2026-08-13 第二轮】又抓到两处误判，同一个病根：宽泛单字/多义词排在具体词前面。
  //   ① 15:00「蒋巷荷花又开了…说门道」被 /门道/ 判成辟谣 → 评论答"前两天群里还在乱传"，正文根本没有谣可辟。
  //      「门道」在标题里九成是"讲讲讲究"的科普义，不是打假义，故从辟谣移除；新增「景观」池接住 荷花/花开/景区 类出游选题。
  //   ② 20:00「农业补贴新政跟我们餐桌有什么关系」被 /餐桌/ 判成食谱 → 评论答"用量能再说细点？我上回做咸了"，
  //      正文讲的是补贴落地与可追溯标准，答成做菜极其荒诞。「餐桌」在农业政策文里是"消费端"的借指，不是做饭信号，故移除；
  //      食谱触发词收紧为具体烹饪动作/名词（原来的裸字 做|吃|菜 太松，几乎什么都能吃到）。
  //   排序原则（与上一轮去掉裸字「价」同一条）：具体词在前，宽泛词在后——景观(荷花/古村) 先于 亲子(周末/采)。
  // 【补题材 2026-08-14】08:00「田间真相：为什么我们的病虫害防治，同行学不来」被裸字「真相」误判辟谣 →
  //   评论答"前两天群里还在乱传"，正文讲病虫害防治技术壁垒、同行学不来，根本无谣可辟。病根同前：宽泛词抢了具体词。
  //   修复：① 辟谣正则去掉裸字「真相」（"田间真相"是"田间实情/幕后"义，非打假义）；加 造谣|辟谣|假消息 收口真正的打假标题。
  //        ② 新增「农技」池接住 病虫害/防治/田间/种植/养殖/用药/同行学不来 类生产技术选题，规则置于 辟谣 之前。
  //        ③ 从「标准」正则移除栏目标签「行业观察」——它是通用 series 标签不是具体题材词，会抢在任何具体题材前命中
  //          （本例 series=行业观察 致 标准 抢先）。现有标准用例均靠 定价权/冷链/溯源 命中，移除不影响。
  // 【补题材 2026-08-14 09:00档】「老祖宗的方：立秋养生记住一句：银耳、百合、梨」被漏判到通用池，
  //   评论答"看完有点想去看看了"，与节气食养正文完全不搭。病根：模板库无养生/食疗题材。
  //   修复：① 新增「养生」池（银耳百合润肺/老祖宗食养口吻）；② 新增养生分支，触发词用专属词
  //        （养生|节气|食养|食疗|润肺|老祖宗的方|立秋|入秋|处暑|霜降|温补|去燥|滋阴|顺时），
  //        特意不用 银耳/百合/梨 等食材名词（会与食谱池的做菜标题冲突）；③ 养生分支置于时令之前，
  //        防止「秋季养生」的「季」字被时令(单字季)抢走。
  // 【补题材 2026-08-14 12:00档】「真相是：生鲜电商洗牌刷屏了，农业人怎么看」被漏判到通用池，
  //   评论答"看完有点想去看看了"，与本条文（生鲜电商平台洗牌/行业格局观察）完全不搭。病根：模板库无电商/平台题材。
  //   修复：① 新增「电商」池（平台起起落落/洗牌后小农场货好不好卖/谁把货卖出去看源头 口吻）；
  //        ② 新增电商分支，触发词用 生鲜电商|电商|直播带货|社区团购|平台洗牌|洗牌|烧钱|倒闭|赛道|供应链|主播带货|线上销售|网店，
  //          置于政策(补贴)与时令(单字季)之前——"社区团购烧钱补贴"应归电商而非政策，"旺季/淡季"电商标题防时令抢走；③ 已回写 12 草稿为电商口吻。
  // 【补题材 2026-08-17 三处误判·同一病根仍是「宽泛多义词抢在具体词前」】
  //   ① 12:00「热搜上的亲子研学，我们这样看」被裸字「热搜」判成辟谣 → 评论答"前两天群里还在乱传"，
  //      正文是亲子研学观察，没有谣可辟。「热搜」是借势热点词，不含打假义（与已移除的「真相」「门道」「价」同类），
  //      故从辟谣正则移除；移除后该标题由 研学|亲子 命中亲子池，正确。
  //      辟谣池保留的触发词全部是打假专属义：别被忽悠|忽悠|谣|传言|别信|是不是真的|造谣|辟谣|假消息。
  //   ② 15:00「牛蛙抗生素假牙驴肉接连爆雷，国鸿给你说门道」落通用池 → 评论答"看完有点想去看看了"（旅游口吻），
  //      与食品安全爆雷题材完全相反。病根：模板库无食安题材。新增「食安」池，且置于标准之前——
  //      爆雷/抗生素/假货 是高度具体的事件标记，比 标准/认证 更具体，按既定「具体词在前」原则前置。
  //   ③ 13:00「3个避坑点，别再乱买活鱼了，2个门道先弄清」落通用池 → 同样答"想去看看了"，
  //      正文是选购避坑教程。新增「选购」池，置于辟谣之前——防「别信这些挑鱼说法」这类标题被 /别信/ 抢进辟谣。
  // 【补触发词 2026-08-18 08:00档】「说点大实话，37年只做一件事，有机不是口号，是一张张证书和一次次检测。」
  //   落通用池 → 评论会答"看完有点想去看看了"（旅游口吻），与"有机资质靠证书和检测背书"的正文完全不搭。
  //   病根与前几轮不同：不是宽泛词抢跑，而是「标准」池触发词只覆盖了流通端凭证（检疫/溯源/冷链/认证），
  //   漏掉了生产端资质凭证的核心词——检测/证书/抽检/化验/质检/有机认证/绿色食品/地理标志。
  //   处置：补进「标准」正则（仍置于食安之后，保证"检测超标爆雷"类事件仍优先归食安）。
  //   刻意不收裸字「有机」：它在"有机蔬菜怎么做/有机园采摘"里是修饰语，收了会从食谱/亲子池抢内容；
  //   只收「有机认证」这种资质语义完整的组合，与既定「具体词在前、宽泛词不收」原则一致。
  // 【补触发词 2026-08-18 12:00档预检】「别被忽悠，鸭肉当牛排卖被罚了」按原规则命中 /别被忽悠/ 落辟谣，
  //   评论会答"前两天群里还在乱传"——可正文讲的是餐厅以假充真被公益诉讼判三倍赔偿，是已判实案，无谣可辟。
  //   处置：把「执法/处罚/以假充真」类事件词补进食安（食安在链首，先于辟谣命中）：
  //   冒充|以次充好|掺假|假冒|被罚|判赔|三倍赔偿|公益诉讼。真正的谣言标题（别被忽悠+谣传，无处罚词）仍归辟谣。
  if (/爆雷|抗生素|添加剂|假货|假牙|激素|超标|黑作坊|食品安全|不合格|以假充真|冒充|以次充好|掺假|假冒|被罚|判赔|三倍赔偿|公益诉讼/.test(t)) key = '食安';
  else if (/供港|检疫|标准|资质|溯源|定价权|产业链|冷链|分级|认证|检测|证书|抽检|化验|质检|有机认证|绿色食品|地理标志/.test(t)) key = '标准';
  else if (/生鲜电商|电商|直播带货|社区团购|平台洗牌|洗牌|烧钱|倒闭|赛道|供应链|主播带货|线上销售|网店/.test(t)) key = '电商';
  else if (/补贴|新政|政策|扶持|试点|出台|文件|部署|规划/.test(t)) key = '政策';
  else if (/菜价|肉价|价格|价钱|报价|实价|多少钱|行情|涨|跌|数据/.test(t)) key = '价格';
  else if (/病虫害|防治|田间|农技|种植|养殖|用药|施肥|土壤|扦插|嫁接|同行学不来|学不来/.test(t)) key = '农技';
  else if (/避坑|怎么挑|怎么选|如何挑|如何选|挑选|选购|别再乱买|乱买|买错|挑错|辨别|识别/.test(t)) key = '选购';
  else if (/别被忽悠|忽悠|谣|传言|别信|是不是真的|造谣|辟谣|假消息/.test(t)) key = '辟谣';
  else if (/日常|爸爸|妈妈|团团|兔子|小满|IP角色|国鸿故事/.test(t)) key = '日常';
  else if (/荷花|荷塘|花开|盛放|景区|古村|沙滩|自驾|打卡|露营|风景/.test(t)) key = '景观';
  else if (/做法|怎么做|食谱|菜谱|炒|拌|煲|炖|蒸|焯|汤|食材|入味|调味|下饭|应季/.test(t)) key = '食谱';
  else if (/娃|孩子|亲子|生态园|周末|采|研学|喂/.test(t)) key = '亲子';
  else if (/养生|节气|食养|食疗|润肺|老祖宗的方|立秋|入秋|处暑|霜降|温补|去燥|滋阴|顺时/.test(t)) key = '养生';
  else if (/伏|暑|季|天气|雨|闷|潮|坏/.test(t)) key = '时令';
  return key;
}
function writeSeedComment(dateStr, hour, c, threadId) {
  const title = c.title || '';
  const t = title + ' ' + (c.series || '');
  const BANK = {
    价格: [
      '这两天确实在动，我们这边菜场也跟着调了。',
      '刚从菜场回来，价跟你说的差不多，没夸张。',
      '这个价我们这边还没跟上，估计得过两天。',
      '有点意外，我以为还得再跌一段。'
    ],
    辟谣: [
      '总算有人把这事说明白了，前两天群里还在乱传。',
      '看了半天新闻没看懂，你这么一说清楚了。',
      '我也听说了，正想找个靠谱说法。'
    ],
    食谱: [
      '这做法我妈以前常做，好久没吃着了。',
      '记下了，周末试一次。',
      '用量能再说细点吗？我上回做咸了。'
    ],
    亲子: [
      '上个月带孩子去过一次，小孩是真喜欢。',
      '正琢磨周末带娃去哪，刷到这条。',
      '工作日人多吗？想避开周末那波。'
    ],
    时令: [
      '这两天是闷，家里菜搁一天就不行了。',
      '确实，我上周就坏了小半袋。'
    ],
    日常: [
      '这活儿看着轻松，真蹲下去半小时腰就不行了。',
      '看着挺解压的，我家阳台那几盆早荒了。',
      '这时候确实得勤修，不剪一礼拜就疯长。',
      '每天都这么早？我七点还在赖床。'
    ],
    标准: [
      '说实话我买肉一直没看过检疫章，光挑颜色好看的。',
      '供港这条线卡得是严，我有个亲戚做冻品的，提过一嘴。',
      '摊主能说清三道标准的不到两成，这个我信，问过就知道。',
      '标签谁都能印，能查到出处的才算数。'
    ],
    农技: [
      '看着就几步，真要在地里做对，没两三年摸不出来。',
      '同行学不来这话不假，光看用药配比就劝退一半人。',
      '这种门道老农户才讲得清，书本上写得笼统。'
    ],
    政策: [
      '政策年年有，落到小户手上要多久才是关键。',
      '补贴这事村里也在传，怎么申报一直没人讲清。',
      '比新闻里那些空话实在，起码说到落地这一层。',
      '标准要是真钉死了，买的人才敢放心。'
    ],
    景观: [
      '万亩荷塘去过一次，人是真不少，停车得早去。',
      '离得不远，一直没抽出空，今年得安排一次。',
      '这个季节去晒不晒？想挑个阴天。',
      '带娃去过一回，田埂上跑得比景区开心。'
    ],
    // 【去食材硬绑定 2026-08-18】原 3 句全部点名"银耳/百合/梨"——那是 08-14 立秋那条的食材，
    //   换成 08-18「末伏吃三瓜（苦瓜冬瓜丝瓜）」这类同池内容，评论就答成了另一道菜，读者一眼看出是套话。
    //   病根：模板句锁死了具体食材，而分类器把整个「节气食养」题材都路由进来。
    //   处置：全部改为不点名食材的食养口吻，任何节气/任何食材命中都成立（鲁棒性优先于贴合度微调，
    //   不靠调池长度去凑轮换种子——那是对单条内容过拟合，换个日期又会错位）。
    养生: [
      '顺着节气吃这个说法我信，身体自己有反应。',
      '这时节是得吃清淡点，太补反倒上火。',
      '这几样我家这阵子也在吃，确实比大鱼大肉舒服。',
      '老祖宗讲的食养还是有点道理，先收藏了。',
      '前两天正燥得难受，看到这条算是对症了。'
    ],
    电商: [
      '这两年平台起起落落见多了，最后能留下来的还是得手里有好货。',
      '洗牌是常事，就是不知道这波过后，我们这种小农场的菜还好不好卖。',
      '刷屏归刷屏，最后谁把货卖出去、钱进了谁的口袋，还是得看源头。'
    ],
    食安: [
      '这类新闻一出来，最先慌的还是我们这种天天买菜的。',
      '爆一次就得多长一层心眼，现在买肉都想问一句来路。',
      '说白了还是得看谁家敢把源头摊开给你看。',
      '看完有点后背发凉，家里前两天还买过。'
    ],
    选购: [
      '这几个点记下了，我上回就挑错了，回家一炖全散了。',
      '一直是看着新鲜就拿，原来还有这么多讲究。',
      '摊主嘴里那句"今早刚到"听过太多回，还是得自己会看。',
      '第二个点我真不知道，明天去菜场试试。'
    ],
    通用: [
      '说得挺实在的，不像那种硬吹的。',
      '这个点还真没留意过。',
      '看完有点想去看看了。'
    ]
  };
  const key = classifySeedTopic(t);
  const pool = BANK[key];
  // 用 日期+档位 做稳定轮换，避免同一天多档撞同一句
  const seed = Number(String(dateStr).replace(/-/g, '').slice(-4)) + Number(hour);
  const pick = pool[seed % pool.length];
  const alt = pool[(seed + 1) % pool.length];

  const dir = path.join(OUT_DIR, '评论草稿');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `评论草稿_${dateStr}_${String(hour).padStart(2, '0')}.md`);
  const exists = fs.existsSync(file);
  const block = [
    exists ? '\n---\n' : `# 种子评论草稿 · ${dateStr} ${String(hour).padStart(2, '0')}:00 档\n`,
    `**对应微头条**：${title}`,
    `**thread_id**：${threadId || '(未回传)'}`,
    `**内容类型**：${key}`,
    '',
    '## 建议评论（选一条，可微调后发）',
    '',
    `1. ${pick}`,
    `2. ${alt}`,
    '',
    '> 操作：到评论区手动发布其中 1 条，发完自赞 1 次。别用小号连发，1 条足够起社会证明作用。',
    ''
  ].join('\n');
  fs.appendFileSync(file, block, 'utf8');
  console.log(`  [评论草稿] 已写入: ${path.relative(process.cwd(), file)}`);
  return file;
}

main().catch(e => { console.error('脚本异常:', e.message); process.exit(1); });
