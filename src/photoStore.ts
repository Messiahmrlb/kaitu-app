/**
 * 土样照片留档存储层（IndexedDB）
 *
 * 设计要点：
 * - 一条土样只保留一张照片，key 固定为 SoilSample.id（稳定键）：
 *   土号改名、工程编号改动都不会让照片「失联」。
 * - 值里同时存一份文件名，方便查看/核对：命名为「工程号_土号.jpg」，
 *   工程号为空时只留土号（用户口径：没有工程号就留空）。
 * - 本模块只依赖浏览器标准 API，不引入任何新依赖；压缩失败/存储不可用都抛明确错误，
 *   由调用方（SampleDialog / App）降级提示，绝不静默失败或拖垮整个 App。
 */

/** 一条土样照片记录 */
export interface PhotoEntry {
  /** 展示用文件名：工程号_土号.jpg（无工程号时仅土号.jpg） */
  name: string;
  /** 压缩后的 JPEG 二进制 */
  blob: Blob;
  /** 写入时间（毫秒时间戳） */
  createdAt: number;
}

const DB_NAME = 'kaitu_photos_v1';
const DB_VERSION = 1;
const STORE_NAME = 'photos';

/** 文件名非法字符：Windows / Android / iOS 通用规避（路径分隔符、保留字符） */
const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/g;

/** 压缩参数：最大边 1600px、JPEG 质量 0.82（清晰度与占用空间的平衡点） */
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.82;

let dbPromise: Promise<IDBDatabase> | null = null;

/** 文件名 stem 清洗：非法字符替换为下划线、连续下划线折叠、两端下划线去掉 */
function cleanNameStem(stem: string): string {
  return stem.replace(ILLEGAL_NAME_CHARS, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * 清洗一条完整照片文件名（导出侧防线，2026-11-04 QA 缺口修复）：
 * 去非法字符（Windows/Android/iOS 通用规避集）、折叠下划线、去首尾下划线；
 * 清洗后 stem 为空时回退 photo；扩展名原样保留（清洗只作用于不含扩展名的 stem）。
 * 保存路径（photoFileName）与导出路径（photoExport 打包前）共用同一实现，
 * 避免「保存时清洗了、导出时又出现脏名」的两份口径。
 */
export function sanitizePhotoName(name: string): string {
  const raw = String(name ?? '').trim();
  const dot = raw.lastIndexOf('.');
  const stem = dot > 0 ? raw.slice(0, dot) : raw;
  const ext = dot > 0 ? raw.slice(dot) : '';
  return `${cleanNameStem(stem) || 'photo'}${ext}`;
}

/**
 * 生成照片文件名：工程号_土号.jpg；工程号为空则只有土号.jpg。
 * 纯函数，便于单测。逐段 trim 后经 {@link cleanNameStem} 清洗（与
 * {@link sanitizePhotoName} 同一规则集）；全部为空时回退 photo.jpg。
 */
export function photoFileName(projectCode: string, soilNumber: string): string {
  const code = cleanNameStem((projectCode ?? '').trim());
  const soil = cleanNameStem((soilNumber ?? '').trim());
  const stem = [code, soil].filter((part) => part.length > 0).join('_');
  return `${stem || 'photo'}.jpg`;
}

/** 真正执行 open，独立于缓存变量便于失败时重置 */
function createDb(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存照片'));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e: any) {
      reject(new Error('无法打开照片存储：' + (e?.message ?? String(e))));
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // 页面被其他标签页升级时主动断开，下次调用重新 open，避免卡在旧连接上
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('打开照片存储失败'));
    request.onblocked = () => reject(new Error('照片存储被其他页面占用，请关闭其他页面后重试'));
  });
}

/** 幂等打开数据库：并发调用共用同一个 Promise，失败后允许重试 */
export function openPhotoDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = createDb().catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

/** 把 IDBRequest 包装成 Promise */
function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('照片存储读取失败'));
  });
}

/** 等待事务完成（写操作必须等 commit，否则可能丢数据） */
function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('照片存储写入失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('照片存储写入被中止'));
  });
}

/** 保存/覆盖一条土样的照片（一条土样只允许一张，再拍直接 put 覆盖） */
export async function saveSamplePhoto(
  sampleId: string,
  name: string,
  blob: Blob,
): Promise<void> {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(STORE_NAME).put({ name, blob, createdAt: Date.now() } satisfies PhotoEntry, sampleId);
  await done;
}

/** 读取一条土样的照片；没有关联照片时返回 null */
export async function getSamplePhoto(sampleId: string): Promise<PhotoEntry | null> {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const request = tx.objectStore(STORE_NAME).get(sampleId) as IDBRequest<PhotoEntry | undefined>;
  const [entry] = await Promise.all([requestResult(request), transactionDone(tx)]);
  return entry ?? null;
}

/** 一条土样照片及其所属土样 id（批量读取结果项） */
export interface SamplePhotoWithId {
  /** 土样 id（即照片存储 key） */
  id: string;
  /** 照片内容（存在时才有此项） */
  entry: PhotoEntry;
}

/**
 * 在一个只读事务里按 sampleIds 批量读取照片（照片导出用）。
 * - 不存在照片的 id 直接忽略（孤儿 id / 未拍照土样都不报错）；
 * - 结果按传入顺序返回，便于调用方做同名文件去重；
 * - 单事务批量 get：几十上百张照片也只有一次索引库往返。
 */
export async function getSamplePhotos(
  sampleIds: string[],
): Promise<SamplePhotoWithId[]> {
  const ids = Array.from(new Set(sampleIds.filter((id) => !!id)));
  if (ids.length === 0) return [];
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const store = tx.objectStore(STORE_NAME);
  const requests = ids.map(
    (id) => ({ id, request: store.get(id) as IDBRequest<PhotoEntry | undefined> }),
  );
  const [results] = await Promise.all([
    Promise.all(requests.map(({ request }) => requestResult(request))),
    transactionDone(tx),
  ]);
  const out: SamplePhotoWithId[] = [];
  for (let i = 0; i < ids.length; i++) {
    const entry = results[i];
    if (entry) out.push({ id: ids[i], entry });
  }
  return out;
}

/** 删除一条土样的照片 */
export async function deleteSamplePhoto(sampleId: string): Promise<void> {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(STORE_NAME).delete(sampleId);
  await done;
}

/** 在一个事务里批量删除多条土样的照片（空数组直接跳过，避免无效事务） */
export async function deleteSamplePhotos(sampleIds: string[]): Promise<void> {
  const ids = Array.from(new Set(sampleIds.filter((id) => !!id)));
  if (ids.length === 0) return;
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const done = transactionDone(tx);
  const store = tx.objectStore(STORE_NAME);
  ids.forEach((id) => store.delete(id));
  await done;
}

/** 列出所有已存照片的土样 id（删除确认框统计照片数用） */
export async function listSamplePhotoIds(): Promise<string[]> {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const request = tx.objectStore(STORE_NAME).getAllKeys();
  const [keys] = await Promise.all([requestResult(request), transactionDone(tx)]);
  return keys.map(String);
}

/**
 * canvas 压缩照片：最长边不超过 1600px（等比缩放，短边不放大），输出 image/jpeg。
 * 优先用 createImageBitmap，失败时回退 Image + objectURL；两条路都失败时抛明确错误。
 */
export async function compressPhoto(file: File | Blob): Promise<Blob> {
  if (!file || file.size === 0) {
    throw new Error('照片内容为空，无法保存');
  }
  if (typeof document === 'undefined') {
    throw new Error('当前环境无法处理照片');
  }

  let source: ImageBitmap | HTMLImageElement | null = null;
  let objectUrl = '';
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        source = await createImageBitmap(file);
      } catch {
        source = null; // 某些浏览器对 HEIC/EXIF 支持不好，走 Image 回退
      }
    }

    if (!source) {
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('当前浏览器无法读取照片');
      }
      objectUrl = URL.createObjectURL(file);
      source = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('照片格式无法识别，请换一张图片'));
        img.src = objectUrl;
      });
    }

    const rawWidth = (source as HTMLImageElement).naturalWidth || source.width;
    const rawHeight = (source as HTMLImageElement).naturalHeight || source.height;
    if (!rawWidth || !rawHeight) {
      throw new Error('照片尺寸无效，无法压缩');
    }

    const scale = Math.min(1, MAX_EDGE / Math.max(rawWidth, rawHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(rawWidth * scale));
    canvas.height = Math.max(1, Math.round(rawHeight * scale));

    // 关键修复：必须把源图真正绘制到画布上。空 canvas 直接 toBlob 会得到全黑 JPEG，
    // 这正是「留档流程正常但查看全是黑图」的根因。
    // source 可能是 ImageBitmap 或 Image 回退对象，两者都是合法的 drawImage 源。
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('无法创建画布上下文');
    }
    try {
      ctx.drawImage(source as CanvasImageSource, 0, 0, canvas.width, canvas.height);
    } catch (e: any) {
      throw new Error('绘制照片到画布失败：' + (e?.message ?? String(e)));
    }

    // 轻量「绘制成功」校验：确认画布上下文可正常读回像素。
    // 不对像素颜色做断言——极暗照片本就接近全黑，不能误判为失败；
    // 真正的「非黑」由端到端像素探针验证（qa_harness/_emit/probe_photo_pixels.mjs）。
    try {
      ctx.getImageData(0, 0, 1, 1);
    } catch {
      // 读回失败（如画布被污染/上下文异常）不在此处阻断，仍交给 toBlob 结果兜底判定。
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('照片压缩失败，请换一张图片重试'));
        },
        'image/jpeg',
        JPEG_QUALITY,
      );
    });

    if (typeof (source as ImageBitmap).close === 'function') {
      (source as ImageBitmap).close();
      source = null;
    }
    return blob;
  } catch (e: any) {
    throw new Error('照片压缩失败：' + (e?.message ?? String(e)));
  } finally {
    if (source && typeof (source as ImageBitmap).close === 'function') {
      (source as ImageBitmap).close();
    }
    if (objectUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
