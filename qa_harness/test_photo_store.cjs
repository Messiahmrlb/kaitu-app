/**
 * 土样照片留档单元测试
 *
 * 用 esbuild 把 src/photoStore.ts 打成 CJS，再用轻量 IndexedDB / canvas 桩验证：
 * 1) photoFileName 纯函数的命名规则（含无工程号、特殊字符、中文、超长）；
 * 2) save/get/delete/deleteMany/list 的调用序列与数据正确性；
 * 3) compressPhoto 的等比缩放、质量参数、错误抛出（图片处理部分用桩）。
 *
 * 用法: node qa_harness/test_photo_store.cjs
 */
const { execSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const bundlePath = path.join(__dirname, '_emit', 'photoStore.cjs');
execSync(
  `npx esbuild "${path.join(root, 'src', 'photoStore.ts')}" --bundle --platform=node --format=cjs --target=node18 --outfile="${bundlePath}"`,
  { cwd: root, stdio: 'pipe' },
);

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    pass += 1;
    console.log(`  ok  ${name}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}
function checkTrue(name, actual) {
  check(name, !!actual, true);
}

// ---------------- IndexedDB 桩 ----------------
const calls = [];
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
    calls.push(`put:${key}:${value.name}`);
    storeMap.set(key, value);
    const req = new FakeRequest(key);
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
  get(key) {
    calls.push(`get:${key}`);
    const req = new FakeRequest(storeMap.get(key));
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
  delete(key) {
    calls.push(`delete:${key}`);
    storeMap.delete(key);
    const req = new FakeRequest(undefined);
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
  getAllKeys() {
    calls.push('getAllKeys');
    const req = new FakeRequest([...storeMap.keys()]);
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  }
}

class FakeTx {
  constructor(mode) {
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    calls.push(`tx:${mode}`);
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
  createObjectStore(name) {
    calls.push(`createObjectStore:${name}`);
  },
  transaction(_name, mode) {
    return new FakeTx(mode);
  },
  close() {
    calls.push('close');
  },
};

global.indexedDB = {
  open(name, version) {
    calls.push(`open:${name}:${version}`);
    const req = new FakeRequest(fakeDb);
    queueMicrotask(() => {
      if (req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  },
};

const photo = require(bundlePath);

async function main() {
  console.log('--- photoFileName ---');
  check('有工程号+土号', photo.photoFileName('26T123', '-1'), '26T123_-1.jpg');
  check('工程号空白 -> 仅土号', photo.photoFileName('   ', '-2'), '-2.jpg');
  check('都为空 -> photo.jpg', photo.photoFileName('', ''), 'photo.jpg');
  check(
    '路径/保留字符替换',
    photo.photoFileName('EX26/T:1', 'ZK1\\R*2'),
    'EX26_T_1_ZK1_R_2.jpg',
  );
  check('连续下划线折叠', photo.photoFileName('A??B', '土-1'), 'A_B_土-1.jpg');
  check('两端空白 trim', photo.photoFileName(' 26T123 ', ' 3 '), '26T123_3.jpg');
  check('中文+尖括号引号', photo.photoFileName('工程<1>|"x"', '土号?'), '工程_1_x_土号.jpg');
  check('纯中文', photo.photoFileName('工程甲', '土-3'), '工程甲_土-3.jpg');
  const longCode = 'P'.repeat(200);
  const longSoil = 'S'.repeat(200);
  check('超长输入不崩', photo.photoFileName(longCode, longSoil), `${longCode}_${longSoil}.jpg`);

  console.log('--- IndexedDB save/get/delete ---');
  const f = photo.openPhotoDb();
  const f2 = photo.openPhotoDb();
  check('open 幂等（同一 Promise）', f === f2, true);
  await f;
  check('建库/建 store 一次', calls.filter((c) => c === 'open:kaitu_photos_v1:1').length, 1);
  check('onupgradeneeded 建 photos', calls.includes('createObjectStore:photos'), true);

  const blob = new Blob(['photo'], { type: 'image/jpeg' });
  await photo.saveSamplePhoto('s1', '26T123_-1.jpg', blob);
  check('put 调用含 key 与文件名', calls.includes('put:s1:26T123_-1.jpg'), true);
  check('保存后事务提交', calls.includes('tx:readwrite'), true);

  await photo.saveSamplePhoto('s2', '-2.jpg', blob);
  const entry = await photo.getSamplePhoto('s1');
  check('get name', entry && entry.name, '26T123_-1.jpg');
  check('get blob', entry && entry.blob === blob, true);
  check('get createdAt 为数字', typeof (entry && entry.createdAt), 'number');

  const ids = await photo.listSamplePhotoIds();
  check('getAllKeys 列表', ids.sort(), ['s1', 's2']);

  await photo.deleteSamplePhotos(['s1', 's2', 's1']);
  check('批量删去重', calls.filter((c) => c === 'delete:s1').length, 1);
  check('批量删两条', calls.includes('delete:s2'), true);
  check('批量删后 get 为 null', await photo.getSamplePhoto('s1'), null);

  await photo.saveSamplePhoto('s3', 'single.jpg', blob);
  await photo.deleteSamplePhoto('s3');
  check('单条删除调用', calls.includes('delete:s3'), true);
  check('单条删后 get 为 null', await photo.getSamplePhoto('s3'), null);
  check('批量空数组不报错', await photo.deleteSamplePhotos([]), undefined);

  console.log('--- compressPhoto（canvas 桩） ---');
  let canvasLog = null;
  let drawImageLog = null;
  let bitmapWidth = 3200;
  let bitmapHeight = 1500;
  let failBitmap = false;
  global.createImageBitmap = async () => {
    if (failBitmap) throw new Error('bitmap unavailable');
    return {
      width: bitmapWidth,
      height: bitmapHeight,
      close() {},
    };
  };
  global.document = {
    createElement(tag) {
      if (tag !== 'canvas') throw new Error('unexpected element ' + tag);
      return {
        width: 0,
        height: 0,
        getContext(kind) {
          if (kind !== '2d') throw new Error('unexpected context ' + kind);
          return {
            // 记录 drawImage 调用：这是「空画布静默转黑」Bug 的直接回归断言点
            drawImage(src, dx, dy, dw, dh) {
              drawImageLog = { dx, dy, dw, dh, srcWidth: src.width, srcHeight: src.height };
            },
            // 轻量读回校验：返回非全透明像素，模拟「绘制成功」
            getImageData() {
              return { data: new Uint8ClampedArray([220, 30, 30, 255]) };
            },
          };
        },
        toBlob(cb, type, quality) {
          canvasLog = { width: this.width, height: this.height, type, quality };
          cb(new Blob(['compressed'], { type: 'image/jpeg' }));
        },
      };
    },
  };

  const compressed = await photo.compressPhoto(blob);
  check('压缩后 mime', compressed.type, 'image/jpeg');
  check('最大边缩到 1600', [canvasLog.width, canvasLog.height], [1600, 750]);
  check('输出 quality', canvasLog.quality, 0.82);
  // 核心回归断言：修复前从不调用 drawImage → 空 canvas 直接 toBlob 得到全黑 JPEG
  check(
    'drawImage 把源图绘制到目标画布',
    drawImageLog && {
      dx: drawImageLog.dx, dy: drawImageLog.dy, dw: drawImageLog.dw, dh: drawImageLog.dh,
      srcWidth: drawImageLog.srcWidth, srcHeight: drawImageLog.srcHeight,
    },
    { dx: 0, dy: 0, dw: 1600, dh: 750, srcWidth: 3200, srcHeight: 1500 },
  );

  bitmapWidth = 400;
  bitmapHeight = 300;
  await photo.compressPhoto(blob);
  check('短边不放大', [canvasLog.width, canvasLog.height], [400, 300]);
  check('短边不放大时 drawImage 尺寸一致', { dw: drawImageLog?.dw, dh: drawImageLog?.dh }, { dw: 400, dh: 300 });

  bitmapWidth = 3200;
  bitmapHeight = 1500;
  failBitmap = true;
  global.URL = {
    createObjectURL: () => 'blob:stub',
    revokeObjectURL() {},
  };
  global.Image = class {
    set src(_v) {
      if (this.onerror) this.onerror(new Error('unsupported'));
    }
  };
  let errored = false;
  try {
    await photo.compressPhoto(blob);
  } catch (e) {
    errored = /照片压缩失败/.test(e.message);
  }
  check('压缩失败抛可理解错误', errored, true);

  let emptyErrored = false;
  try {
    await photo.compressPhoto(new Blob([]));
  } catch (e) {
    emptyErrored = /照片内容为空/.test(e.message);
  }
  check('空照片抛错', emptyErrored, true);

  // Image 回退成功路径：也必须真正 drawImage（两条解码路径都覆盖）
  // failBitmap 保持 true，令 createImageBitmap 抛错，强制走 Image + objectURL 回退
  drawImageLog = null;
  global.Image = class {
    constructor() {
      this.naturalWidth = 1800;
      this.naturalHeight = 900;
      this.width = 1800;
      this.height = 900;
    }
    set src(_v) {
      queueMicrotask(() => this.onload && this.onload());
    }
  };
  const fallbackCompressed = await photo.compressPhoto(blob);
  check('Image 回退路径压缩成功', fallbackCompressed.type === 'image/jpeg', true);
  check(
    'Image 回退路径同样调用 drawImage',
    drawImageLog && { dw: drawImageLog.dw, dh: drawImageLog.dh, srcWidth: drawImageLog.srcWidth, srcHeight: drawImageLog.srcHeight },
    { dw: 1600, dh: 800, srcWidth: 1800, srcHeight: 900 },
  );

  console.log(`\nphotoStore 测试：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
