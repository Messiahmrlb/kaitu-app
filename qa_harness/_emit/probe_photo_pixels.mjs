/**
 * 土样照片「非黑像素」端到端探针（CDP + headless Edge）
 *
 * 针对 Bug：compressPhoto 只设 canvas 宽高、没有 ctx.drawImage，空画布转 JPEG 全黑。
 * 本探针在真实浏览器里走完整「注入彩色测试图 → 压缩 → IndexedDB 留档 → 查看大图」链路，
 * 从压缩后的 blob 与查看框 <img> 分别解码采样像素，断言存在明显非黑像素。
 * 两条解码路径都覆盖：createImageBitmap 成功路径 + 强制 window.createImageBitmap=undefined 的 Image 回退路径。
 *
 * 前置：vite preview --port 4199 与 Edge --remote-debugging-port=9333 已启动。
 * 截图：qa_harness/_emit/photo_pixel_probe.png
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = 'http://127.0.0.1:4199/';
const SHOT = path.join(here, 'photo_pixel_probe.png');
const INPUT_JPG = path.join(here, 'probe_photo_pixel_input.jpg');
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

// 不依赖 createImageBitmap 的轻量 IDB 计数表达式（回退路径下该函数被临时禁用）
const idbCountExpr = `(async () => {
  const db = await new Promise((res) => {
    const r = indexedDB.open('kaitu_photos_v1');
    r.onsuccess = () => res(r.result); r.onerror = () => res(null);
  });
  if (!db || !db.objectStoreNames.contains('photos')) return 0;
  return await new Promise((res) => {
    const q = db.transaction('photos').objectStore('photos').getAll();
    q.onsuccess = () => res(q.result.length);
    q.onerror = () => res(0);
  });
})()`;

// 从 IndexedDB 取压缩后的 blob，在页面内用 createImageBitmap + canvas 解码采样（blob 不跨 CDP）
const sampleIdbExpr = `(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('kaitu_photos_v1');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  if (!db.objectStoreNames.contains('photos')) return null;
  const entries = await new Promise((res) => {
    const q = db.transaction('photos').objectStore('photos').getAll();
    q.onsuccess = () => res(q.result); q.onerror = () => res([]);
  });
  if (!entries.length) return null;
  const e = entries[0];
  const blob = e.blob;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const cx = c.getContext('2d');
  cx.drawImage(bmp, 0, 0);
  const pts = [[0.25,0.25],[0.75,0.25],[0.25,0.75],[0.75,0.75],[0.5,0.5]];
  const pixels = pts.map(([fx,fy]) => {
    const d = cx.getImageData(Math.floor(c.width*fx), Math.floor(c.height*fy), 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  bmp.close();
  return { name: e.name, dim: [c.width, c.height], size: blob.size, type: blob.type, pixels };
})()`;

// 从「土样照片」查看框的 <img> 解码采样，直接证明用户看到的大图不是黑块
const sampleViewerExpr = `(async () => {
  const d = [...document.querySelectorAll('.MuiDialog-root')].find(
    x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === '土样照片');
  if (!d) return null;
  const img = d.querySelector('img');
  if (!img) return null;
  if (!img.complete || !img.naturalWidth) {
    await new Promise((res) => { img.onload = res; img.onerror = res; setTimeout(res, 5000); });
  }
  if (!img.naturalWidth) return null;
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const cx = c.getContext('2d');
  cx.drawImage(img, 0, 0);
  const pts = [[0.25,0.25],[0.75,0.25],[0.25,0.75],[0.75,0.75],[0.5,0.5]];
  const pixels = pts.map(([fx,fy]) => {
    const d = cx.getImageData(Math.floor(c.width*fx), Math.floor(c.height*fy), 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  return { dim: [c.width, c.height], src: img.currentSrc || img.src, pixels };
})()`;

const clearPhotosExpr = `(async () => {
  const db = await new Promise(res => {
    const r = indexedDB.open('kaitu_photos_v1');
    r.onsuccess = () => res(r.result); r.onerror = () => res(null);
  });
  if (!db || !db.objectStoreNames.contains('photos')) return true;
  await new Promise(res => {
    const t = db.transaction('photos', 'readwrite');
    t.objectStore('photos').clear(); t.oncomplete = res; t.onerror = res;
  });
  return true;
})()`;

const isNonBlack = (pixels) => pixels.every((p) => Math.max(p[0], p[1], p[2]) > 30);
const distinct = (pixels) => new Set(pixels.map((p) => `${p[0]},${p[1]},${p[2]}`)).size;

try {
  await rpc('Page.enable');
  await rpc('Runtime.enable');
  await rpc('DOM.enable');
  await rpc('Network.enable');
  await rpc('Network.setBypassServiceWorker', { bypass: true });
  await rpc('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });

  // 写入种子记录（Capacitor Preferences Web 实现使用 localStorage）
  await rpc('Page.navigate', { url: APP_URL });
  await waitFor(`!!document.querySelector('#root')`, 15000, 'app root');
  await evaluate(`new Promise(res => {
    const r = indexedDB.deleteDatabase('kaitu_photos_v1');
    r.onsuccess = r.onerror = r.onblocked = () => res(true);
  })`);
  await evaluate(`(() => {
    const rec = {
      id: 'probe-record-pixels', name: '像素探针孔', mode: 'A',
      engineering: { projectCode: '26T123', holeCode: 'ZK1', holeElevation: '', openDate: '' },
      samples: [], customTestItems: [], createdAt: Date.now(), updatedAt: Date.now(),
    };
    localStorage.setItem('CapacitorStorage.kaitu_records_v1', JSON.stringify([rec]));
    return true;
  })()`);

  await rpc('Page.navigate', { url: APP_URL });
  await waitFor(`!!document.querySelector('.MuiCard-root')`, 15000, 'record card');
  await evaluate(`(() => { document.querySelector('.MuiCard-root').click(); return true; })()`);
  await waitFor(
    `[...document.querySelectorAll('button')].some(b => (b.textContent||'').includes('添加土样'))`,
    10000, 'add sample button',
  );
  await clickButton('添加土样');
  await waitFor(`!!document.querySelector('button[aria-label="土样照片"]')`, 10000, 'camera button');

  // 填土号
  await evaluate(`(() => {
    const input = document.querySelector('.MuiDialog-root input');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '-1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(250);

  // 造一张四色棋盘格测试图（红/绿/蓝/黄），压缩后若为空画布会全黑
  const dataUrl = await evaluate(`(() => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1200;
    const ctx = c.getContext('2d');
    const colors = [['#e53935',0,0],['#43a047',1200,0],['#1e88e5',0,600],['#fdd835',1200,600]];
    colors.forEach(([color,x,y]) => { ctx.fillStyle = color; ctx.fillRect(x, y, 1200, 600); });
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

  const runPath = async (label, forceFallback) => {
    console.log(`\n=== 解码路径：${label} ===`);
    await evaluate(clearPhotosExpr);
    if (forceFallback) {
      await evaluate(`(() => {
        window.__origCreateImageBitmap = window.createImageBitmap;
        window.createImageBitmap = undefined; // 强制 compressPhoto 走 Image + objectURL 回退
        return true;
      })()`);
    }

    await injectPhoto();
    await waitFor(
      `new Promise(res => { const p = ${idbCountExpr}; p.then(n => res(n === 1 ? true : false)).catch(() => res(false)); })`,
      15000, `${label} 照片留档`,
    );

    // 压缩完成后立刻恢复 createImageBitmap，供本探针解码采样使用
    if (forceFallback) {
      await evaluate(`(() => { window.createImageBitmap = window.__origCreateImageBitmap; return true; })()`);
    }

    const sampled = await evaluate(sampleIdbExpr);
    check(`${label}：IndexedDB 取出压缩 blob 成功`, !!sampled, sampled ? sampled.name : 'null');
    check(`${label}：文件名 26T123_-1.jpg`, sampled?.name === '26T123_-1.jpg', sampled?.name);
    check(`${label}：压缩后 mime 为 image/jpeg`, sampled?.type === 'image/jpeg', sampled?.type);
    check(
      `${label}：压缩后尺寸 1600×800 等比`,
      sampled?.dim?.[0] === 1600 && sampled?.dim?.[1] === 800,
      `${sampled?.dim?.join('×')}（原图 2400×1200）`,
    );
    check(
      `${label}：压缩后字节数合理`,
      !!sampled && sampled.size > 1000 && sampled.size < rawBuf.length,
      `${sampled?.size}B / 原图 ${rawBuf.length}B`,
    );
    console.log(`        [${label}] 压缩 blob 采样(R,G,B,A)：${JSON.stringify(sampled?.pixels)}`);
    check(`${label}：压缩后像素非黑（采样点 max 通道 > 30）`, isNonBlack(sampled?.pixels || []));
    check(`${label}：四象限颜色互异（证明真实绘制而非纯色填充）`, distinct(sampled?.pixels || []) >= 3, `distinct=${distinct(sampled?.pixels || [])}`);

    // 打开查看大图对话框，抽样用户实际看到的 <img>
    await evaluate(`(() => { document.querySelector('button[aria-label="土样照片"]').click(); return true; })()`);
    await waitFor(
      `[...document.querySelectorAll('.MuiDialog-root')].some(d =>
        (d.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === '土样照片')`,
      10000, `${label} 查看框`,
    );
    await waitFor(
      `(() => {
        const d = [...document.querySelectorAll('.MuiDialog-root')].find(
          x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === '土样照片');
        const img = d?.querySelector('img');
        return !!(img && img.complete && img.naturalWidth > 0);
      })()`,
      10000, `${label} 大图加载`,
    );
    const viewer = await evaluate(sampleViewerExpr);
    console.log(`        [${label}] 查看框大图采样(R,G,B,A)：${JSON.stringify(viewer?.pixels)}`);
    check(`${label}：查看框大图非黑（采样点 max 通道 > 30）`, isNonBlack(viewer?.pixels || []));
    check(`${label}：查看框大图四象限颜色互异`, distinct(viewer?.pixels || []) >= 3, `distinct=${distinct(viewer?.pixels || [])}`);

    if (!forceFallback) {
      // 等 MUI Dialog 淡入动画结束再截图，否则会拍到半透明过渡帧
      await sleep(700);
      const shot = await rpc('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
      check('查看框截图已保存', true, path.basename(SHOT));
    }

    // 关闭查看框，为下一条路径复位
    await evaluate(`(() => {
      const d = [...document.querySelectorAll('.MuiDialog-root')].find(
        x => (x.querySelector('[class*=MuiDialogTitle-root]')?.textContent || '').trim() === '土样照片');
      const btn = [...(d?.querySelectorAll('button') || [])].find(b => (b.textContent || '').trim() === '关闭');
      if (btn) btn.click();
      return true;
    })()`);
    await sleep(300);
  };

  await runPath('createImageBitmap', false);
  await runPath('Image 回退', true);

  // 清理探针数据
  await evaluate(`(async () => {
    await new Promise(res => { const r = indexedDB.deleteDatabase('kaitu_photos_v1'); r.onsuccess = r.onerror = r.onblocked = res; });
    localStorage.removeItem('CapacitorStorage.kaitu_records_v1');
    return true;
  })()`);

  console.log(`\nphotoPixel 端到端探针：${pass} 通过 / ${fail} 失败`);
} catch (e) {
  fail += 1;
  console.error('像素探针异常：', e);
} finally {
  ws.close();
}

process.exit(fail === 0 ? 0 : 1);
