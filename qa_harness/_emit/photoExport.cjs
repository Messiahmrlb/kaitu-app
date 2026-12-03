"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/photoExport.ts
var photoExport_exports = {};
__export(photoExport_exports, {
  dedupePhotoFileNames: () => dedupePhotoFileNames,
  exportSamplePhotos: () => exportSamplePhotos,
  photoZipFileName: () => photoZipFileName
});
module.exports = __toCommonJS(photoExport_exports);

// src/photoStore.ts
var DB_NAME = "kaitu_photos_v1";
var DB_VERSION = 1;
var STORE_NAME = "photos";
var ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/g;
var dbPromise = null;
function cleanNameStem(stem) {
  return stem.replace(ILLEGAL_NAME_CHARS, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
}
function sanitizePhotoName(name) {
  const raw = String(name ?? "").trim();
  const dot = raw.lastIndexOf(".");
  const stem = dot > 0 ? raw.slice(0, dot) : raw;
  const ext = dot > 0 ? raw.slice(dot) : "";
  return `${cleanNameStem(stem) || "photo"}${ext}`;
}
function createDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("\u5F53\u524D\u6D4F\u89C8\u5668\u4E0D\u652F\u6301 IndexedDB\uFF0C\u65E0\u6CD5\u4FDD\u5B58\u7167\u7247"));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(new Error("\u65E0\u6CD5\u6253\u5F00\u7167\u7247\u5B58\u50A8\uFF1A" + (e?.message ?? String(e))));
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
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("\u6253\u5F00\u7167\u7247\u5B58\u50A8\u5931\u8D25"));
    request.onblocked = () => reject(new Error("\u7167\u7247\u5B58\u50A8\u88AB\u5176\u4ED6\u9875\u9762\u5360\u7528\uFF0C\u8BF7\u5173\u95ED\u5176\u4ED6\u9875\u9762\u540E\u91CD\u8BD5"));
  });
}
function openPhotoDb() {
  if (!dbPromise) {
    dbPromise = createDb().catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}
function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("\u7167\u7247\u5B58\u50A8\u8BFB\u53D6\u5931\u8D25"));
  });
}
function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("\u7167\u7247\u5B58\u50A8\u5199\u5165\u5931\u8D25"));
    transaction.onabort = () => reject(transaction.error ?? new Error("\u7167\u7247\u5B58\u50A8\u5199\u5165\u88AB\u4E2D\u6B62"));
  });
}
async function getSamplePhotos(sampleIds) {
  const ids = Array.from(new Set(sampleIds.filter((id) => !!id)));
  if (ids.length === 0) return [];
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, "readonly");
  const store = tx.objectStore(STORE_NAME);
  const requests = ids.map(
    (id) => ({ id, request: store.get(id) })
  );
  const [results] = await Promise.all([
    Promise.all(requests.map(({ request }) => requestResult(request))),
    transactionDone(tx)
  ]);
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    const entry = results[i];
    if (entry) out.push({ id: ids[i], entry });
  }
  return out;
}

// src/photoExport.ts
var import_core = require("@capacitor/core");
var import_filesystem = require("@capacitor/filesystem");
var import_share = require("@capacitor/share");
var import_fflate = require("fflate");
var ZIP_MIME = "application/zip";
var PHOTO_DIR = "kaitu_photos";
function dedupePhotoFileNames(names) {
  const used = /* @__PURE__ */ new Map();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return count === 1 ? name : `${stem}_${count}${ext}`;
  });
}
function localDateStr(date = /* @__PURE__ */ new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function photoZipFileName(count, today) {
  return `\u571F\u6837\u7167\u7247_${count}\u5F20_${today || localDateStr()}.zip`;
}
function uint8ToBase64(bytes) {
  let binary = "";
  const chunk = 32768;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}
function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1e3);
}
async function buildPhotosZip(photos, names) {
  const entries = {};
  for (let i = 0; i < photos.length; i++) {
    entries[names[i]] = new Uint8Array(await photos[i].entry.blob.arrayBuffer());
  }
  const zipped = (0, import_fflate.zipSync)(entries, { level: 6 });
  return new Blob([zipped], { type: ZIP_MIME });
}
async function deliverZipNative(blob, fileName) {
  let uri = "";
  try {
    try {
      await import_filesystem.Filesystem.mkdir({ path: PHOTO_DIR, directory: import_filesystem.Directory.Documents, recursive: true });
    } catch {
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await import_filesystem.Filesystem.writeFile({
      path: `${PHOTO_DIR}/${fileName}`,
      data: uint8ToBase64(bytes),
      directory: import_filesystem.Directory.Documents
    });
    uri = res.uri;
  } catch (e) {
    return { success: false, message: "zip \u5199\u5165\u672C\u673A\u5931\u8D25\uFF1A" + (e?.message ?? String(e)) };
  }
  try {
    await import_share.Share.share({ title: "\u571F\u6837\u7167\u7247", text: `\u571F\u6837\u7167\u7247 ${fileName}`, files: [uri] });
    return { success: true, message: `\u5DF2\u901A\u8FC7\u7CFB\u7EDF\u5206\u4EAB\u53D1\u9001 zip\uFF1A${fileName}`, path: uri };
  } catch {
    return { success: true, message: `zip \u5DF2\u4FDD\u5B58\u5230\u6587\u6863\u76EE\u5F55/${PHOTO_DIR}\uFF1A${fileName}`, path: uri };
  }
}
async function exportSamplePhotos(records) {
  if (!records || records.length === 0) {
    return { success: false, message: "\u6CA1\u6709\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5B54" };
  }
  try {
    const sampleIds = records.flatMap((r) => (r.samples ?? []).map((s) => s.id));
    const photos = await getSamplePhotos(sampleIds);
    if (photos.length === 0) {
      return { success: false, message: "\u6240\u9009\u5B54\u6CA1\u6709\u7559\u6863\u7167\u7247" };
    }
    const names = dedupePhotoFileNames(photos.map((p) => sanitizePhotoName(p.entry.name)));
    const fileName = photoZipFileName(photos.length);
    const blob = await buildPhotosZip(photos, names);
    if (import_core.Capacitor.isNativePlatform()) {
      return await deliverZipNative(blob, fileName);
    }
    downloadBlob(blob, fileName);
    return {
      success: true,
      message: `\u5DF2\u6253\u5305 ${photos.length} \u5F20\u7167\u7247\u4E3A zip \u4E0B\u8F7D\uFF08\u6587\u4EF6\u540D\u4FDD\u7559 \u5DE5\u7A0B\u53F7_\u571F\u53F7\uFF09`
    };
  } catch (e) {
    return { success: false, message: "\u7167\u7247\u5BFC\u51FA\u5931\u8D25\uFF1A" + (e?.message ?? String(e)) };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  dedupePhotoFileNames,
  exportSamplePhotos,
  photoZipFileName
});
