/**
 * 编辑页土样卡片「第 4 个相机图标 + 红删除确认」端到端探针（CDP + headless Edge）
 *
 * 前置：vite preview --port 4199 与 Edge --remote-debugging-port=9333 已启动。
 * 覆盖：4 图标顺序/aria-label → 375/390 窄屏量测 → 卡片拍照与查看/二次确认 →
 *       红删除确认（取消/确认、同步删照片勾选/不勾选、删照片失败不阻断）。
 * 截图：qa_harness/_emit/card_photo_probe.png
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = 'http://127.0.0.1:4199/';
const SHOT = path.join(here, 'card_photo_probe.png');
const INPUT_JPG = path.join(here, 'probe_card_photo_input.jpg');
const CDP = 'http://127.0.0.1:9333';

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) {
    pass += 1;
    console.log(`  ok  ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await (await fetch(`${CDP}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('未找到可连接的页面 target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let seq = 0;
const rpc = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    const onMsg = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id !== id) return;
      ws.removeEventListener('message', onMsg);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });

const evaluate = async (expression) => {
  const r = await rpc('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error('页面表达式异常: ' + (r.exceptionDetails.text || JSON.stringify(r.exceptionDetails)));
  }
  return r.result.value;
};

const waitFor = async (expression, timeout = 15000, label = 'condition') => {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await evaluate(expression);
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`等待超时: ${label}`);
};

const clickInDialog = async (title, text) =>
  evaluate(`(() => {
    const d = [...document.querySelectorAll('.MuiDialog-root')].find(
      x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === ${JSON.stringify(title)});
    if (!d) return false;
    const btn = [...d.querySelectorAll('button')].find(b => (b.textContent || '').trim() === ${JSON.stringify(text)});
    if (!btn) return false;
    btn.click(); return true;
  })()`);

const dialogText = (title) =>
  evaluate(`(() => {
    const d = [...document.querySelectorAll('.MuiDialog-root')].find(
      x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === ${JSON.stringify(title)});
    return d ? d.textContent : '';
  })()`);

const idbExpr = `(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('kaitu_photos_v1');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const getAll = (fn) => new Promise((res) => {
    const q = fn(db.transaction('photos').objectStore('photos'));
    q.onsuccess = () => res(q.result); q.onerror = () => res([]);
  });
  const keys = (await getAll(s => s.getAllKeys())).map(String);
  const entries = await getAll(s => s.getAll());
  return { keys, entries: entries.map(e => ({ name: e.name, size: e.blob.size, type: e.blob.type })) };
})()`;

const idbState = () => evaluate(`new Promise(res => { const p = ${idbExpr}; p.then(v => res(v)).catch(() => res({ keys: [], entries: [] })); })`);
const waitPhotos = (n) =>
  waitFor(
    `new Promise(res => { const p = ${idbExpr}; p.then(v => res(v.keys.length === ${n} ? v : false)).catch(() => res(false)); })`,
    15000,
    `photo count = ${n}`,
  );
const waitPhotoKey = (key) =>
  waitFor(
    `new Promise(res => { const p = ${idbExpr}; p.then(v => res(v.keys.includes(${JSON.stringify(key)}) ? v : false)).catch(() => res(false)); })`,
    15000,
    `photo key = ${key}`,
  );

/** 首轮用 deleteDatabase 而不是 open：open 一个不存在的库会建出没有 photos store 的空库，导致后续写入失败 */
const deletePhotoDb = () =>
  evaluate(`new Promise(res => {
    const r = indexedDB.deleteDatabase('kaitu_photos_v1');
    r.onsuccess = r.onerror = r.onblocked = () => res(true);
  })`);

const clearPhotos = () =>
  evaluate(`(async () => {
    const db = await new Promise(res => { const r = indexedDB.open('kaitu_photos_v1'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
    if (!db || !db.objectStoreNames.contains('photos')) return true;
    await new Promise(res => { const t = db.transaction('photos', 'readwrite'); t.objectStore('photos').clear(); t.oncomplete = res; t.onerror = res; });
    return true;
  })()`);

const seedRecord = async (samples) => {
  // 用「新文档注入脚本」在 app 启动前写种子，避免 beforeunload 自动保存把种子覆盖
  const seedSource = `(() => {
    if (location.origin !== 'http://127.0.0.1:4199') return;
    const rec = {
      id: 'card-probe-record', name: '卡片探针孔', mode: 'A',
      engineering: { projectCode: '26T999', holeCode: 'ZK1', holeElevation: '', openDate: '' },
      samples: ${JSON.stringify(samples)}, customTestItems: [], createdAt: Date.now(), updatedAt: Date.now(),
    };
    localStorage.setItem('CapacitorStorage.kaitu_records_v1', JSON.stringify([rec]));
  })()`;
  const injected = await rpc('Page.addScriptToEvaluateOnNewDocument', { source: seedSource });
  await rpc('Page.navigate', { url: APP_URL + '?seed=' + Date.now() });
  await rpc('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier });
  // 导航后处于列表页、无照片组件占用连接，此时删除旧库最可靠
  await deletePhotoDb();
  await waitFor(`!!document.querySelector('.MuiCard-root')`, 15000, 'record card');
  await evaluate(`(() => { document.querySelector('.MuiCard-root').click(); return true; })()`);
  await waitFor(`[...document.querySelectorAll('button')].some(b => (b.textContent||'').includes('添加土样'))`, 10000, 'editor');
};

const sample = (id, soilNumber) => ({
  id, soilNumber, fieldRecord: '', sampleDepth: '', sampleElevation: '', color: '', smell: '',
  soilType: [], inclusions: [], soilState: [], soilStateNote: '', testItems: [], otherTestItems: [],
  disturbance: '原状', siltySand: 'none', il: '', ip: '',
});

const cardButtons = (index) =>
  evaluate(`(() => {
    const card = document.querySelectorAll('.MuiCard-root')[${index}];
    if (!card) return null;
    const row = [...card.querySelectorAll('button')].filter(b => b.getAttribute('aria-label'));
    return row.map(b => {
      const r = b.getBoundingClientRect();
      return { label: b.getAttribute('aria-label'), w: Math.round(r.width), h: Math.round(r.height),
        left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) };
    });
  })()`);

const clickCardButton = (index, label) =>
  evaluate(`(() => {
    const card = document.querySelectorAll('.MuiCard-root')[${index}];
    if (!card) return false;
    const btn = [...card.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)});
    if (!btn) return false;
    btn.click(); return true;
  })()`);

const injectPhoto = async (index = 0) => {
  const doc = await rpc('DOM.getDocument', { depth: -1 });
  const { nodeIds } = await rpc('DOM.querySelectorAll', {
    nodeId: doc.root.nodeId,
    selector: 'input[aria-label="拍摄或选择卡片土样照片"]',
  });
  if (!nodeIds || !nodeIds[index]) throw new Error('卡片文件输入不存在');
  await rpc('DOM.setFileInputFiles', { nodeId: nodeIds[index], files: [INPUT_JPG] });
};

const dialogCheckbox = (title, keyword) =>
  evaluate(`(() => {
    const d = [...document.querySelectorAll('.MuiDialog-root')].find(
      x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === ${JSON.stringify(title)});
    if (!d) return null;
    const label = [...d.querySelectorAll('label')].find(l => (l.textContent || '').includes(${JSON.stringify(keyword)}));
    const box = d.querySelector('input[type=checkbox]');
    return { text: label?.textContent || '', checked: !!box?.checked };
  })()`);

try {
  await rpc('Page.enable');
  await rpc('Runtime.enable');
  await rpc('DOM.enable');
  await rpc('Network.enable');
  await rpc('Network.setBypassServiceWorker', { bypass: true });
  await rpc('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });

  // 写入种子记录（首次导航）+ 清空上一轮照片
  await rpc('Page.navigate', { url: APP_URL });
  await waitFor(`!!document.querySelector('#root')`, 15000, 'app root');
  await deletePhotoDb();
  await seedRecord([
    sample('card-sample-1', 'ZK1-1'),
    sample('card-sample-2', 'ZK1-2'),
    sample('card-sample-3', 'ZK1-3'),
  ]);

  // ---- 1. 4 图标顺序 + 窄屏量测 ----
  const expectedLabels = ['在此前插入土样', '土样照片', '编辑', '删除'];
  const metricsByWidth = {};
  for (const width of [390, 375]) {
    await rpc('Emulation.setDeviceMetricsOverride', {
      width, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await sleep(200);
    const metrics = await evaluate(`(() => {
      const de = document.documentElement;
      return { innerWidth: window.innerWidth, clientWidth: de.clientWidth, scrollWidth: de.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth };
    })()`);
    const buttons = await cardButtons(0);
    const labels = buttons?.map((b) => b.label) ?? [];
    check(`${width}px 图标顺序与 aria-label`, JSON.stringify(labels) === JSON.stringify(expectedLabels), labels.join(' → '));
    check(`${width}px 4 个触摸目标 ≥ 40px`, !!buttons && buttons.every((b) => b.w >= 40 && b.h >= 40),
      buttons?.map((b) => `${b.label}:${b.w}×${b.h}`).join(' '));
    check(`${width}px 按钮右缘不越界`, !!buttons && buttons.every((b) => b.right <= metrics.innerWidth + 0.5),
      buttons?.map((b) => `${b.label}:${b.right}`).join(' '));
    check(`${width}px 无横向溢出`, metrics.scrollWidth <= metrics.innerWidth + 0.5 && metrics.bodyScrollWidth <= metrics.innerWidth + 0.5,
      JSON.stringify(metrics));
    metricsByWidth[width] = { ...metrics, buttons };
  }

  // 造一张可注入的测试照片
  const dataUrl = await evaluate(`(() => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1200;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2f6d62'; ctx.fillRect(0, 0, 2400, 1200);
    ctx.fillStyle = '#e2c48a'; ctx.fillRect(200, 200, 2000, 800);
    ctx.fillStyle = '#173f38'; ctx.font = 'bold 180px sans-serif';
    ctx.fillText('CARD PHOTO', 520, 660);
    return c.toDataURL('image/jpeg', 0.95);
  })()`);
  writeFileSync(INPUT_JPG, Buffer.from(dataUrl.split(',')[1], 'base64'));

  // ---- 2. 卡片相机：无照片直接拍照 ----
  await clickCardButton(0, '土样照片');
  await waitFor(`!!document.querySelector('input[aria-label="拍摄或选择卡片土样照片"]')`, 5000, 'card file input');
  await injectPhoto(0);
  // 给 createImageBitmap 压缩 + IDB 写事务留稳定窗口，避免轮询读与写事务竞争造成抖动
  await sleep(700);
  const shot1 = await waitPhotos(1);
  check('卡片拍照写入 IndexedDB', shot1.keys[0] === 'card-sample-1' && shot1.entries[0].type === 'image/jpeg', JSON.stringify(shot1));
  check('卡片拍照文件名=工程号_土号.jpg', shot1.entries[0].name === '26T999_ZK1-1.jpg', shot1.entries[0].name);

  // ---- 3. 有照片点开大图 + 删除/重拍二次确认 ----
  await clickCardButton(0, '土样照片');
  const viewer = await waitFor(`(() => {
    const d = [...document.querySelectorAll('.MuiDialog-root')].find(
      x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === '土样照片');
    if (!d) return false;
    const content = d.querySelector('[class*=MuiDialogContent-root]')?.textContent || '';
    return { hasImg: !!d.querySelector('img'), caption: content.includes('26T999_ZK1-1.jpg'),
      del: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === '删除照片'),
      retake: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === '重新拍照') };
  })()`, 10000, 'card photo viewer');
  check('卡片有照片时打开大图查看框', viewer.hasImg && viewer.caption && viewer.del && viewer.retake, JSON.stringify(viewer));
  await clickInDialog('土样照片', '重新拍照');
  check('重新拍照有二次确认', (await dialogText('重新拍照')).includes('重新拍照会覆盖当前留档照片'));
  await clickInDialog('重新拍照', '取消');
  await clickInDialog('土样照片', '删除照片');
  check('删除照片有二次确认', (await dialogText('删除照片')).includes('确定删除这张留档照片吗'));
  await clickInDialog('删除照片', '取消');
  check('取消删照片后照片仍在', (await idbState()).keys.length === 1);
  await clickInDialog('土样照片', '关闭');

  const shot = await rpc('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
  check('截图已保存', true, path.basename(SHOT));

  // ---- 4. 红删除确认：取消不删，确认才删 ----
  const countCards = () => evaluate(`document.querySelectorAll('.MuiCard-root').length`);
  await clickCardButton(1, '删除');
  const deleteDialog = await waitFor(`[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('确定删除土样 ZK1-2 吗？此操作不可撤销。'))`,
    8000, 'sample delete confirm');
  check('红删除先弹确认框而非直接删除', deleteDialog && (await countCards()) === 3);
  await clickInDialog('删除土样', '取消');
  await sleep(250);
  check('取消后土样仍在', (await countCards()) === 3 && await evaluate(`document.body.textContent.includes('ZK1-2')`));

  await clickCardButton(1, '删除');
  await waitFor(`[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('确定删除土样 ZK1-2'))`, 8000, 'sample delete confirm 2');
  await clickInDialog('删除土样', '删除');
  await waitFor(`document.querySelectorAll('.MuiCard-root').length === 2`, 8000, 'sample removed');
  check('确认后土样消失', true, `剩余 ${await countCards()} 条`);

  // ---- 5. 有照片时取消勾选 → 删土样但保留照片 ----
  await clickCardButton(0, '删除');
  await waitFor(`[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('同步删除该土样的'))`, 8000, 'photo checkbox');
  const checkbox = await dialogCheckbox('删除土样', '同步删除该土样的');
  check('有照片时显示默认勾选的同步删照片项', !!checkbox && checkbox.checked && checkbox.text.includes('1 张'), JSON.stringify(checkbox));
  await evaluate(`(() => { const d = [...document.querySelectorAll('.MuiDialog-root')].find(x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent||'').trim() === '删除土样'); d.querySelector('input[type=checkbox]').click(); return true; })()`);
  await clickInDialog('删除土样', '删除');
  await waitFor(`document.querySelectorAll('.MuiCard-root').length === 1`, 8000, 'sample removed (keep photo)');
  check('不勾选同步删 → 照片保留', (await idbState()).keys.length === 1, JSON.stringify(await idbState()));
  // 上一轮留下的是孤儿照片（土样已删但照片保留），清掉后再验证「同步删」路径
  await clearPhotos();

  // ---- 6. 有照片时默认勾选 → 同步清空照片 ----
  await clickCardButton(0, '土样照片');
  await waitFor(`!!document.querySelector('input[aria-label="拍摄或选择卡片土样照片"]')`, 5000, 'card file input 2');
  await injectPhoto(0);
  await waitPhotoKey('card-sample-3');
  await clickCardButton(0, '删除');
  await waitFor(`[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('同步删除该土样的'))`, 8000, 'photo checkbox 2');
  await clickInDialog('删除土样', '删除');
  await waitFor(`document.querySelectorAll('.MuiCard-root').length === 0`, 8000, 'last sample removed');
  await waitFor(`new Promise(res => { const p = ${idbExpr}; p.then(v => res(v.keys.length === 0)).catch(() => res(false)); })`, 8000, 'photo cleared');
  check('勾选同步删 → IndexedDB 清空', true);

  // ---- 7. 删照片失败不阻断土样删除 ----
  await clearPhotos();
  await seedRecord([sample('card-sample-4', 'ZK1-4')]);
  await clickCardButton(0, '土样照片');
  await waitFor(`!!document.querySelector('input[aria-label="拍摄或选择卡片土样照片"]')`, 5000, 'card file input 3');
  await injectPhoto(0);
  await waitPhotoKey('card-sample-4');
  await evaluate(`(() => {
    window.__origIdbDelete = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function () { throw new Error('模拟照片删除失败'); };
    return true;
  })()`);
  await clickCardButton(0, '删除');
  await waitFor(`[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('同步删除该土样的'))`, 8000, 'photo checkbox 3');
  await clickInDialog('删除土样', '删除');
  await waitFor(`document.querySelectorAll('.MuiCard-root').length === 0`, 8000, 'sample removed despite photo failure');
  const failedState = await idbState();
  const warnText = await evaluate(`document.body.textContent.includes('土样已删除，但照片清理失败')`);
  check('删照片失败不阻断土样删除且给 warning', failedState.keys.length === 1 && warnText,
    `keys=${JSON.stringify(failedState.keys)} warning=${warnText}`);
  await evaluate(`(() => { if (window.__origIdbDelete) IDBObjectStore.prototype.delete = window.__origIdbDelete; return true; })()`);

  // 清理探针数据
  await clearPhotos();
  await evaluate(`(() => { localStorage.removeItem('CapacitorStorage.kaitu_records_v1'); return true; })()`);
  console.log(`\n端到端探针：${pass} 通过 / ${fail} 失败`);
  console.log('窄屏量测原始值：' + JSON.stringify(metricsByWidth));
} catch (e) {
  fail += 1;
  console.error('探针异常：', e);
} finally {
  ws.close();
}

process.exit(fail === 0 ? 0 : 1);
