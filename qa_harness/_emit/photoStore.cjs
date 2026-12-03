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

// src/photoStore.ts
var photoStore_exports = {};
__export(photoStore_exports, {
  compressPhoto: () => compressPhoto,
  deleteSamplePhoto: () => deleteSamplePhoto,
  deleteSamplePhotos: () => deleteSamplePhotos,
  getSamplePhoto: () => getSamplePhoto,
  getSamplePhotos: () => getSamplePhotos,
  listSamplePhotoIds: () => listSamplePhotoIds,
  openPhotoDb: () => openPhotoDb,
  photoFileName: () => photoFileName,
  sanitizePhotoName: () => sanitizePhotoName,
  saveSamplePhoto: () => saveSamplePhoto
});
module.exports = __toCommonJS(photoStore_exports);
var DB_NAME = "kaitu_photos_v1";
var DB_VERSION = 1;
var STORE_NAME = "photos";
var ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/g;
var MAX_EDGE = 1600;
var JPEG_QUALITY = 0.82;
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
function photoFileName(projectCode, soilNumber) {
  const code = cleanNameStem((projectCode ?? "").trim());
  const soil = cleanNameStem((soilNumber ?? "").trim());
  const stem = [code, soil].filter((part) => part.length > 0).join("_");
  return `${stem || "photo"}.jpg`;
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
async function saveSamplePhoto(sampleId, name, blob) {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const done = transactionDone(tx);
  tx.objectStore(STORE_NAME).put({ name, blob, createdAt: Date.now() }, sampleId);
  await done;
}
async function getSamplePhoto(sampleId) {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, "readonly");
  const request = tx.objectStore(STORE_NAME).get(sampleId);
  const [entry] = await Promise.all([requestResult(request), transactionDone(tx)]);
  return entry ?? null;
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
async function deleteSamplePhoto(sampleId) {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const done = transactionDone(tx);
  tx.objectStore(STORE_NAME).delete(sampleId);
  await done;
}
async function deleteSamplePhotos(sampleIds) {
  const ids = Array.from(new Set(sampleIds.filter((id) => !!id)));
  if (ids.length === 0) return;
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore(STORE_NAME);
  ids.forEach((id) => store.delete(id));
  await done;
}
async function listSamplePhotoIds() {
  const db = await openPhotoDb();
  const tx = db.transaction(STORE_NAME, "readonly");
  const request = tx.objectStore(STORE_NAME).getAllKeys();
  const [keys] = await Promise.all([requestResult(request), transactionDone(tx)]);
  return keys.map(String);
}
async function compressPhoto(file) {
  if (!file || file.size === 0) {
    throw new Error("\u7167\u7247\u5185\u5BB9\u4E3A\u7A7A\uFF0C\u65E0\u6CD5\u4FDD\u5B58");
  }
  if (typeof document === "undefined") {
    throw new Error("\u5F53\u524D\u73AF\u5883\u65E0\u6CD5\u5904\u7406\u7167\u7247");
  }
  let source = null;
  let objectUrl = "";
  try {
    if (typeof createImageBitmap === "function") {
      try {
        source = await createImageBitmap(file);
      } catch {
        source = null;
      }
    }
    if (!source) {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        throw new Error("\u5F53\u524D\u6D4F\u89C8\u5668\u65E0\u6CD5\u8BFB\u53D6\u7167\u7247");
      }
      objectUrl = URL.createObjectURL(file);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("\u7167\u7247\u683C\u5F0F\u65E0\u6CD5\u8BC6\u522B\uFF0C\u8BF7\u6362\u4E00\u5F20\u56FE\u7247"));
        img.src = objectUrl;
      });
    }
    const rawWidth = source.naturalWidth || source.width;
    const rawHeight = source.naturalHeight || source.height;
    if (!rawWidth || !rawHeight) {
      throw new Error("\u7167\u7247\u5C3A\u5BF8\u65E0\u6548\uFF0C\u65E0\u6CD5\u538B\u7F29");
    }
    const scale = Math.min(1, MAX_EDGE / Math.max(rawWidth, rawHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(rawWidth * scale));
    canvas.height = Math.max(1, Math.round(rawHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("\u65E0\u6CD5\u521B\u5EFA\u753B\u5E03\u4E0A\u4E0B\u6587");
    }
    try {
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    } catch (e) {
      throw new Error("\u7ED8\u5236\u7167\u7247\u5230\u753B\u5E03\u5931\u8D25\uFF1A" + (e?.message ?? String(e)));
    }
    try {
      ctx.getImageData(0, 0, 1, 1);
    } catch {
    }
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error("\u7167\u7247\u538B\u7F29\u5931\u8D25\uFF0C\u8BF7\u6362\u4E00\u5F20\u56FE\u7247\u91CD\u8BD5"));
        },
        "image/jpeg",
        JPEG_QUALITY
      );
    });
    if (typeof source.close === "function") {
      source.close();
      source = null;
    }
    return blob;
  } catch (e) {
    throw new Error("\u7167\u7247\u538B\u7F29\u5931\u8D25\uFF1A" + (e?.message ?? String(e)));
  } finally {
    if (source && typeof source.close === "function") {
      source.close();
    }
    if (objectUrl && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  compressPhoto,
  deleteSamplePhoto,
  deleteSamplePhotos,
  getSamplePhoto,
  getSamplePhotos,
  listSamplePhotoIds,
  openPhotoDb,
  photoFileName,
  sanitizePhotoName,
  saveSamplePhoto
});
