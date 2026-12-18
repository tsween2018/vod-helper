import fs from 'node:fs/promises';
import path from 'node:path';
import { isVideoFile } from './utils.js';
import { store } from './store.js';

const IGNORED_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'node_modules',
  '.git',
  '.vod-helper-data',
]);

async function walkDirectory(dirPath, recursive, results, maxDepth = 8, depth = 0) {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (!recursive) continue;
      if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
      await walkDirectory(fullPath, recursive, results, maxDepth, depth + 1);
    } else if (entry.isFile() && isVideoFile(fullPath)) {
      results.push(fullPath);
    }
  }
}

let scanningPromise = null;

export async function scanLibrary() {
  if (scanningPromise) return scanningPromise;

  scanningPromise = (async () => {
    const startedAt = Date.now();
    const folders = store.getFolders().filter((f) => f.enabled);
    const seenIds = new Set();
    let added = 0;
    let updated = 0;
    let total = 0;

    for (const folder of folders) {
      if (!folder.exists) continue;
      const files = [];
      await walkDirectory(folder.path, folder.recursive, files);

      for (const filePath of files) {
        let stat;
        try {
          stat = await fs.stat(filePath);
        } catch {
          continue;
        }
        if (!stat.isFile() || stat.size === 0) continue;
        total++;
        const res = store.upsertScannedFile({
          filePath,
          folderId: folder.id,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          birthtimeMs: stat.birthtimeMs,
        });
        seenIds.add(res.video.id);
        if (res.created) added++;
        else if (res.changed) updated++;
      }
    }

    const removed = store.markMissingExcept(seenIds);
    store.saveNow();

    return {
      total,
      added,
      updated,
      removed,
      durationMs: Date.now() - startedAt,
    };
  })();

  try {
    return await scanningPromise;
  } finally {
    scanningPromise = null;
  }
}
