import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { hashId, pathKey, defaultTitleFromPath, makeId } from './utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(APP_ROOT, '.vod-helper-data');
export const THUMBS_DIR = path.join(DATA_DIR, 'thumbs');
export const WAVEFORMS_DIR = path.join(DATA_DIR, 'waveforms');
export const DEFAULT_EXPORTS_DIR = path.join(APP_ROOT, 'exports');
const DB_PATH = path.join(DATA_DIR, 'library.json');

function ensureDirs() {
  for (const dir of [DATA_DIR, THUMBS_DIR, WAVEFORMS_DIR, DEFAULT_EXPORTS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function getDefaultVideoFolders() {
  const candidates = [];
  const videosDir = path.join(os.homedir(), 'Videos');
  if (fs.existsSync(videosDir)) {
    candidates.push({
      id: makeId('fld'),
      path: videosDir,
      label: 'Videos',
      recursive: true,
      enabled: true,
    });
  }
  return candidates;
}

function createInitialState() {
  return {
    version: 1,
    settings: {
      exportDir: DEFAULT_EXPORTS_DIR,
      exportNextToSource: false,
      defaultExportMode: 'accurate', // 'fast' | 'accurate' | 'discord10' | 'discord25'
      defaultAudioMode: 'mix', // 'mix' | 'all' | 'track:0'
      preferredEncoder: 'auto', // 'auto' | 'libx264' | 'h264_nvenc' | 'h264_qsv' | 'h264_amf'
      skipStepSeconds: 5,
      fineStepSeconds: 2,
      autoPlayNext: false,
    },
    folders: getDefaultVideoFolders(),
    videos: {}, // keyed by video.id
    recentExports: [], // list of { id, videoId, clipName, outputPath, duration, size, mode, createdAt }
  };
}

class LibraryStore {
  constructor() {
    ensureDirs();
    this.state = this._load();
    this._saveTimer = null;
    this._pathIndex = new Map(); // pathKey(filePath) -> videoId
    this._rebuildIndex();
  }

  _load() {
    if (!fs.existsSync(DB_PATH)) {
      const initial = createInitialState();
      this._writeSync(initial);
      return initial;
    }
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      const base = createInitialState();
      return {
        version: 1,
        settings: { ...base.settings, ...(parsed.settings || {}) },
        folders: Array.isArray(parsed.folders) ? parsed.folders : base.folders,
        videos: parsed.videos && typeof parsed.videos === 'object' ? parsed.videos : {},
        recentExports: Array.isArray(parsed.recentExports) ? parsed.recentExports : [],
      };
    } catch (err) {
      console.error('Failed to load library.json, backing up and resetting:', err);
      try {
        fs.copyFileSync(DB_PATH, `${DB_PATH}.corrupt.${Date.now()}`);
      } catch {}
      const initial = createInitialState();
      this._writeSync(initial);
      return initial;
    }
  }

  _rebuildIndex() {
    this._pathIndex.clear();
    for (const video of Object.values(this.state.videos)) {
      if (video && video.path) {
        this._pathIndex.set(pathKey(video.path), video.id);
      }
    }
  }

  _writeSync(data = this.state) {
    ensureDirs();
    const tmp = `${DB_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, DB_PATH);
  }

  saveSoon() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try {
        this._writeSync();
      } catch (err) {
        console.error('Failed to persist library.json:', err);
      }
    }, 150);
  }

  saveNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._writeSync();
  }

  getSettings() {
    return { ...this.state.settings };
  }

  updateSettings(patch) {
    const allowed = [
      'exportDir',
      'exportNextToSource',
      'defaultExportMode',
      'defaultAudioMode',
      'preferredEncoder',
      'skipStepSeconds',
      'fineStepSeconds',
      'autoPlayNext',
    ];
    for (const key of allowed) {
      if (key in patch) {
        this.state.settings[key] = patch[key];
      }
    }
    if (this.state.settings.exportDir) {
      try {
        fs.mkdirSync(this.state.settings.exportDir, { recursive: true });
      } catch {}
    }
    this.saveNow();
    return this.getSettings();
  }

  getFolders() {
    return this.state.folders.map((f) => ({
      ...f,
      exists: fs.existsSync(f.path),
    }));
  }

  addFolder(folderPath, { label, recursive = true } = {}) {
    const normalized = path.resolve(folderPath);
    if (!fs.existsSync(normalized) || !fs.statSync(normalized).isDirectory()) {
      throw new Error('Folder does not exist or is not a directory');
    }
    const key = pathKey(normalized);
    const existing = this.state.folders.find((f) => pathKey(f.path) === key);
    if (existing) {
      existing.enabled = true;
      existing.recursive = recursive;
      if (label) existing.label = label;
      this.saveNow();
      return existing;
    }
    const folder = {
      id: makeId('fld'),
      path: normalized,
      label: label || path.basename(normalized) || normalized,
      recursive: Boolean(recursive),
      enabled: true,
    };
    this.state.folders.push(folder);
    this.saveNow();
    return folder;
  }

  updateFolder(folderId, patch) {
    const folder = this.state.folders.find((f) => f.id === folderId);
    if (!folder) throw new Error('Folder not found');
    if (typeof patch.label === 'string' && patch.label.trim()) folder.label = patch.label.trim();
    if (typeof patch.recursive === 'boolean') folder.recursive = patch.recursive;
    if (typeof patch.enabled === 'boolean') folder.enabled = patch.enabled;
    this.saveNow();
    return folder;
  }

  removeFolder(folderId) {
    const idx = this.state.folders.findIndex((f) => f.id === folderId);
    if (idx === -1) throw new Error('Folder not found');
    const [removed] = this.state.folders.splice(idx, 1);
    this.saveNow();
    return removed;
  }

  getVideo(id) {
    return this.state.videos[id] || null;
  }

  getVideoByPath(filePath) {
    const id = this._pathIndex.get(pathKey(filePath));
    return id ? this.state.videos[id] || null : null;
  }

  getAllVideos() {
    return Object.values(this.state.videos);
  }

  upsertScannedFile({ filePath, folderId, size, mtimeMs, birthtimeMs }) {
    const normalized = path.resolve(filePath);
    const key = pathKey(normalized);
    let id = this._pathIndex.get(key);
    let existing = id ? this.state.videos[id] : null;

    if (!existing) {
      id = `vid_${hashId(key)}`;
      // Avoid accidental collision
      if (this.state.videos[id]) {
        id = makeId('vid');
      }
      const now = Date.now();
      existing = {
        id,
        path: normalized,
        folderId,
        filename: path.basename(normalized),
        ext: path.extname(normalized).toLowerCase(),
        title: defaultTitleFromPath(normalized),
        customTitle: false,
        notes: '',
        tags: [],
        favorite: false,
        reviewed: false,
        lastPosition: 0,
        size,
        mtimeMs,
        birthtimeMs,
        probe: null,
        probeSignature: null,
        missing: false,
        clips: [],
        markers: [],
        addedAt: now,
        updatedAt: now,
      };
      this.state.videos[id] = existing;
      this._pathIndex.set(key, id);
      return { video: existing, created: true, changed: true };
    }

    const sigChanged = existing.size !== size || Math.abs((existing.mtimeMs || 0) - mtimeMs) > 1000;
    existing.folderId = folderId;
    existing.filename = path.basename(normalized);
    existing.ext = path.extname(normalized).toLowerCase();
    existing.size = size;
    existing.mtimeMs = mtimeMs;
    existing.birthtimeMs = birthtimeMs;
    existing.missing = false;
    if (!existing.customTitle) {
      existing.title = defaultTitleFromPath(normalized);
    }
    if (sigChanged) {
      existing.probe = null;
      existing.probeSignature = null;
    }
    return { video: existing, created: false, changed: sigChanged };
  }

  markMissingExcept(seenIds) {
    let removedOrMarked = 0;
    for (const [id, video] of Object.entries(this.state.videos)) {
      if (!seenIds.has(id)) {
        const hasUserData =
          video.customTitle ||
          (video.notes && video.notes.trim()) ||
          (video.tags && video.tags.length > 0) ||
          (video.clips && video.clips.length > 0) ||
          (video.markers && video.markers.length > 0) ||
          video.favorite;
        if (!hasUserData) {
          this._pathIndex.delete(pathKey(video.path));
          delete this.state.videos[id];
          removedOrMarked++;
        } else if (!video.missing) {
          video.missing = true;
          removedOrMarked++;
        }
      }
    }
    return removedOrMarked;
  }

  updateVideoMeta(id, patch) {
    const video = this.state.videos[id];
    if (!video) throw new Error('Video not found');

    if (typeof patch.title === 'string') {
      const trimmed = patch.title.trim();
      if (trimmed) {
        video.title = trimmed;
        video.customTitle = trimmed !== defaultTitleFromPath(video.path);
      } else {
        video.title = defaultTitleFromPath(video.path);
        video.customTitle = false;
      }
    }
    if (typeof patch.notes === 'string') {
      video.notes = patch.notes;
    }
    if (Array.isArray(patch.tags)) {
      const cleaned = [
        ...new Set(
          patch.tags
            .map((t) => String(t).trim().toLowerCase())
            .filter(Boolean)
            .slice(0, 30)
        ),
      ];
      video.tags = cleaned;
    }
    if (typeof patch.favorite === 'boolean') {
      video.favorite = patch.favorite;
    }
    if (typeof patch.reviewed === 'boolean') {
      video.reviewed = patch.reviewed;
    }
    if (typeof patch.lastPosition === 'number' && Number.isFinite(patch.lastPosition)) {
      video.lastPosition = Math.max(0, patch.lastPosition);
    }

    video.updatedAt = Date.now();
    this.saveSoon();
    return video;
  }

  updateVideoProbe(id, probe) {
    const video = this.state.videos[id];
    if (!video) return null;
    video.probe = probe;
    video.probeSignature = `${video.size}:${Math.round(video.mtimeMs || 0)}`;
    this.saveSoon();
    return video;
  }

  renameVideoPath(id, newPath, { syncTitle = true } = {}) {
    const video = this.state.videos[id];
    if (!video) throw new Error('Video not found');

    const oldKey = pathKey(video.path);
    const normalized = path.resolve(newPath);
    const newKey = pathKey(normalized);

    this._pathIndex.delete(oldKey);
    video.path = normalized;
    video.filename = path.basename(normalized);
    video.ext = path.extname(normalized).toLowerCase();
    if (syncTitle) {
      video.title = defaultTitleFromPath(normalized);
      video.customTitle = false;
    }
    video.updatedAt = Date.now();
    this._pathIndex.set(newKey, id);
    this.saveNow();
    return video;
  }

  deleteVideoRecord(id) {
    const video = this.state.videos[id];
    if (!video) return false;
    this._pathIndex.delete(pathKey(video.path));
    delete this.state.videos[id];
    this.saveNow();
    return true;
  }

  // Clips CRUD
  addClip(videoId, { name, start, end, notes = '', audioMode = null }) {
    const video = this.state.videos[videoId];
    if (!video) throw new Error('Video not found');
    const s = Math.max(0, Number(start) || 0);
    const e = Math.max(s + 0.05, Number(end) || s + 1);
    const clip = {
      id: makeId('clp'),
      name: (name && String(name).trim()) || `${video.title} - Clip ${video.clips.length + 1}`,
      start: Number(s.toFixed(3)),
      end: Number(e.toFixed(3)),
      notes: String(notes || ''),
      audioMode: audioMode || null,
      exportedCount: 0,
      lastExportPath: null,
      createdAt: Date.now(),
    };
    video.clips.push(clip);
    video.clips.sort((a, b) => a.start - b.start);
    video.updatedAt = Date.now();
    this.saveNow();
    return clip;
  }

  updateClip(videoId, clipId, patch) {
    const video = this.state.videos[videoId];
    if (!video) throw new Error('Video not found');
    const clip = video.clips.find((c) => c.id === clipId);
    if (!clip) throw new Error('Clip not found');

    if (typeof patch.name === 'string' && patch.name.trim()) clip.name = patch.name.trim();
    if (typeof patch.start === 'number' && Number.isFinite(patch.start)) {
      clip.start = Math.max(0, Number(patch.start.toFixed(3)));
    }
    if (typeof patch.end === 'number' && Number.isFinite(patch.end)) {
      clip.end = Math.max(clip.start + 0.05, Number(patch.end.toFixed(3)));
    }
    if (typeof patch.notes === 'string') clip.notes = patch.notes;
    if ('audioMode' in patch) clip.audioMode = patch.audioMode || null;

    video.clips.sort((a, b) => a.start - b.start);
    video.updatedAt = Date.now();
    this.saveNow();
    return clip;
  }

  deleteClip(videoId, clipId) {
    const video = this.state.videos[videoId];
    if (!video) throw new Error('Video not found');
    const idx = video.clips.findIndex((c) => c.id === clipId);
    if (idx === -1) throw new Error('Clip not found');
    const [removed] = video.clips.splice(idx, 1);
    video.updatedAt = Date.now();
    this.saveNow();
    return removed;
  }

  recordClipExport(videoId, clipId, exportRecord) {
    const video = this.state.videos[videoId];
    if (video && clipId) {
      const clip = video.clips.find((c) => c.id === clipId);
      if (clip) {
        clip.exportedCount = (clip.exportedCount || 0) + 1;
        clip.lastExportPath = exportRecord.outputPath;
      }
    }
    this.state.recentExports.unshift(exportRecord);
    if (this.state.recentExports.length > 50) {
      this.state.recentExports.length = 50;
    }
    this.saveNow();
  }

  getRecentExports() {
    return this.state.recentExports.map((item) => ({
      ...item,
      exists: item.outputPath ? fs.existsSync(item.outputPath) : false,
    }));
  }

  // Markers CRUD
  addMarker(videoId, { time, label = '', color = '#f59e0b' }) {
    const video = this.state.videos[videoId];
    if (!video) throw new Error('Video not found');
    const marker = {
      id: makeId('mrk'),
      time: Math.max(0, Number((Number(time) || 0).toFixed(3))),
      label: String(label || '').trim() || 'Bookmark',
      color: color || '#f59e0b',
      createdAt: Date.now(),
    };
    video.markers.push(marker);
    video.markers.sort((a, b) => a.time - b.time);
    video.updatedAt = Date.now();
    this.saveNow();
    return marker;
  }

  updateMarker(videoId, markerId, patch) {
    const video = this.state.videos[videoId];
    if (!video) throw new Error('Video not found');
    const marker = video.markers.find((m) => m.id === markerId);
    if (!marker) throw new Error('Marker not found');
    if (typeof patch.label === 'string') marker.label = patch.label.trim() || 'Bookmark';
    if (typeof patch.color === 'string') marker.color = patch.color;
    if (typeof patch.time === 'number' && Number.isFinite(patch.time)) {
      marker.time = Math.max(0, Number(patch.time.toFixed(3)));
    }
    video.markers.sort((a, b) => a.time - b.time);
    video.updatedAt = Date.now();
    this.saveNow();
    return marker;
  }

  deleteMarker(videoId, markerId) {
    const video = this.state.videos[videoId];
    if (!video) throw new Error('Video not found');
    const idx = video.markers.findIndex((m) => m.id === markerId);
    if (idx === -1) throw new Error('Marker not found');
    const [removed] = video.markers.splice(idx, 1);
    video.updatedAt = Date.now();
    this.saveNow();
    return removed;
  }

  getAllTags() {
    const counts = new Map();
    for (const video of Object.values(this.state.videos)) {
      if (video.missing) continue;
      for (const tag of video.tags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
}

export const store = new LibraryStore();
