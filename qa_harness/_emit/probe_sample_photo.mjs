/**
 * 土样照片留档端到端探针（CDP + headless Edge）
 *
 * 前置：vite preview --port 4199 与 Edge --remote-debugging-port=9333 已启动。
 * 验证：相机按钮/触摸目标/窄屏溢出 → 文件注入 → IndexedDB 记录与文件名 →
 *       查看大图 → 重新拍照二次确认 → 删除照片二次确认 → 删除单孔时同步删照片勾选。
 * 截图：qa_harness/_emit/sample_photo_probe.png
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = 'http://127.0.0.1:4199/';
const SHOT = path.join(here, 'sample_photo_probe.png');
const INPUT_JPG = path.join(here, 'probe_photo_input.jpg');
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

const clickButton = async (text) =>
  evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === ${JSON.stringify(text)});
    if (!btn) return false;
    btn.click(); return true;
  })()`);

/** 按 DialogTitle 精确定位按钮，避免「删除照片」按钮文字同时出现在查看框里造成误点 */
const clickInDialog = async (title, text) =>
  evaluate(`(() => {
    const d = [...document.querySelectorAll('.MuiDialog-root')].find(
      x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === ${JSON.stringify(title)});
    if (!d) return false;
    const btn = [...d.querySelectorAll('button')].find(b => (b.textContent || '').trim() === ${JSON.stringify(text)});
    if (!btn) return false;
    btn.click(); return true;
  })()`);

const idbProbe = `(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('kaitu_photos_v1');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const entries = await new Promise((res) => {
    const q = db.transaction('photos').objectStore('photos').getAll();
    q.onsuccess = () => res(q.result.map(e => ({ name: e.name, size: e.blob.size, type: e.blob.type, blob: e.blob })));
    q.onerror = () => res([]);
  });
  const out = [];
  for (const e of entries) {
    let dim = null;
    try { const b = await createImageBitmap(e.blob); dim = [b.width, b.height]; b.close(); } catch {}
    out.push({ name: e.name, size: e.size, type: e.type, dim });
  }
  return out;
})()`;

try {
  await rpc('Page.enable');
  await rpc('Runtime.enable');
  await rpc('DOM.enable');
  await rpc('Network.enable');
  await rpc('Network.setBypassServiceWorker', { bypass: true });
  await rpc('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });

  // 首次导航用于写入种子记录（Capacitor Preferences Web 实现使用 localStorage）
  await rpc('Page.navigate', { url: APP_URL });
  await waitFor(`!!document.querySelector('#root')`, 15000, 'app root');
  // 清掉上一轮探针残留的照片，保证计数从 0 开始
  await evaluate(`new Promise(res => {
    const r = indexedDB.deleteDatabase('kaitu_photos_v1');
    r.onsuccess = r.onerror = r.onblocked = () => res(true);
  })`);
  await evaluate(`(() => {
    const rec = {
      id: 'probe-record-1', name: '探针孔', mode: 'A',
      engineering: { projectCode: '26T123', holeCode: 'ZK1', holeElevation: '', openDate: '' },
      samples: [], customTestItems: [], createdAt: Date.now(), updatedAt: Date.now(),
    };
    localStorage.setItem('CapacitorStorage.kaitu_records_v1', JSON.stringify([rec]));
    return true;
  })()`);

  await rpc('Page.navigate', { url: APP_URL });
  await waitFor(`!!document.querySelector('.MuiCard-root')`, 15000, 'record card');
  check('种子记录出现在列表', true);

  // 进入编辑页 → 打开土样录入框
  await evaluate(`(() => { document.querySelector('.MuiCard-root').click(); return true; })()`);
  await waitFor(
    `[...document.querySelectorAll('button')].some(b => (b.textContent||'').includes('添加土样'))`,
    10000,
    'editor add button',
  );
  await clickButton('添加土样');
  const cameraVisible = await waitFor(
    `!!document.querySelector('button[aria-label="土样照片"]')`,
    10000,
    'camera button',
  );
  check('相机按钮存在且 aria-label 正确', cameraVisible);

  const metrics = await evaluate(`(() => {
    const btn = document.querySelector('button[aria-label="土样照片"]');
    const r = btn.getBoundingClientRect();
    const de = document.documentElement;
    return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right),
      vw: de.clientWidth, sw: de.scrollWidth, overflow: de.scrollWidth - de.clientWidth };
  })()`);
  check('触摸目标 ≥ 40×40', metrics.w >= 40 && metrics.h >= 40, `${metrics.w}×${metrics.h}`);
  check('390px 窄屏按钮完全可见', metrics.right <= metrics.vw + 0.5, JSON.stringify(metrics));
  check('390px 窄屏无横向溢出', metrics.overflow <= 0, `overflow=${metrics.overflow}`);

  // 填入土号（React 受控输入需要用原生 setter 触发 input 事件）
  await evaluate(`(() => {
    const input = document.querySelector('.MuiDialog-root input');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '-1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);

  // 用 canvas 造一张测试照片，经 CDP file input 注入（手机=相机 / PC=选文件）
  const dataUrl = await evaluate(`(() => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1200;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2f6d62'; ctx.fillRect(0, 0, 2400, 1200);
    ctx.fillStyle = '#e2c48a'; ctx.fillRect(200, 200, 2000, 800);
    ctx.fillStyle = '#173f38'; ctx.font = 'bold 180px sans-serif';
    ctx.fillText('SOIL PHOTO', 520, 660);
    return c.toDataURL('image/jpeg', 0.95);
  })()`);
  const rawBuf = Buffer.from(dataUrl.split(',')[1], 'base64');
  writeFileSync(INPUT_JPG, rawBuf);

  const injectPhoto = async () => {
    const doc = await rpc('DOM.getDocument', { depth: -1 });
    const node = await rpc('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: 'input[type=file][aria-label="拍摄或选择土样照片"]',
    });
    if (!node.nodeId) throw new Error('文件输入不存在');
    await rpc('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [INPUT_JPG] });
  };
  const setSoilNumber = async (value) =>
    evaluate(`(() => {
      const input = document.querySelector('.MuiDialog-root input');
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);

  const clearPhotos = async () =>
    evaluate(`(async () => {
      const db = await new Promise(res => {
        const r = indexedDB.open('kaitu_photos_v1');
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      });
      if (!db || !db.objectStoreNames.contains('photos')) return true;
      await new Promise(res => {
        const t = db.transaction('photos', 'readwrite');
        t.objectStore('photos').clear(); t.oncomplete = res; t.onerror = res;
      });
      return true;
    })()`);

  const waitPhotos = (n) =>
    waitFor(
      `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length === ${n} ? v : false)).catch(() => res(false)); })`,
      15000,
      `photo count = ${n}`,
    );

  await injectPhoto();
  const entries1 = await waitFor(
    `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length ? v : false)).catch(() => res(false)); })`,
    15000,
    'IndexedDB photo',
  );
  check('IndexedDB 出现照片记录', entries1.length === 1, JSON.stringify(entries1));
  check('文件名为 工程号_土号.jpg', entries1[0] && entries1[0].name === '26T123_-1.jpg', entries1[0]?.name);
  check('压缩后为 image/jpeg', entries1[0]?.type === 'image/jpeg', entries1[0]?.type);
  check(
    '压缩后最长边 1600 且体积变小',
    entries1[0]?.dim?.[0] === 1600 && entries1[0]?.size < rawBuf.length,
    `原图 2400×1200 / ${rawBuf.length}B → ${entries1[0]?.dim?.join('×')} / ${entries1[0]?.size}B`,
  );

  // 有照片时点按钮打开查看框；重新拍照需二次确认
  await evaluate(`(() => { document.querySelector('button[aria-label="土样照片"]').click(); return true; })()`);
  const viewer = await waitFor(
    `(() => {
      const d = [...document.querySelectorAll('.MuiDialog-root')].find(
        x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === '土样照片');
      if (!d) return false;
      const content = d.querySelector('[class*=MuiDialogContent-root]')?.textContent || '';
      return { hasImg: !!d.querySelector('img'), caption: content.includes('26T123_-1.jpg'), content,
        del: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === '删除照片'),
        retake: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === '重新拍照') };
    })()`,
    10000,
    'photo viewer',
  );
  check('查看框显示大图与文件名', viewer.hasImg && viewer.caption, JSON.stringify(viewer));
  check('查看框有删除/重新拍照按钮', viewer.del && viewer.retake);

  await clickInDialog('土样照片', '重新拍照');
  const replaceConfirm = await waitFor(
    `[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('重新拍照会覆盖当前留档照片'))`,
    8000,
    'replace confirmation',
  );
  check('重新拍照有覆盖二次确认', replaceConfirm);
  await clickInDialog('重新拍照', '取消');

  // 删除照片二次确认
  await clickInDialog('土样照片', '删除照片');
  const deleteConfirm = await waitFor(
    `[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('确定删除这张留档照片吗'))`,
    8000,
    'delete confirmation',
  );
  check('删除照片有二次确认', deleteConfirm);
  await clickInDialog('删除照片', '删除');
  const emptied = await waitFor(
    `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length === 0)).catch(() => res(false)); })`,
    10000,
    'photo deleted',
  );
  check('确认后照片已删除', emptied);

  // 再拍一张，用于验证「删除单孔时同步删照片」勾选框
  await injectPhoto();
  await waitFor(
    `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length === 1)).catch(() => res(false)); })`,
    15000,
    'photo re-injected',
  );
  const metrics2 = await evaluate(`(() => {
    const de = document.documentElement;
    const btn = document.querySelector('button[aria-label="土样照片"]');
    const r = btn.getBoundingClientRect();
    return { overflow: de.scrollWidth - de.clientWidth, right: Math.round(r.right), vw: de.clientWidth };
  })()`);
  check('关联照片后仍无溢出/按钮可见', metrics2.overflow <= 0 && metrics2.right <= metrics2.vw + 0.5, JSON.stringify(metrics2));

  const shot = await rpc('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
  check('截图已保存', true, path.basename(SHOT));

  // 保存土样（让 record 里有该 sample.id）→ 保存记录 → 打开单孔删除确认
  await clickInDialog('土样录入', '保存');
  await clickButton('保存记录');
  await waitFor(`!!document.querySelector('.MuiCard-root')`, 10000, 'back to list');
  await evaluate(`(() => { document.querySelector('.MuiCard-root button[aria-label="删除"]').click(); return true; })()`);
  const confirm = await waitFor(
    `[...document.querySelectorAll('.MuiDialog-root')].some(d => d.textContent.includes('同步删除该孔的'))`,
    10000,
    'delete record dialog',
  );
  check('单孔删除框显示同步删照片提示', confirm);
  const checkbox = await evaluate(`(() => {
    const d = [...document.querySelectorAll('.MuiDialog-root')].find(x => x.textContent.includes('同步删除该孔的'));
    const label = [...d.querySelectorAll('label')].find(l => l.textContent.includes('同步删除该孔的'));
    const box = d.querySelector('input[type=checkbox]');
    return { text: label?.textContent || '', checked: box?.checked };
  })()`);
  check('文案含照片张数且默认勾选', checkbox.text.includes('1 张') && checkbox.checked === true, JSON.stringify(checkbox));

  // 取消勾选 → 删记录但保留照片，验证「不勾选则保留」
  await evaluate(`(() => { document.querySelector('.MuiDialog-root input[type=checkbox]').click(); return true; })()`);
  await clickInDialog('删除记录', '删除');
  await sleep(600);
  const kept = await waitFor(
    `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length)).catch(() => res(-1)); })`,
    10000,
    'photo kept',
  );
  check('不勾选时照片保留', kept === 1, `剩余 ${kept} 张`);

  // ===== 增量回归：新建土样取消/保存、编辑已有土样取消，照片回滚口径 =====
  await clearPhotos();

  // A. 新建土样拍照后点「取消」→ 本次照片必须被清理
  await evaluate(`(() => {
    const rec = {
      id: 'probe-record-2', name: '探针孔2', mode: 'A',
      engineering: { projectCode: '26T123', holeCode: 'ZK1', holeElevation: '', openDate: '' },
      samples: [], customTestItems: [], createdAt: Date.now(), updatedAt: Date.now(),
    };
    localStorage.setItem('CapacitorStorage.kaitu_records_v1', JSON.stringify([rec]));
    return true;
  })()`);
  await rpc('Page.navigate', { url: APP_URL });
  await waitFor(`!!document.querySelector('.MuiCard-root')`, 15000, 'record card (reseed)');
  await evaluate(`(() => { document.querySelector('.MuiCard-root').click(); return true; })()`);
  await waitFor(`[...document.querySelectorAll('button')].some(b => (b.textContent||'').includes('添加土样'))`, 10000, 'add sample');
  await clickButton('添加土样');
  await waitFor(`!!document.querySelector('button[aria-label="土样照片"]')`, 10000, 'new sample camera');
  await setSoilNumber('-9');
  await injectPhoto();
  const newTaken = await waitPhotos(1);
  check('新建土样拍照后写入照片', newTaken[0].name === '26T123_-9.jpg', newTaken[0].name);
  await clickInDialog('土样录入', '取消');
  await waitFor(
    `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length === 0)).catch(() => res(false)); })`,
    10000,
    'cancel rollback',
  );
  check('新建土样取消后照片被清理', true);

  // B. 新建土样拍照后「保存」→ 照片随土样落进记录，关闭后保留
  await clickButton('添加土样');
  await waitFor(`!!document.querySelector('button[aria-label="土样照片"]')`, 10000, 'new sample camera 2');
  await setSoilNumber('-10');
  await injectPhoto();
  const savedTaken = await waitPhotos(1);
  check('新建土样拍照文件名', savedTaken[0].name === '26T123_-10.jpg', savedTaken[0].name);
  await clickInDialog('土样录入', '保存');
  await sleep(400);
  const afterSave = await waitPhotos(1);
  check('保存土样后关闭照片保留', afterSave[0].name === '26T123_-10.jpg', afterSave[0].name);
  await clickButton('保存记录');
  await waitFor(`!!document.querySelector('.MuiCard-root')`, 10000, 'saved record list');

  // C. 编辑已有土样：拍照覆盖后取消 → 不清理照片（覆盖结果保留）
  await evaluate(`(() => { document.querySelector('.MuiCard-root').click(); return true; })()`);
  await waitFor(`!!document.querySelector('button[aria-label="编辑"]')`, 10000, 'sample edit button');
  await evaluate(`(() => { document.querySelector('button[aria-label="编辑"]').click(); return true; })()`);
  await waitFor(`!!document.querySelector('button[aria-label="土样照片"]')`, 10000, 'edit sample camera');
  await setSoilNumber('-10R');
  await evaluate(`(() => { document.querySelector('button[aria-label="土样照片"]').click(); return true; })()`);
  await waitFor(
    `[...document.querySelectorAll('.MuiDialog-root')].some(d => (d.querySelector('[class*=MuiDialogTitle-root]')?.textContent||'').trim() === '土样照片')`,
    8000,
    'viewer for existing sample',
  );
  await clickInDialog('土样照片', '重新拍照');
  await clickInDialog('重新拍照', '重新拍照');
  await injectPhoto();
  const overwritten = await waitFor(
    `new Promise(res => { const p = ${idbProbe}; p.then(v => res(v.length === 1 && v[0].name === '26T123_-10R.jpg' ? v : false)).catch(() => res(false)); })`,
    15000,
    'overwritten photo name',
  );
  check('编辑已有土样覆盖拍照生效', overwritten[0].name === '26T123_-10R.jpg', overwritten[0].name);
  await clickInDialog('土样录入', '取消');
  await sleep(500);
  const afterEditCancel = await waitPhotos(1);
  check('编辑已有土样取消后照片不被清理', afterEditCancel[0].name === '26T123_-10R.jpg', afterEditCancel[0].name);

  // 清理探针产生的数据
  await evaluate(`(async () => {
    const db = await new Promise(res => { const r = indexedDB.open('kaitu_photos_v1'); r.onsuccess = () => res(r.result); });
    await new Promise(res => { const t = db.transaction('photos', 'readwrite'); t.objectStore('photos').clear(); t.oncomplete = res; });
    localStorage.removeItem('CapacitorStorage.kaidu_records_v1');
    localStorage.removeItem('CapacitorStorage.kaitu_records_v1');
    return true;
  })()`);

  console.log(`\n端到端探针：${pass} 通过 / ${fail} 失败`);
} catch (e) {
  fail += 1;
  console.error('探针异常：', e);
} finally {
  ws.close();
}

process.exit(fail === 0 ? 0 : 1);
