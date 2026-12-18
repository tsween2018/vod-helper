function loadExpandedMap() {
  try {
    const raw = localStorage.getItem('vodHelper.folderTreeExpanded');
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveExpandedMap() {
  try {
    localStorage.setItem('vodHelper.folderTreeExpanded', JSON.stringify(state.folderTreeExpanded || {}));
  } catch {}
}

export function normalizePathSlash(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
}

export function getVideoDirKey(filePath) {
  const norm = normalizePathSlash(filePath);
  const idx = norm.lastIndexOf('/');
  return (idx >= 0 ? norm.slice(0, idx) : norm).toLowerCase();
}

export const state = {
  view: 'library', // 'library' | 'editor' | 'exports'
  settings: {},
  capabilities: { ffmpeg: true, ffprobe: true, encoders: ['libx264'] },
  folders: [],
  videos: [],
  tags: [],
  activeExports: [],
  recentExports: [],

  // Library filters
  smartFilter: 'all', // 'all' | 'favorites' | 'unreviewed' | 'hasClips'
  folderFilter: null,
  folderPathFilter: null, // normalized lowercase directory path when filtering a subdirectory
  tagFilter: null,
  searchQuery: '',
  sortBy: 'newest',
  layout: localStorage.getItem('vodHelper.layout') || 'grid',
  folderTreeExpanded: loadExpandedMap(),

  // Editor state
  currentVideoId: null,
  selectedClipId: null,
  clipIn: 0,
  clipOut: 0,
  loopClip: false,
  waveform: null,
  inspectorTab: 'clips',
};

const listeners = new Map();

export function on(event, handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  return () => listeners.get(event)?.delete(handler);
}

export function emit(event, detail) {
  const set = listeners.get(event);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(detail);
    } catch (err) {
      console.error(`Listener error for "${event}":`, err);
    }
  }
}

export function getVideoById(id) {
  return state.videos.find((v) => v.id === id) || null;
}

export function getCurrentVideo() {
  return state.currentVideoId ? getVideoById(state.currentVideoId) : null;
}

export function upsertVideoInState(updatedVideo) {
  const idx = state.videos.findIndex((v) => v.id === updatedVideo.id);
  if (idx === -1) {
    state.videos.push(updatedVideo);
  } else {
    state.videos[idx] = updatedVideo;
  }
}

export function getFilteredVideos() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.videos.filter((v) => {
    if (v.missing) return false;
    if (state.smartFilter === 'favorites' && !v.favorite) return false;
    if (state.smartFilter === 'unreviewed' && v.reviewed) return false;
    if (state.smartFilter === 'hasClips' && (!v.clips || v.clips.length === 0)) return false;
    if (state.folderFilter && v.folderId !== state.folderFilter) return false;
    if (state.folderPathFilter) {
      const vDir = getVideoDirKey(v.path);
      if (vDir !== state.folderPathFilter && !vDir.startsWith(`${state.folderPathFilter}/`)) {
        return false;
      }
    }
    if (state.tagFilter && !(v.tags || []).includes(state.tagFilter)) return false;

    if (q) {
      const hay = [
        v.title || '',
        v.filename || '',
        v.notes || '',
        ...(v.tags || []),
        ...(v.clips || []).map((c) => c.name),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    switch (state.sortBy) {
      case 'oldest':
        return (a.mtimeMs || 0) - (b.mtimeMs || 0);
      case 'title':
        return (a.title || '').localeCompare(b.title || '', undefined, { numeric: true });
      case 'duration':
        return (b.probe?.duration || 0) - (a.probe?.duration || 0);
      case 'size':
        return (b.size || 0) - (a.size || 0);
      case 'clips':
        return (b.clips?.length || 0) - (a.clips?.length || 0) || (b.mtimeMs || 0) - (a.mtimeMs || 0);
      case 'newest':
      default:
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
    }
  });

  return filtered;
}
