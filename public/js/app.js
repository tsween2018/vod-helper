import { api } from './api.js';
import { state, emit } from './state.js';
import { isTypingInInput } from './utils.js';
import { initLibrary } from './library.js';
import { initEditor } from './editor.js';
import {
  showToast,
  openSettingsModal,
  openShortcutsModal,
  closeModal,
  isModalOpen,
} from './modals.js';

let libraryCtrl = null;
let editorCtrl = null;

function setView(viewName) {
  if (viewName === 'editor' && !state.currentVideoId) return;
  if (state.view === 'editor' && viewName !== 'editor') {
    editorCtrl?.pauseAndRelease();
  }
  state.view = viewName;

  document.querySelectorAll('.view').forEach((el) => {
    el.classList.toggle('active', el.id === `view-${viewName}`);
  });
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'exports') {
    editorCtrl?.pollExports();
  }
}

async function openVideoInStudio(videoId) {
  setView('editor');
  await editorCtrl.openVideo(videoId);
}

async function triggerScan() {
  const btn = document.getElementById('btn-scan');
  btn.disabled = true;
  try {
    const res = await api.scan();
    state.folders = res.folders;
    state.videos = res.videos;
    state.tags = res.tags;
    emit('library-updated');
    showToast(
      `Scanned ${res.scan.total} video${res.scan.total === 1 ? '' : 's'}${res.scan.added ? ` (${res.scan.added} new)` : ''}`,
      'success',
      { duration: 2400 }
    );
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

function bindGlobalShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (isModalOpen()) {
        closeModal();
        return;
      }
      if (state.view === 'editor' && !isTypingInInput(e.target)) {
        setView('library');
        return;
      }
      if (isTypingInInput(e.target)) {
        e.target.blur();
        return;
      }
    }

    if (isModalOpen()) return;

    // F2 edits title in Studio even without needing to click first
    if (e.key === 'F2' && state.view === 'editor') {
      e.preventDefault();
      editorCtrl.focusTitle();
      return;
    }

    if (isTypingInInput(e.target)) return;

    if (e.key === '?') {
      e.preventDefault();
      openShortcutsModal();
      return;
    }

    if (e.key === '/' && state.view === 'library') {
      e.preventDefault();
      libraryCtrl.focusSearch();
      return;
    }

    if (state.view !== 'editor') return;

    const key = e.key.toLowerCase();
    const skipStep = state.settings.skipStepSeconds || 5;
    const fineStep = state.settings.fineStepSeconds || 2;

    if (e.code === 'Space' || key === 'k') {
      e.preventDefault();
      editorCtrl.togglePlay();
    } else if (key === 'j') {
      e.preventDefault();
      editorCtrl.skipBy(e.shiftKey ? -30 : -skipStep);
    } else if (key === 'l') {
      e.preventDefault();
      editorCtrl.skipBy(e.shiftKey ? 30 : skipStep);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      editorCtrl.skipBy(e.shiftKey ? -10 : -fineStep);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      editorCtrl.skipBy(e.shiftKey ? 10 : fineStep);
    } else if (e.key === ',') {
      e.preventDefault();
      editorCtrl.frameStep(-1);
    } else if (e.key === '.') {
      e.preventDefault();
      editorCtrl.frameStep(1);
    } else if (e.key === '[' || key === 'i') {
      e.preventDefault();
      editorCtrl.setInHere();
    } else if (e.key === ']' || key === 'o') {
      e.preventDefault();
      editorCtrl.setOutHere();
    } else if (key === 'c') {
      e.preventDefault();
      editorCtrl.saveCurrentClip();
    } else if (key === 'e') {
      e.preventDefault();
      editorCtrl.exportCurrentRange();
    } else if (key === 'r') {
      e.preventDefault();
      editorCtrl.toggleLoop();
    } else if (key === 'm') {
      e.preventDefault();
      editorCtrl.addMarkerAtPlayhead();
    } else if (key === 's') {
      e.preventDefault();
      editorCtrl.takeScreenshot();
    } else if (key === 'v') {
      e.preventDefault();
      editorCtrl.toggleMute();
    } else if (key === 'f') {
      e.preventDefault();
      editorCtrl.toggleFullscreen();
    } else if (e.key === '-' || e.key === '<') {
      e.preventDefault();
      editorCtrl.stepSpeed(-1);
    } else if (e.key === '=' || e.key === '+' || e.key === '>') {
      e.preventDefault();
      editorCtrl.stepSpeed(1);
    }
  });
}

async function boot() {
  // Keep lightweight SSE connection open so server knows when the app window closes
  try {
    const lifecycleEvents = new EventSource('/api/events');
    window.addEventListener('beforeunload', () => {
      try {
        lifecycleEvents.close();
      } catch {}
    });
  } catch {}

  libraryCtrl = initLibrary({ onOpenVideo: openVideoInStudio });
  editorCtrl = initEditor({
    onBackToLibrary: () => setView('library'),
    onOpenVideo: openVideoInStudio,
  });

  // Topbar bindings
  document.getElementById('brand-btn').addEventListener('click', () => setView('library'));
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });
  document.getElementById('btn-scan').addEventListener('click', triggerScan);
  document.getElementById('btn-settings').addEventListener('click', openSettingsModal);
  document.getElementById('btn-shortcuts').addEventListener('click', openShortcutsModal);

  bindGlobalShortcuts();

  try {
    const data = await api.bootstrap();
    state.settings = data.settings || {};
    state.capabilities = data.capabilities || state.capabilities;
    state.folders = data.folders || [];
    state.videos = data.videos || [];
    state.tags = data.tags || [];
    state.activeExports = data.activeExports || [];
    state.recentExports = data.recentExports || [];

    if (!state.capabilities.ffmpeg) {
      showToast('FFmpeg was not found on PATH — clip exporting requires FFmpeg', 'error', { duration: 10000 });
    }

    libraryCtrl.render();
    editorCtrl.renderExportsView();

    // Refresh metadata once after a short delay while background ffprobe finishes new files
    setTimeout(async () => {
      try {
        const refreshed = await api.getVideos();
        state.videos = refreshed.videos || state.videos;
        state.tags = refreshed.tags || state.tags;
        emit('library-updated');
      } catch {}
    }, 2500);
  } catch (err) {
    showToast(`Failed to connect to VOD Helper server: ${err.message}`, 'error', { duration: 8000 });
  }
}

boot();
