/**
 * 土样照片导出（photoExport）单元测试
 *
 * 方案 2026-11-04 用户裁定「直接用ZIP吧」：Web 端直接打包 zip 下载（无 Web Share），
 * 原生端 zip 写 Documents/kaitu_photos/ 后以文件形式系统分享。
 *
 * 覆盖：
 *   getSamplePhotos：单事务批量读取、按传入顺序返回、忽略不存在的 id；
 *   exportSamplePhotos：0 张照片拒绝；导出结果 success/message 口径；
 *   dedupePhotoFileNames：同名文件 _2/_3 后缀去重（保持扩展名）；
 *   Web zip 路径：a[download] 文件名、Blob 类型 application/zip、
 *                fflate 解包校验条目名与字节数、全程无 Share 调用；
 *   原生分支：Filesystem.mkdir/writeFile 调用序列（Documents/kaitu_photos/ 下
 *            一个 zip）+ Share.share 一次带该 zip uri；分享失败仍视为已保存；
 *            写文件失败明确报错。
 *
 * 运行（本文件自打包）：
 *   node qa_harness/test_photo_export.cjs
 *   内部执行：
 *     npx esbuild src/photoStore.ts  --bundle --platform=node --format=cjs \
 *       --target=node18 --outfile=qa_harness/_emit/photoStore.cjs
 *     npx esbuild src/photoExport.ts --bundle --platform=node --format=cjs \
 *       --packages=external --outfile=qa_harness/_emit/photoExport.cjs
 */
const { execSync } = require('node:child_process');
const path = require('node:path');
const { unzipSync } = require('fflate');

const root = path.resolve(__dirname, '..');
const emitDir = path.join(__dirname, '_emit');
const storeBundle = path.join(emitDir, 'photoStore.cjs');
const exportBundle = path.join(emitDir, 'photoExport.cjs');

// photoStore：无外部依赖，自包含打包（与 test_photo_store.cjs 同一命令）
execSync(
  `npx esbuild "${path.join(root, 'src', 'photoStore.ts')}" --bundle --platform=node --format=cjs --target=node18 --outfile="${storeBundle}"`,
  { cwd: root, stdio: 'pipe' },
);
// photoExport：仅外部化 node_modules（@capacitor/* / fflate），photoStore 内联——
// 测试用 IndexedDB 桩驱动真实的 getSamplePhotos，不做任何模块导出补丁
execSync(
  `npx esbuild "${path.join(root, 'src', 'photoExport.ts')}" --bundle --platform=node --format=cjs --packages=external --outfile="${exportBundle}"`,
  { cwd: root, stdio: 'pipe' },
);

let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    pass += 1;
    console.log(`  ok  ${name}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
};
const checkTrue = (name, actual, detail = '') => {
  if (actual) {
    pass += 1;
    console.log(`  ok  ${name}${detail ? '  => ' + detail : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${name}${detail ? '  => ' + detail : ''}`);
  }
};

// ---------------- IndexedDB 桩（照抄 test_photo_store.cjs 的 FakeStore 体系） ----------------
const storeMap = new Map();

class FakeRequest {
  constructor(result) {
    this.result = result;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
    this.onupgradeneeded = null;
  }
}

class FakeStore {
  put(value, key) {
    storeMap.set(key, value);
    const req = new FakeRequest(key);
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
  get(key) {
    const req = new FakeRequest(storeMap.get(key));
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
  delete(key) {
    storeMap.delete(key);
    const req = new FakeRequest(undefined);
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
  getAllKeys() {
    const req = new FakeRequest([...storeMap.keys()]);
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
}

class FakeTx {
  constructor() {
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    queueMicrotask(() => this.oncomplete && this.oncomplete());
  }
  objectStore(name) {
    if (name !== 'photos') throw new Error('unexpected store: ' + name);
    return new FakeStore();
  }
}

const fakeDb = {
  onversionchange: null,
  objectStoreNames: { contains: () => false },
  createObjectStore() {},
  transaction() {
    return new FakeTx();
  },
  close() {},
};

global.indexedDB = {
  open(name, version) {
    const req = new FakeRequest(fakeDb);
    queueMicrotask(() => {
      if (req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  },
};

// ---------------- @capacitor 桩（必须在 require 打包产物之前替换） ----------------
// esbuild 对外部 CJS 依赖用属性访问（import_fs.Filesystem），require 同一缓存模块；
// 先 require 原包、替换导出属性，再 require 打包产物即可全程生效。
const capCore = require('@capacitor/core');
const capFs = require('@capacitor/filesystem');
const capShare = require('@capacitor/share');
const DirectoryEnum = capFs.Directory; // 未被替换，保留真实枚举值

let nativeFlag = false;
let fsLog = []; // { op: 'mkdir'|'writeFile', path, directory, bytes }
let nativeShareLog = []; // Share.share 入参
let nativeShareBehavior = 'ok'; // 'ok' | 'throw'

capCore.Capacitor = { isNativePlatform: () => nativeFlag };
capFs.Filesystem = {
  mkdir: async (opts) => {
    fsLog.push({ op: 'mkdir', path: opts.path, directory: opts.directory });
    return { uri: 'file:///Documents/' + opts.path };
  },
  writeFile: async (opts) => {
    fsLog.push({
      op: 'writeFile',
      path: opts.path,
      directory: opts.directory,
      bytes: Buffer.from(opts.data, 'base64').length, // base64 数据还原出字节数
    });
    return { uri: 'file:///Documents/' + opts.path };
  },
};
capShare.Share = {
  share: async (opts) => {
    nativeShareLog.push(opts);
    if (nativeShareBehavior === 'throw') throw new Error('no share target');
    return undefined;
  },
};

// ---------------- document / URL 桩（Web zip 下载） ----------------
let downloadClicks = []; // a.click 捕获 { href, download }
let objectUrlBlobs = []; // createObjectURL 捕获的 Blob（保序）

global.document = {
  createElement(tag) {
    return {
      tagName: tag,
      href: '',
      download: '',
      click() {
        downloadClicks.push({ href: this.href, download: this.download });
      },
    };
  },
  body: {
    appendChild() {},
    removeChild() {},
  },
};
URL.createObjectURL = (blob) => {
  objectUrlBlobs.push(blob);
  return 'blob:stub-' + (objectUrlBlobs.length - 1);
};
URL.revokeObjectURL = () => {};

// ---------------- 被测模块（桩全部就位后再 require） ----------------
const photo = require(storeBundle);
const px = require(exportBundle);

// ---------------- fixture ----------------
function mkSample(id, soilNumber) {
  return {
    id,
    soilNumber,
    fieldRecord: '',
    sampleDepth: '',
    sampleElevation: '',
    color: '',
    smell: '',
    soilType: [],
    inclusions: [],
    soilState: [],
    soilStateNote: '',
    testItems: [],
    otherTestItems: [],
    disturbance: '原状',
    siltySand: 'none',
    il: '',
    ip: '',
  };
}

function mkRecord(id, hole, samples) {
  return {
    id,
    name: hole,
    mode: 'A',
    engineering: { projectCode: '26T888', holeCode: hole, holeElevation: '', openDate: '2026-11-04' },
    samples,
    customTestItems: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

/** 造一张指定字节数的假 JPEG 照片 */
const fakeJpeg = (bytes, fill) => new Blob([Buffer.alloc(bytes, fill)], { type: 'image/jpeg' });

/** Web zip 用例产出的 Blob 字节数（原生 writeFile 一致性断言用） */
let zipRes0Bytes = 0;

/** 当天日期（与 photoExport 的 localDateStr 同口径） */
const today = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();

async function main() {
  console.log('--- getSamplePhotos（真实实现 + IndexedDB 桩） ---');
  storeMap.clear();
  await photo.saveSamplePhoto('s1', '26T888_-1.jpg', fakeJpeg(100, 1));
  await photo.saveSamplePhoto('s2', '26T888_-2.jpg', fakeJpeg(110, 2));
  await photo.saveSamplePhoto('s3', '26T888_-1.jpg', fakeJpeg(120, 3));

  const got = await photo.getSamplePhotos(['s3', 'missing-id', 's1']);
  check('按传入顺序返回且忽略缺失 id', got.map((g) => g.id), ['s3', 's1']);
  check('entry.name 与存储一致', got.map((g) => g.entry.name), ['26T888_-1.jpg', '26T888_-1.jpg']);
  check('空数组直接返回空', await photo.getSamplePhotos([]), []);

  console.log('--- dedupePhotoFileNames（纯函数） ---');
  check(
    '3 个同名 + 1 个不同名 → _2 后缀',
    px.dedupePhotoFileNames(['26T888_-1.jpg', '26T888_-2.jpg', '26T888_-1.jpg', '26T888_-3.jpg']),
    ['26T888_-1.jpg', '26T888_-2.jpg', '26T888_-1_2.jpg', '26T888_-3.jpg'],
  );
  check(
    '3 个同名 → _2/_3（规格样例）',
    px.dedupePhotoFileNames(['a.jpg', 'a.jpg', 'a.jpg']),
    ['a.jpg', 'a_2.jpg', 'a_3.jpg'],
  );
  check('无扩展名直接拼后缀', px.dedupePhotoFileNames(['x', 'x']), ['x', 'x_2']);
  check('唯一名字原样保留', px.dedupePhotoFileNames(['b.jpg', 'c.jpg']), ['b.jpg', 'c.jpg']);

  console.log('--- sanitizePhotoName（导出侧清洗，纯函数） ---');
  check('脏名 26T/1:*.jpg → 26T_1.jpg', photo.sanitizePhotoName('26T/1:*.jpg'), '26T_1.jpg');
  check('stem 全非法 → 回退 photo.jpg', photo.sanitizePhotoName('*.jpg'), 'photo.jpg');
  check('多段非法字符折叠去尾', photo.sanitizePhotoName('  a\\b?c<d>.jpg  '), 'a_b_c_d.jpg');
  check('多点文件名只取最后扩展', photo.sanitizePhotoName('26T_1.v2.jpg'), '26T_1.v2.jpg');
  check('photoFileName 与 sanitizePhotoName 同规则集',
    photo.photoFileName('26T/1', '-1'), '26T_1_-1.jpg');

  console.log('--- exportSamplePhotos：0 张照片 / 空选择 ---');
  storeMap.clear();
  const rec1 = mkRecord('r1', 'ZK1', [mkSample('s1', '-1'), mkSample('s2', '-2')]);
  const rec2 = mkRecord('r2', 'ZK2', [mkSample('s3', '-1')]);
  const rec0 = mkRecord('r0', 'ZK3', [mkSample('s4', '-9')]);

  const noSel = await px.exportSamplePhotos([]);
  check('空选择拒绝', noSel, { success: false, message: '没有选择要导出的孔' });

  nativeFlag = false;
  const noneRes = await px.exportSamplePhotos([rec0]);
  check('所选孔没有留档照片 → 失败提示', noneRes, {
    success: false,
    message: '所选孔没有留档照片',
  });

  console.log('--- Web zip 路径（无 Web Share，直接下载） ---');
  // 重新种 3 张照片（含同名冲突：s1 与 s3 同名 26T888_-1.jpg）
  storeMap.clear();
  await photo.saveSamplePhoto('s1', '26T888_-1.jpg', fakeJpeg(100, 1));
  await photo.saveSamplePhoto('s2', '26T888_-2.jpg', fakeJpeg(110, 2));
  await photo.saveSamplePhoto('s3', '26T888_-1.jpg', fakeJpeg(120, 3));

  downloadClicks = [];
  objectUrlBlobs = [];
  nativeShareLog = [];
  const zipRes = await px.exportSamplePhotos([rec1, rec2]);
  checkTrue('zip 导出成功', zipRes.success, zipRes.message);
  check('成功提示（zip 下载 + 文件名保留口径）', zipRes.message,
    '已打包 3 张照片为 zip 下载（文件名保留 工程号_土号）');
  check('a[download] 触发 1 次', downloadClicks.length, 1);
  check('下载文件名（张数 + 当天日期）', downloadClicks[0]?.download, `土样照片_3张_${today}.zip`);
  const zipBlob = objectUrlBlobs[0];
  checkTrue('下载 Blob 是 zip 类型', zipBlob && zipBlob.type === 'application/zip', zipBlob && String(zipBlob.type));
  // 解包校验：zip 条目名（去重后）与字节数与源照片一一对应
  const unzipped = unzipSync(new Uint8Array(await zipBlob.arrayBuffer()));
  check('zip 条目名（含去重 _2）', Object.keys(unzipped).sort(),
    ['26T888_-1.jpg', '26T888_-1_2.jpg', '26T888_-2.jpg']);
  check('zip 条目字节数', ['26T888_-1.jpg', '26T888_-1_2.jpg', '26T888_-2.jpg'].map((n) => unzipped[n].length),
    [100, 120, 110]);
  check('Web 端全程无 Share 调用', nativeShareLog.length, 0);
  check('Web 端无 Filesystem 调用', fsLog.length, 0);
  zipRes0Bytes = zipBlob.size; // 供原生分支「writeFile 字节数与 zip 一致」断言

  console.log('--- 导出侧清洗防线（脏名绕过 photoFileName 直塞库） ---');
  // 追加一条脏名照片（不清库：后续原生分支仍用 s1/s2/s3；recD 只读 d1）
  await photo.saveSamplePhoto('d1', '26T/1:*.jpg', fakeJpeg(140, 7));
  const recD = mkRecord('rd', 'ZK9', [mkSample('d1', '-x')]);
  downloadClicks = [];
  objectUrlBlobs = [];
  nativeFlag = false;
  const dirtyRes = await px.exportSamplePhotos([recD]);
  checkTrue('脏名导出仍成功', dirtyRes.success, dirtyRes.message);
  check('脏名导出提示', dirtyRes.message, '已打包 1 张照片为 zip 下载（文件名保留 工程号_土号）');
  check('脏名导出下载文件名', downloadClicks[0]?.download, `土样照片_1张_${today}.zip`);
  const dirtyZip = objectUrlBlobs[0];
  const dirtyEntries = Object.keys(unzipSync(new Uint8Array(await dirtyZip.arrayBuffer())));
  check('zip 条目名被清洗（26T/1:*.jpg → 26T_1.jpg）', dirtyEntries, ['26T_1.jpg']);
  checkTrue('条目名不含非法字符 [\\/:*?"<>|]',
    dirtyEntries.every((n) => !/[\\/:*?"<>|]/.test(n)), dirtyEntries.join(','));

  console.log('--- 原生分支（Capacitor：zip 写文档目录 + 分享文件） ---');
  nativeFlag = true;
  nativeShareBehavior = 'ok';
  fsLog = [];
  nativeShareLog = [];
  downloadClicks = [];
  objectUrlBlobs = [];
  const natRes = await px.exportSamplePhotos([rec1, rec2]);
  check('原生端 success=true', natRes.success, true);
  check('原生端成功提示', natRes.message, `已通过系统分享发送 zip：土样照片_3张_${today}.zip`);
  check('先 mkdir 后 writeFile（共 2 次文件操作）', fsLog.length, 2);
  check('mkdir 目标目录', fsLog[0], { op: 'mkdir', path: 'kaitu_photos', directory: DirectoryEnum.Documents });
  check('writeFile 写的是 zip 文件', fsLog[1]?.path, `kaitu_photos/土样照片_3张_${today}.zip`);
  check('writeFile 写进 Documents', fsLog[1]?.directory, DirectoryEnum.Documents);
  checkTrue('writeFile 字节数与 zip Blob 一致', fsLog[1]?.bytes === zipRes0Bytes, `${fsLog[1]?.bytes}`);
  check('Share.share 调用 1 次且带 1 个 zip uri', (nativeShareLog[0]?.files ?? []).length, 1);
  check('分享 uri 指向写入的 zip', nativeShareLog[0]?.files?.[0], `file:///Documents/kaitu_photos/土样照片_3张_${today}.zip`);
  check('原生分支不触发浏览器下载', downloadClicks.length, 0);

  console.log('--- 原生端分享失败 → 仍视为已保存 ---');
  nativeShareBehavior = 'throw';
  fsLog = [];
  nativeShareLog = [];
  const natFail = await px.exportSamplePhotos([rec1, rec2]);
  check('分享失败不误报（zip 已保存）', { success: natFail.success, message: natFail.message }, {
    success: true,
    message: `zip 已保存到文档目录/kaitu_photos：土样照片_3张_${today}.zip`,
  });
  check('失败路径 zip 仍写入 1 个文件', fsLog.filter((c) => c.op === 'writeFile').length, 1);

  console.log('--- 原生端写文件失败 → 明确报错 ---');
  capFs.Filesystem.writeFile = async () => {
    throw new Error('disk full');
  };
  const natWriteFail = await px.exportSamplePhotos([rec1, rec2]);
  checkTrue('写文件失败给出可理解错误',
    natWriteFail.success === false && /zip 写入本机失败/.test(natWriteFail.message), natWriteFail.message);
  // 还原桩（避免影响后续用例——本文件已到末尾，仅为整洁）
  capFs.Filesystem.writeFile = async (opts) => {
    fsLog.push({ op: 'writeFile', path: opts.path, directory: opts.directory, bytes: Buffer.from(opts.data, 'base64').length });
    return { uri: 'file:///Documents/' + opts.path };
  };

  console.log(`\nphotoExport 测试：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
