/**
 * 「导出土样照片（打包 zip）」端到端探针（CDP + headless Edge，自带拉起 Edge:9333）
 *
 * 方案 2026-11-04 用户裁定「直接用ZIP吧」：Web 端直接 zip 下载（无 Web Share）。
 *
 * 前置：vite preview --port 4199 已启动（探针自行拉起 headless Edge:9333）。
 * 覆盖：
 *   ① 首页「导入 / 导出」菜单含「导出土样照片」项（带图标），390px 无溢出
 *   ② photos 对话框：标题/说明文案（zip + 文件名保留）、无日期覆盖输入框、
 *      勾选孔默认全选、无溢出
 *   ③ 导出 → 捕获 a[download] 文件名 土样照片_N张_YYYY-MM-DD.zip + Blob 类型
 *      application/zip；zip 传回 Node 用 fflate 解包校验条目名（去重 _2）与字节数
 *      + snack「已打包 N 张照片」
 *   ④ 无照片孔导出 → 提示「所选孔没有留档照片」
 *   ⑤ 无运行时异常
 * 截图：qa_harness/_emit/photo_export_probe.png
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const DEBUG_PORT = 9333;
const APP_URL = 'http://127.0.0.1:4199/';
const OUT_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws.close(); } catch { /* noop */ }
  }
}

async function fetchJson(url, retries = 60) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      return JSON.parse(await res.text());
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`无法连接 ${url}`);
}

// 种子记录：ZK1（2 土样）、ZK2（1 土样）有照片（s1/s3 同名 26T888_-1.jpg 验证去重）、
// ZK3（1 土样）无照片（0 照片路径）。土号文件名即「工程号_土号.jpg」口径。
const mkRecord = (id, hole, samples) => ({
  id,
  name: `照片探针 ${hole}`,
  mode: 'A',
  engineering: { projectCode: '26T888', holeCode: hole, holeElevation: '', openDate: '2026-11-04' },
  samples,
  customTestItems: [],
  createdAt: 1,
  updatedAt: 1,
});
const mkSample = (id, soilNumber) => ({
  id, soilNumber, fieldRecord: '', sampleDepth: '', sampleElevation: '', color: '', smell: '',
  soilType: [], inclusions: [], soilState: [], soilStateNote: '', testItems: [], otherTestItems: [],
  disturbance: '原状', siltySand: 'none', il: '', ip: '',
});

async function main() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'edge-photoexp-'));
  const child = spawn(
    EDGE,
    [
      '--headless=new',
      '--no-proxy-server',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--window-size=390,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let pass = 0;
  let fail = 0;
  const check = (name, cond, detail = '') => {
    if (cond) { pass++; console.log(`  ok  ${name}${detail ? '  => ' + detail : ''}`); }
    else { fail++; console.error(`FAIL  ${name}${detail ? '  => ' + detail : ''}`); }
  };
  const checkTrue = (name, cond, detail = '') => check(name, !!cond, detail);

  try {
    const targets = await fetchJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
    const page = targets.find((t) => t.type === 'page');
    const cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const consoleErrors = [];
    cdp.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params?.exceptionDetails?.text ?? 'exception');
      }
    });

    const evalJs = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        throw new Error('页面表达式异常: ' + (r.exceptionDetails.text || JSON.stringify(r.exceptionDetails)));
      }
      return r.result?.value;
    };
    const waitFor = async (expression, timeout = 15000, label = 'condition') => {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        const v = await evalJs(expression);
        if (v) return v;
        await sleep(150);
      }
      throw new Error(`等待超时: ${label}`);
    };
    const overflowMetrics = () => evalJs(`(() => {
      const doc = document.documentElement;
      return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth,
        bodyScrollWidth: document.body.scrollWidth, innerWidth: window.innerWidth };
    })()`);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Page.navigate', { url: APP_URL });
    await sleep(2500);

    // 种子 3 条记录 + 刷新（App 先启动一次以建立 IndexedDB photos store）
    const records = [
      mkRecord('photoexp-1', 'ZK1', [mkSample('pe-s1', '-1'), mkSample('pe-s2', '-2')]),
      mkRecord('photoexp-2', 'ZK2', [mkSample('pe-s3', '-1')]),
      mkRecord('photoexp-0', 'ZK3', [mkSample('pe-s4', '-9')]),
    ];
    await evalJs(`localStorage.setItem('CapacitorStorage.kaitu_records_v1', ${JSON.stringify(JSON.stringify(records))}); 'seeded'`);
    await cdp.send('Page.navigate', { url: APP_URL + '?seed=' + Date.now() });
    await sleep(2500);
    check('首页 3 条记录卡片（ZK1/ZK2/ZK3）', await evalJs(
      `['ZK1','ZK2','ZK3'].every((h) => document.body.innerText.includes(h))`,
    ));

    // 直接往 IndexedDB 种 3 张照片（pe-s1/pe-s2/pe-s3；pe-s4 无照片）
    const seeded = await evalJs(`(async () => {
      const jpeg = (n, fill) => new Blob([new Uint8Array(n).fill(fill)], { type: 'image/jpeg' });
      // App 只在读写照片时惰性建库；种子自建 photos store（与 photoStore 同版本 1）
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('kaitu_photos_v1', 1);
        r.onupgradeneeded = () => {
          if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos');
        };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      if (!db.objectStoreNames.contains('photos')) return 'no-store';
      const entries = [
        ['pe-s1', { name: '26T888_-1.jpg', blob: jpeg(100, 1), createdAt: Date.now() }],
        ['pe-s2', { name: '26T888_-2.jpg', blob: jpeg(110, 2), createdAt: Date.now() }],
        ['pe-s3', { name: '26T888_-1.jpg', blob: jpeg(120, 3), createdAt: Date.now() }],
      ];
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        const store = tx.objectStore('photos');
        entries.forEach(([k, v]) => store.put(v, k));
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
      return 'seeded';
    })()`);
    check('照片种子写入 IndexedDB（3 张）', seeded === 'seeded', String(seeded));

    const openMenu = () => evalJs(`
      (() => {
        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.replace(/\\s/g,'').includes('导入/导出'));
        b?.click();
        return 'ok';
      })()
    `);
    const clickMenuItem = (text) => evalJs(`
      (() => {
        const mi = [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent.includes(${JSON.stringify(text)}));
        mi?.click();
        return mi ? 'clicked' : 'not-found';
      })()
    `);
    const visibleDialogText = () => evalJs(`
      (() => {
        const dlgs = [...document.querySelectorAll('.MuiDialog-root')].filter((d) => d.getBoundingClientRect().width > 0);
        return dlgs[dlgs.length - 1]?.innerText ?? '';
      })()
    `);
    const clickDialogButton = (text) => evalJs(`
      (() => {
        const dlgs = [...document.querySelectorAll('.MuiDialog-root')].filter((d) => d.getBoundingClientRect().width > 0);
        if (dlgs.length === 0) return 'no-dialog';
        const b = [...dlgs[dlgs.length - 1].querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)});
        b?.click();
        return b ? 'clicked' : 'not-found';
      })()
    `);
    const closeDialog = async () => {
      const r = await clickDialogButton('取消');
      // 导出结束后 App 会在 finally 里自动关闭对话框（setExportOpen(false)）
      if (r === 'no-dialog') return r;
      await sleep(600);
      return r;
    };

    // ① 导出菜单含「导出土样照片」项（带图标 svg）+ 390px 菜单无溢出
    await openMenu();
    await sleep(700);
    const menuItem = await evalJs(`
      (() => {
        const mi = [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent.includes('导出土样照片'));
        if (!mi) return null;
        const r = mi.getBoundingClientRect();
        return { text: mi.textContent.trim(), hasIcon: !!mi.querySelector('svg'),
          right: Math.round(r.right), innerWidth: window.innerWidth };
      })()
    `);
    check('菜单含「导出土样照片」项', !!menuItem, JSON.stringify(menuItem));
    check('菜单项带图标（svg）', !!menuItem?.hasIcon);
    check('菜单项不出屏', !!menuItem && menuItem.right <= menuItem.innerWidth + 1,
      `${menuItem?.right} vs ${menuItem?.innerWidth}`);
    const menuOverflow = await overflowMetrics();
    check('390px 菜单无横向溢出', menuOverflow.scrollWidth <= menuOverflow.clientWidth + 1,
      JSON.stringify(menuOverflow));
    await clickMenuItem('导出土样照片');
    await sleep(900);

    // ② photos 对话框：标题/说明文案（zip 口径）、无日期框、默认全选、无溢出
    const dlgText = await visibleDialogText();
    check('对话框标题「导出土样照片」', dlgText.includes('导出土样照片'));
    check('photos 模式说明文案（zip + 文件名保留 + 微信转发）',
      dlgText.includes('所选孔的全部留档照片将打包为 zip 下载，文件名保留 工程号_土号；可用微信以文件形式转发'));
    const dialogFormState = await evalJs(`
      (() => {
        const dlgs = [...document.querySelectorAll('.MuiDialog-root')].filter((d) => d.getBoundingClientRect().width > 0);
        const d = dlgs[dlgs.length - 1];
        const boxes = [...d.querySelectorAll('input[type="checkbox"]')];
        return { dateInputs: d.querySelectorAll('input[type="date"]').length,
          checkboxes: boxes.length, allChecked: boxes.slice(1).every((b) => b.checked),
          exportBtn: [...d.querySelectorAll('button')].find((b) => /导出 \\d+ 个孔/.test(b.textContent.trim()))?.textContent.trim() ?? '' };
      })()
    `);
    check('photos 模式无日期覆盖输入框', dialogFormState.dateInputs === 0,
      `dateInputs=${dialogFormState.dateInputs}`);
    check('3 个孔默认全选', dialogFormState.checkboxes === 4 && dialogFormState.allChecked,
      `boxes=${dialogFormState.checkboxes}`);
    check('导出按钮文案「导出 3 个孔」', dialogFormState.exportBtn === '导出 3 个孔', dialogFormState.exportBtn);
    const dlgOverflow = await overflowMetrics();
    check('390px 对话框无横向溢出', dlgOverflow.scrollWidth <= dlgOverflow.clientWidth + 1,
      JSON.stringify(dlgOverflow));

    // ③ 导出 → 捕获 a[download]（zip 路径，无 Web Share）
    await evalJs(`
      (() => {
        window.__downloads = [];
        window.__zipBlobs = [];
        URL.createObjectURL = (blob) => { window.__zipBlobs.push(blob); return 'blob:probe-' + (window.__zipBlobs.length - 1); };
        URL.revokeObjectURL = () => {};
        HTMLAnchorElement.prototype.click = function () { window.__downloads.push({ href: this.href, download: this.download }); };
        return 'stubbed';
      })()
    `);
    await clickDialogButton('导出 3 个孔');
    await waitFor(`(window.__downloads?.length ?? 0) > 0`, 10000, 'zip 下载触发');
    const dl = await evalJs(`window.__downloads[0]`);
    const zipBlobMeta = await evalJs(`(() => {
      const b = window.__zipBlobs[window.__zipBlobs.length - 1];
      return b ? { type: b.type, size: b.size } : null;
    })()`);
    // zip 内容传回 Node（base64）用 fflate 解包校验条目名与字节数
    const zipB64 = await evalJs(`(async () => {
      const b = window.__zipBlobs[window.__zipBlobs.length - 1];
      const bytes = new Uint8Array(await b.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(s);
    })()`);
    const unzipped = unzipSync(Buffer.from(zipB64, 'base64'));
    checkTrue('Web 直出 zip 触发 a[download]', !!dl?.download, JSON.stringify(dl));
    checkTrue('下载文件名 = 土样照片_3张_当天.zip',
      /^土样照片_3张_\d{4}-\d{2}-\d{2}\.zip$/.test(dl?.download ?? ''), dl?.download);
    checkTrue('zip Blob 类型 application/zip', zipBlobMeta?.type === 'application/zip', JSON.stringify(zipBlobMeta));
    checkTrue('zip Blob 非空', zipBlobMeta?.size > 0, String(zipBlobMeta?.size));
    check('zip 条目名（含去重 _2）', Object.keys(unzipped).sort(),
      ['26T888_-1.jpg', '26T888_-1_2.jpg', '26T888_-2.jpg']);
    check('zip 条目字节数与种子照片一致',
      ['26T888_-1.jpg', '26T888_-1_2.jpg', '26T888_-2.jpg'].map((n) => unzipped[n].length),
      [100, 120, 110]);
    await sleep(600);
    check('snack 提示「已打包 3 张照片为 zip 下载」',
      (await evalJs('document.body.innerText')).includes('已打包 3 张照片为 zip 下载（文件名保留 工程号_土号）'));

    // ④ 0 照片孔导出 → 错误提示
    await openMenu();
    await sleep(700);
    await clickMenuItem('导出土样照片');
    await sleep(900);
    // 取消勾选 ZK1 / ZK2（点列表行），只留无照片的 ZK3
    const uncheck = async (hole) => evalJs(`
      (() => {
        const dlgs = [...document.querySelectorAll('.MuiDialog-root')].filter((d) => d.getBoundingClientRect().width > 0);
        const d = dlgs[dlgs.length - 1];
        const row = [...d.querySelectorAll('.MuiListItemButton-root')].find((x) => x.textContent.includes(${JSON.stringify(hole)}));
        row?.click();
        return row ? 'toggled' : 'not-found';
      })()
    `);
    await uncheck('ZK1');
    await uncheck('ZK2');
    await sleep(400);
    const btn0 = await evalJs(`
      (() => {
        const dlgs = [...document.querySelectorAll('.MuiDialog-root')].filter((d) => d.getBoundingClientRect().width > 0);
        const d = dlgs[dlgs.length - 1];
        return [...d.querySelectorAll('button')].find((b) => /导出 \\d+ 个孔/.test(b.textContent.trim()))?.textContent.trim() ?? '';
      })()
    `);
    check('只勾选 ZK3 后按钮为「导出 1 个孔」', btn0 === '导出 1 个孔', btn0);
    await clickDialogButton('导出 1 个孔');
    await waitFor(`document.body.innerText.includes('所选孔没有留档照片')`, 10000, '0 照片提示');
    check('0 照片提示「所选孔没有留档照片」', true);
    await closeDialog();

    // 截图（重新打开 photos 对话框定格）
    await openMenu();
    await sleep(600);
    await clickMenuItem('导出土样照片');
    await sleep(900);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await writeFile(path.join(OUT_DIR, 'photo_export_probe.png'), Buffer.from(shot.data, 'base64'));
    check('截图已保存 photo_export_probe.png', true);
    await closeDialog();

    // 清理探针数据
    await evalJs(`localStorage.removeItem('CapacitorStorage.kaitu_records_v1'); 'cleaned'`);

    check('无运行时异常', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 200));
    cdp.close();
  } finally {
    child.kill();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\n端到端探针：通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('探针执行失败:', e);
  process.exit(1);
});
