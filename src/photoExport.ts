/**
 * 土样照片导出：把所选孔的全部留档照片打包为 zip 交付。
 *
 * 2026-11-04 用户裁定「直接用ZIP吧」（替代最初的 Web Share 方案）：
 * 微信保存单张图片会重命名，而 zip 内文件名 100% 保留「工程号_土号」，
 * 且微信以文件形式转发 zip 时文件名也能保住。
 *
 * 交付策略：
 * - Web/PWA：fflate 打包 → 现有 `a[download]` 浏览器下载
 *   `土样照片_<N>张_<当天>.zip`；
 * - 原生端（Capacitor）：zip 写入 Directory.Documents/kaitu_photos/ 后调
 *   @capacitor/share 以文件形式分享（文件名保留）；分享取消/失败都视为
 *   「zip 已保存到文档目录/kaitu_photos」。
 *
 * 文件名沿用留档时的「工程号_土号.jpg」；不同孔同工程号同土号会撞名，
 * 用 {@link dedupePhotoFileNames} 加 _2/_3 后缀去重（保持 .jpg 扩展）。
 */
import type { SoilRecord } from './types';
import { getSamplePhotos, sanitizePhotoName, type SamplePhotoWithId } from './photoStore';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { zipSync } from 'fflate';
import type { ExportResult } from './xlsxExport';

/** zip MIME */
const ZIP_MIME = 'application/zip';
/** 原生端照片写入的文档目录子目录（zip 与散图共用，目录名保持不变） */
const PHOTO_DIR = 'kaitu_photos';

/**
 * 纯函数：照片文件名去重。同名（不同孔同工程号同土号撞名）按出现顺序
 * 加后缀 _2、_3…（保持扩展名）；首次出现的名字原样保留。
 * 纯函数便于单测；无扩展名时后缀直接拼在名字后。
 */
export function dedupePhotoFileNames(names: string[]): string[] {
  const used = new Map<string, number>();
  return names.map((name) => {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return count === 1 ? name : `${stem}_${count}${ext}`;
  });
}

/** 当天日期（本地时区 YYYY-MM-DD），zip 文件名用（与 docxExport 的 localDateStr 同式） */
function localDateStr(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** zip 文件名：`土样照片_<N>张_<当天日期>.zip` */
export function photoZipFileName(count: number, today?: string): string {
  return `土样照片_${count}张_${today || localDateStr()}.zip`;
}

/** Uint8Array → base64（原生端写文件用，照抄 docxExport） */
function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}

/** Web 端浏览器下载（与 xlsxExport / docxExport 的 a[download] 写法一致） */
function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 打包照片 zip：条目名用去重后的「工程号_土号.jpg」，字节内容与留档照片逐字节一致。
 * 单独拆出便于单测/原生端复用。
 */
async function buildPhotosZip(
  photos: SamplePhotoWithId[],
  names: string[],
): Promise<Blob> {
  const entries: Record<string, Uint8Array> = {};
  for (let i = 0; i < photos.length; i++) {
    entries[names[i]] = new Uint8Array(await photos[i].entry.blob.arrayBuffer());
  }
  const zipped = zipSync(entries, { level: 6 });
  return new Blob([zipped as BlobPart], { type: ZIP_MIME });
}

/** 原生端：zip 写入 Documents/kaitu_photos/ 后以文件形式调系统分享 */
async function deliverZipNative(blob: Blob, fileName: string): Promise<ExportResult> {
  let uri = '';
  try {
    // 目录先建（recursive）；个别平台对「已存在」仍报错，忽略即可
    try {
      await Filesystem.mkdir({ path: PHOTO_DIR, directory: Directory.Documents, recursive: true });
    } catch {
      // 已存在 → 继续写文件
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await Filesystem.writeFile({
      path: `${PHOTO_DIR}/${fileName}`,
      data: uint8ToBase64(bytes),
      directory: Directory.Documents,
    });
    uri = res.uri;
  } catch (e: any) {
    return { success: false, message: 'zip 写入本机失败：' + (e?.message ?? String(e)) };
  }
  try {
    await Share.share({ title: '土样照片', text: `土样照片 ${fileName}`, files: [uri] });
    return { success: true, message: `已通过系统分享发送 zip：${fileName}`, path: uri };
  } catch {
    // 用户取消分享（或无可用分享目标）不代表导出失败：zip 已经在文档目录里
    return { success: true, message: `zip 已保存到文档目录/${PHOTO_DIR}：${fileName}`, path: uri };
  }
}

/**
 * 导出所选孔的全部留档照片（打包 zip）：
 * - 0 张 → { success:false, message:'所选孔没有留档照片' }；
 * - 文件名按出现顺序去重（同名加 _2/_3 后缀）；
 * - 原生端 zip 写 Documents/kaitu_photos/ 后系统分享；Web 端直接浏览器下载。
 */
export async function exportSamplePhotos(records: SoilRecord[]): Promise<ExportResult> {
  if (!records || records.length === 0) {
    return { success: false, message: '没有选择要导出的孔' };
  }
  try {
    // 收集所有土样 id（按记录 → 土样顺序，保证去重后缀稳定可预期）
    const sampleIds = records.flatMap((r) => (r.samples ?? []).map((s) => s.id));
    const photos = await getSamplePhotos(sampleIds);
    if (photos.length === 0) {
      return { success: false, message: '所选孔没有留档照片' };
    }
    // 纵深防御（2026-11-04 QA 缺口）：UI 唯一保存路径（SamplePhotoButton →
    // photoFileName）已清洗，但绕过 UI 直塞库的脏名（如 26T/1:*.jpg）在导出侧
    // 再清洗一次——zip 条目名含 / : * 等会在 Windows 解压失败。
    const names = dedupePhotoFileNames(photos.map((p) => sanitizePhotoName(p.entry.name)));
    const fileName = photoZipFileName(photos.length);
    const blob = await buildPhotosZip(photos, names);
    if (Capacitor.isNativePlatform()) {
      return await deliverZipNative(blob, fileName);
    }
    downloadBlob(blob, fileName);
    return {
      success: true,
      message: `已打包 ${photos.length} 张照片为 zip 下载（文件名保留 工程号_土号）`,
    };
  } catch (e: any) {
    return { success: false, message: '照片导出失败：' + (e?.message ?? String(e)) };
  }
}
