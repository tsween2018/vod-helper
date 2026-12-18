import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { store, APP_ROOT } from './store.js';
import { scanLibrary } from './scanner.js';
import {
  getMediaCapabilities,
  probeVideo,
  getOrCreateThumbnail,
  getOrCreateWaveform,
  captureScreenshot,
  startExportJob,
  getExportJob,
  listExportJobs,
  cancelExportJob,
  streamVideoFile,
  streamTranscodedPreview,
  closeVideoStreams,
} from './media.js';
import {
  pickFolderDialog,
  revealInExplorer,
  moveToRecycleBin,
} from './system.js';
import {
  getMimeType,
  sanitizeFilename,
  sendJson,
  readJsonBody,
} from './utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(APP_ROOT, 'public');
const PORT = Number(process.env.PORT) || 3456;
const HOST = '127.0.0.1';
const AUTO_EXIT_ON_IDLE = process.env.VOD_HELPER_AUTO_EXIT === '1';

// Track active browser tabs via SSE so we can cleanly shut down when closed
let activeClientCount = 0;
let hadAnyClient = false;
let idleShutdownTimer = null;

function scheduleIdleShutdown() {
  if (!AUTO_EXIT_ON_IDLE || !hadAnyClient) return;
  clearTimeout(idleShutdownTimer);
  idleShutdownTimer = setTimeout(() => {
    if (activeClientCount <= 0) {
      gracefulShutdown('All app windows closed');
    }
  }, 3500); // 3.5s grace window allows normal page reloads (F5)
}

function gracefulShutdown(reason = 'Shutdown requested') {
  console.log(`\n  VOD Helper shutting down (${reason})...`);
  try {
    store.saveNow();
  } catch {}
  try {
    server.close();
  } catch {}
  setTimeout(() => process.exit(0), 150);
}

// Background probe pass for unprobed videos so durations appear automatically in library
let bgProbeRunning = false;
async function kickOffBackgroundProbing() {
  if (bgProbeRunning) return;
  bgProbeRunning = true;
  try {
    const videos = store
      .getAllVideos()
      .filter((v) => !v.missing && !v.probe)
      .sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
    for (const video of videos) {
      try {
        await probeVideo(video);
      } catch {
        // Ignore individual broken files
      }
    }
  } finally {
    bgProbeRunning = false;
  }
}

function serveStaticFile(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
    return;
  }

  const stat = fs.statSync(fullPath);
  res.writeHead(200, {
    'Content-Type': getMimeType(fullPath),
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(fullPath).pipe(res);
}

async function handleApi(req, res, urlObj) {
  const method = req.method.toUpperCase();
  const pathname = urlObj.pathname;

  try {
    // Health check
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, pid: process.pid, port: PORT });
    }

    // Lifecycle SSE stream (tracks open UI windows)
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('event: connected\ndata: ok\n\n');
      activeClientCount++;
      hadAnyClient = true;
      clearTimeout(idleShutdownTimer);

      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {}
      }, 15000);

      req.on('close', () => {
        clearInterval(keepAlive);
        activeClientCount = Math.max(0, activeClientCount - 1);
        if (activeClientCount === 0) {
          scheduleIdleShutdown();
        }
      });
      return;
    }

    // Clean local shutdown endpoint (used by VODHelper.exe when window closes)
    if (method === 'POST' && pathname === '/api/shutdown') {
      sendJson(res, 200, { ok: true });
      gracefulShutdown('Launcher requested shutdown');
      return;
    }

    // Bootstrap
    if (method === 'GET' && pathname === '/api/bootstrap') {
      const capabilities = await getMediaCapabilities();
      return sendJson(res, 200, {
        settings: store.getSettings(),
        folders: store.getFolders(),
        videos: store.getAllVideos(),
        tags: store.getAllTags(),
        capabilities,
        activeExports: listExportJobs(),
        recentExports: store.getRecentExports(),
      });
    }

    // Scan library
    if (method === 'POST' && pathname === '/api/scan') {
      const scan = await scanLibrary();
      kickOffBackgroundProbing();
      return sendJson(res, 200, {
        scan,
        folders: store.getFolders(),
        videos: store.getAllVideos(),
        tags: store.getAllTags(),
      });
    }

    // Settings
    if (method === 'GET' && pathname === '/api/settings') {
      return sendJson(res, 200, { settings: store.getSettings() });
    }
    if (method === 'PATCH' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const settings = store.updateSettings(body);
      return sendJson(res, 200, { settings });
    }

    // Folders
    if (method === 'POST' && pathname === '/api/folders') {
      const body = await readJsonBody(req);
      if (!body.path || !String(body.path).trim()) {
        return sendJson(res, 400, { error: 'Folder path is required' });
      }
      const folder = store.addFolder(String(body.path).trim(), {
        label: body.label,
        recursive: body.recursive !== false,
      });
      const scan = await scanLibrary();
      kickOffBackgroundProbing();
      return sendJson(res, 201, {
        folder,
        scan,
        folders: store.getFolders(),
        videos: store.getAllVideos(),
        tags: store.getAllTags(),
      });
    }

    let match;

    match = /^\/api\/folders\/([^/]+)$/.exec(pathname);
    if (match) {
      const folderId = decodeURIComponent(match[1]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const folder = store.updateFolder(folderId, body);
        const scan = await scanLibrary();
        kickOffBackgroundProbing();
        return sendJson(res, 200, {
          folder,
          scan,
          folders: store.getFolders(),
          videos: store.getAllVideos(),
          tags: store.getAllTags(),
        });
      }
      if (method === 'DELETE') {
        store.removeFolder(folderId);
        const scan = await scanLibrary();
        return sendJson(res, 200, {
          scan,
          folders: store.getFolders(),
          videos: store.getAllVideos(),
          tags: store.getAllTags(),
        });
      }
    }

    // Videos list
    if (method === 'GET' && pathname === '/api/videos') {
      return sendJson(res, 200, {
        videos: store.getAllVideos(),
        tags: store.getAllTags(),
      });
    }

    // Single video routes
    match = /^\/api\/videos\/([^/]+)$/.exec(pathname);
    if (match) {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) return sendJson(res, 404, { error: 'Video not found' });

      if (method === 'GET') {
        if (!video.probe && !video.missing && fs.existsSync(video.path)) {
          try {
            await probeVideo(video);
          } catch {}
        }
        return sendJson(res, 200, { video: store.getVideo(videoId) });
      }

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const updated = store.updateVideoMeta(videoId, body);
        return sendJson(res, 200, {
          video: updated,
          tags: store.getAllTags(),
        });
      }

      if (method === 'DELETE') {
        const deleteFromDisk = urlObj.searchParams.get('disk') !== 'false';
        closeVideoStreams(videoId);
        // Brief pause so OS releases file handle
        await new Promise((r) => setTimeout(r, 80));
        if (deleteFromDisk && fs.existsSync(video.path)) {
          await moveToRecycleBin(video.path);
        }
        store.deleteVideoRecord(videoId);
        return sendJson(res, 200, { ok: true, tags: store.getAllTags() });
      }
    }

    // Video stream
    match = /^\/api\/videos\/([^/]+)\/stream$/.exec(pathname);
    if (match && (method === 'GET' || method === 'HEAD')) {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      return streamVideoFile(req, res, video);
    }

    // Video live transcoded preview fallback
    match = /^\/api\/videos\/([^/]+)\/preview$/.exec(pathname);
    if (match && method === 'GET') {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const t = Number(urlObj.searchParams.get('t')) || 0;
      return streamTranscodedPreview(req, res, video, t);
    }

    // Thumbnail
    match = /^\/api\/videos\/([^/]+)\/thumbnail$/.exec(pathname);
    if (match && method === 'GET') {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      try {
        const thumbPath = await getOrCreateThumbnail(video);
        const stat = fs.statSync(thumbPath);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': stat.size,
          'Cache-Control': 'public, max-age=86400',
        });
        fs.createReadStream(thumbPath).pipe(res);
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end(err.message);
      }
      return;
    }

    // Waveform
    match = /^\/api\/videos\/([^/]+)\/waveform$/.exec(pathname);
    if (match && method === 'GET') {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) return sendJson(res, 404, { error: 'Video not found' });
      const data = await getOrCreateWaveform(video);
      return sendJson(res, 200, data);
    }

    // Probe
    match = /^\/api\/videos\/([^/]+)\/probe$/.exec(pathname);
    if (match && method === 'POST') {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) return sendJson(res, 404, { error: 'Video not found' });
      const probe = await probeVideo(video);
      return sendJson(res, 200, { probe, video: store.getVideo(videoId) });
    }

    // Rename actual file on disk
    match = /^\/api\/videos\/([^/]+)\/rename-file$/.exec(pathname);
    if (match && method === 'POST') {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) return sendJson(res, 404, { error: 'Video not found' });
      if (!fs.existsSync(video.path)) {
        return sendJson(res, 404, { error: 'Source file no longer exists on disk' });
      }

      const body = await readJsonBody(req);
      const rawName = String(body.newName || '').trim();
      if (!rawName) return sendJson(res, 400, { error: 'New filename is required' });

      const ext = path.extname(video.path);
      // Strip extension if user typed it
      const withoutExt =
        rawName.toLowerCase().endsWith(ext.toLowerCase())
          ? rawName.slice(0, -ext.length)
          : rawName;
      const safeBase = sanitizeFilename(withoutExt);
      const dir = path.dirname(video.path);
      const newPath = path.join(dir, `${safeBase}${ext}`);

      if (newPath.toLowerCase() === video.path.toLowerCase() && newPath === video.path) {
        return sendJson(res, 200, { video });
      }

      // Check collision (allowing case-only rename on Windows)
      const isCaseOnly = newPath.toLowerCase() === video.path.toLowerCase();
      if (!isCaseOnly && fs.existsSync(newPath)) {
        return sendJson(res, 409, {
          error: `A file named "${safeBase}${ext}" already exists in that folder`,
        });
      }

      closeVideoStreams(videoId);
      await new Promise((r) => setTimeout(r, 120));

      try {
        if (isCaseOnly) {
          const tempPath = path.join(dir, `${safeBase}.__rename_tmp__${Date.now()}${ext}`);
          fs.renameSync(video.path, tempPath);
          fs.renameSync(tempPath, newPath);
        } else {
          fs.renameSync(video.path, newPath);
        }
      } catch (err) {
        return sendJson(res, 423, {
          error: `Could not rename file (it may be open in another app): ${err.message}`,
        });
      }

      const updated = store.renameVideoPath(videoId, newPath, {
        syncTitle: body.syncTitle !== false,
      });
      return sendJson(res, 200, { video: updated });
    }

    // Screenshot
    match = /^\/api\/videos\/([^/]+)\/screenshot$/.exec(pathname);
    if (match && method === 'POST') {
      const videoId = decodeURIComponent(match[1]);
      const video = store.getVideo(videoId);
      if (!video) return sendJson(res, 404, { error: 'Video not found' });
      const body = await readJsonBody(req);
      const result = await captureScreenshot(video, body.time || 0);
      return sendJson(res, 200, result);
    }

    // Clips CRUD
    match = /^\/api\/videos\/([^/]+)\/clips$/.exec(pathname);
    if (match && method === 'POST') {
      const videoId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req);
      const clip = store.addClip(videoId, body);
      return sendJson(res, 201, { clip, video: store.getVideo(videoId) });
    }

    match = /^\/api\/videos\/([^/]+)\/clips\/([^/]+)$/.exec(pathname);
    if (match) {
      const videoId = decodeURIComponent(match[1]);
      const clipId = decodeURIComponent(match[2]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const clip = store.updateClip(videoId, clipId, body);
        return sendJson(res, 200, { clip, video: store.getVideo(videoId) });
      }
      if (method === 'DELETE') {
        store.deleteClip(videoId, clipId);
        return sendJson(res, 200, { ok: true, video: store.getVideo(videoId) });
      }
    }

    // Markers CRUD
    match = /^\/api\/videos\/([^/]+)\/markers$/.exec(pathname);
    if (match && method === 'POST') {
      const videoId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req);
      const marker = store.addMarker(videoId, body);
      return sendJson(res, 201, { marker, video: store.getVideo(videoId) });
    }

    match = /^\/api\/videos\/([^/]+)\/markers\/([^/]+)$/.exec(pathname);
    if (match) {
      const videoId = decodeURIComponent(match[1]);
      const markerId = decodeURIComponent(match[2]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const marker = store.updateMarker(videoId, markerId, body);
        return sendJson(res, 200, { marker, video: store.getVideo(videoId) });
      }
      if (method === 'DELETE') {
        store.deleteMarker(videoId, markerId);
        return sendJson(res, 200, { ok: true, video: store.getVideo(videoId) });
      }
    }

    // Exports
    if (method === 'GET' && pathname === '/api/exports') {
      return sendJson(res, 200, {
        jobs: listExportJobs(),
        recentExports: store.getRecentExports(),
      });
    }

    if (method === 'POST' && pathname === '/api/exports') {
      const body = await readJsonBody(req);
      const job = await startExportJob(body);
      return sendJson(res, 202, { job });
    }

    if (method === 'POST' && pathname === '/api/exports/batch') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0) {
        return sendJson(res, 400, { error: 'No clips to export' });
      }
      // Kick off jobs (limit concurrency to 2 in a simple async chain)
      const jobs = [];
      for (const item of items) {
        const job = await startExportJob({
          videoId: item.videoId,
          clipId: item.clipId || null,
          name: item.name,
          start: item.start,
          end: item.end,
          mode: item.mode || body.mode || 'accurate',
          audioMode: item.audioMode || body.audioMode || 'mix',
          outputDir: body.outputDir || null,
        });
        jobs.push(job);
      }
      return sendJson(res, 202, { jobs });
    }

    match = /^\/api\/exports\/([^/]+)$/.exec(pathname);
    if (match && method === 'GET') {
      const job = getExportJob(decodeURIComponent(match[1]));
      if (!job) return sendJson(res, 404, { error: 'Export job not found' });
      return sendJson(res, 200, { job });
    }

    match = /^\/api\/exports\/([^/]+)\/cancel$/.exec(pathname);
    if (match && method === 'POST') {
      const job = cancelExportJob(decodeURIComponent(match[1]));
      return sendJson(res, 200, { job });
    }

    // Windows system helpers
    if (method === 'POST' && pathname === '/api/system/pick-folder') {
      const body = await readJsonBody(req);
      const selected = await pickFolderDialog(body.initialDir || '');
      return sendJson(res, 200, { path: selected });
    }

    if (method === 'POST' && pathname === '/api/system/reveal') {
      const body = await readJsonBody(req);
      if (!body.path) return sendJson(res, 400, { error: 'Path is required' });
      revealInExplorer(body.path);
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  } catch (err) {
    console.error(`[API Error] ${method} ${pathname}:`, err);
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
}

function isAllowedLocalRequest(req) {
  const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  const hostHeader = String(req.headers.host || '').toLowerCase();
  if (hostHeader && !allowedHosts.has(hostHeader)) {
    return false;
  }

  const origin = req.headers.origin;
  if (origin) {
    const allowedOrigins = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
    if (!allowedOrigins.has(String(origin).toLowerCase())) {
      return false;
    }
  }

  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site') {
    return false;
  }

  return true;
}

const server = http.createServer((req, res) => {
  if (!isAllowedLocalRequest(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden: cross-origin or non-localhost request rejected');
    return;
  }
  const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
  if (urlObj.pathname.startsWith('/api/')) {
    handleApi(req, res, urlObj);
  } else {
    serveStaticFile(req, res, urlObj.pathname);
  }
});

server.listen(PORT, HOST, async () => {
  console.log(`\n  VOD Helper running at http://${HOST}:${PORT}\n`);
  try {
    const caps = await getMediaCapabilities();
    console.log(`  FFmpeg: ${caps.ffmpeg ? 'OK' : 'MISSING'} | Encoders: ${caps.encoders.join(', ')}`);
    const scan = await scanLibrary();
    console.log(`  Library scanned: ${scan.total} videos (${scan.added} new) in ${scan.durationMs}ms`);
    kickOffBackgroundProbing();
  } catch (err) {
    console.error('Startup scan error:', err);
  }
});

process.on('SIGINT', () => {
  store.saveNow();
  process.exit(0);
});
process.on('SIGTERM', () => {
  store.saveNow();
  process.exit(0);
});
