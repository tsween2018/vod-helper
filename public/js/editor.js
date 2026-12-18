import { api } from './api.js';
import {
  state,
  on,
  emit,
  getCurrentVideo,
  getFilteredVideos,
  upsertVideoInState,
} from './state.js';
import {
  escapeHtml,
  formatTime,
  formatTimeTenths,
  formatShortDuration,
  formatBytes,
  debounce,
} from './utils.js';
import { Timeline } from './timeline.js';
import {
  showToast,
  openRenameFileModal,
  openConfirmModal,
} from './modals.js';

// DOM Elements
const videoEl = document.getElementById('video-player');
const videoStage = document.getElementById('video-stage');
const osdEl = document.getElementById('video-osd');
const fallbackBanner = document.getElementById('video-fallback-banner');

const titleInput = document.getElementById('editor-title-input');
const filenameEl = document.getElementById('editor-filename');
const btnFav = document.getElementById('btn-editor-favorite');
const btnReviewed = document.getElementById('btn-editor-reviewed');
const btnPrev = document.getElementById('btn-prev-video');
const btnNext = document.getElementById('btn-next-video');

const iconPlay = document.getElementById('icon-play');
const iconPause = document.getElementById('icon-pause');
const tcCurrent = document.getElementById('tc-current');
const tcDuration = document.getElementById('tc-duration');
const selInEl = document.getElementById('sel-in');
const selOutEl = document.getElementById('sel-out');
const selDurEl = document.getElementById('sel-dur');
const cardSelDur = document.getElementById('card-selection-dur');
const btnLoop = document.getElementById('btn-loop-clip');
const speedSelect = document.getElementById('playback-speed');
const volumeSlider = document.getElementById('volume-slider');
const btnMute = document.getElementById('btn-mute');
const waveformStatus = document.getElementById('waveform-status');

// Inspector Elements
const clipNameInput = document.getElementById('clip-name-input');
const exportModeSelect = document.getElementById('export-mode-select');
const exportAudioSelect = document.getElementById('export-audio-select');
const clipListEl = document.getElementById('clip-list');
const btnExportAll = document.getElementById('btn-export-all-clips');
const tabClipsCount = document.getElementById('tab-clips-count');
const tabMarkersCount = document.getElementById('tab-markers-count');

// Info Tab Elements
const infoTitle = document.getElementById('info-title');
const infoFilepath = document.getElementById('info-filepath');
const infoTagsList = document.getElementById('info-tags-list');
const infoTagInput = document.getElementById('info-tag-input');
const allTagsDatalist = document.getElementById('all-tags-datalist');
const infoNotes = document.getElementById('info-notes');
const infoMediaMeta = document.getElementById('info-media-meta');

// Markers Tab Elements
const markerLabelInput = document.getElementById('marker-label-input');
const markerListEl = document.getElementById('marker-list');

// Exports View Elements
const navExportBadge = document.getElementById('nav-export-badge');
const exportsDirLabel = document.getElementById('exports-dir-label');
const activeExportsList = document.getElementById('active-exports-list');
const recentExportsList = document.getElementById('recent-exports-list');

let timeline = null;
let osdTimer = null;
let exportPollTimer = null;
let knownCompletedExports = new Set();
let usingPreviewFallback = false;
let rafPlayhead = null;

function showOsd(text) {
  osdEl.textContent = text;
  osdEl.classList.remove('hidden');
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => osdEl.classList.add('hidden'), 1100);
}

function getEffectiveDuration() {
  const v = getCurrentVideo();
  if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
    return videoEl.duration;
  }
  return v?.probe?.duration || 0;
}

function getEffectiveFps() {
  const v = getCurrentVideo();
  return v?.probe?.fps || 30;
}

const savePositionDebounced = debounce(async (videoId, pos) => {
  try {
    await api.updateVideo(videoId, { lastPosition: Number(pos.toFixed(2)) });
  } catch {}
}, 1500);

function updateSelectionReadout() {
  const dur = Math.max(0, state.clipOut - state.clipIn);
  selInEl.textContent = formatTimeTenths(state.clipIn);
  selOutEl.textContent = formatTimeTenths(state.clipOut);
  selDurEl.textContent = `(${formatShortDuration(dur)})`;
  cardSelDur.textContent = formatShortDuration(dur);
  timeline?.setData({ clipIn: state.clipIn, clipOut: state.clipOut });
}

function updatePlayheadUI() {
  const t = videoEl.currentTime || 0;
  const dur = getEffectiveDuration();
  tcCurrent.textContent = formatTime(t, true);
  tcDuration.textContent = formatTime(dur, true);
  timeline?.setData({ duration: dur, currentTime: t });

  if (state.loopClip && !videoEl.paused && state.clipOut > state.clipIn + 0.1) {
    if (t >= state.clipOut || t < state.clipIn - 0.5) {
      videoEl.currentTime = state.clipIn;
    }
  }
}

function startPlayheadLoop() {
  if (rafPlayhead) return;
  const tick = () => {
    updatePlayheadUI();
    if (!videoEl.paused && !videoEl.ended) {
      timeline?.ensurePlayheadVisible();
      rafPlayhead = requestAnimationFrame(tick);
    } else {
      rafPlayhead = null;
    }
  };
  rafPlayhead = requestAnimationFrame(tick);
}

function stopPlayheadLoop() {
  if (rafPlayhead) {
    cancelAnimationFrame(rafPlayhead);
    rafPlayhead = null;
  }
  updatePlayheadUI();
}

export function initEditor({ onBackToLibrary, onOpenVideo }) {
  timeline = new Timeline({
    canvas: document.getElementById('timeline-canvas'),
    wrap: document.getElementById('timeline-wrap'),
    tooltip: document.getElementById('timeline-tooltip'),
    zoomSlider: document.getElementById('timeline-zoom'),
    zoomLabel: document.getElementById('timeline-zoom-label'),
    scrollWrap: document.getElementById('timeline-scroll-wrap'),
    scrollSlider: document.getElementById('timeline-scroll'),
    callbacks: {
      onSeek: (t) => seekTo(t),
      onRangeChange: (inT, outT) => {
        state.clipIn = inT;
        state.clipOut = outT;
        updateSelectionReadout();
      },
      onRangeCommit: async (inT, outT) => {
        // If a saved clip is selected, update its boundaries automatically
        const video = getCurrentVideo();
        if (video && state.selectedClipId) {
          try {
            const res = await api.updateClip(video.id, state.selectedClipId, {
              start: inT,
              end: outT,
            });
            upsertVideoInState(res.video);
            renderClipsList();
          } catch {}
        }
      },
      onSelectClip: (clip) => {
        selectClip(clip, true);
      },
    },
  });

  // Navigation buttons
  document.getElementById('btn-back-library').addEventListener('click', () => {
    pauseAndRelease();
    onBackToLibrary();
  });

  btnPrev.addEventListener('click', () => navigateAdjacent(-1, onOpenVideo));
  btnNext.addEventListener('click', () => navigateAdjacent(1, onOpenVideo));

  // Header metadata controls
  const saveTitle = async (newTitle) => {
    const video = getCurrentVideo();
    if (!video) return;
    const trimmed = newTitle.trim();
    if (!trimmed || trimmed === video.title) {
      titleInput.value = video.title;
      infoTitle.value = video.title;
      return;
    }
    try {
      const res = await api.updateVideo(video.id, { title: trimmed });
      upsertVideoInState(res.video);
      state.tags = res.tags;
      emit('video-updated', res.video);
      showToast('Title updated', 'success', { duration: 2000 });
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  titleInput.addEventListener('blur', () => saveTitle(titleInput.value));
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') titleInput.blur();
  });
  infoTitle.addEventListener('blur', () => saveTitle(infoTitle.value));
  infoTitle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') infoTitle.blur();
  });

  const handleRenameOnDisk = () => {
    const video = getCurrentVideo();
    if (!video) return;
    const resumeTime = videoEl.currentTime || 0;
    const wasPlaying = !videoEl.paused;
    openRenameFileModal(video, {
      onBeforeRename: async () => {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
        await new Promise((r) => setTimeout(r, 80));
      },
      onRenamed: async (updated) => {
        loadVideoSource(updated, resumeTime, wasPlaying);
        renderEditorChrome();
      },
    });
  };

  document.getElementById('btn-editor-rename-file').addEventListener('click', handleRenameOnDisk);
  document.getElementById('btn-info-rename-file').addEventListener('click', handleRenameOnDisk);

  btnFav.addEventListener('click', async () => {
    const video = getCurrentVideo();
    if (!video) return;
    try {
      const res = await api.updateVideo(video.id, { favorite: !video.favorite });
      upsertVideoInState(res.video);
      emit('video-updated', res.video);
      renderEditorChrome();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  btnReviewed.addEventListener('click', async () => {
    const video = getCurrentVideo();
    if (!video) return;
    try {
      const res = await api.updateVideo(video.id, { reviewed: !video.reviewed });
      upsertVideoInState(res.video);
      emit('video-updated', res.video);
      renderEditorChrome();
      showToast(res.video.reviewed ? 'Marked as reviewed' : 'Marked as unreviewed', 'info', { duration: 1800 });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  const revealCurrent = async () => {
    const video = getCurrentVideo();
    if (!video) return;
    try {
      await api.revealPath(video.path);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  document.getElementById('btn-editor-reveal').addEventListener('click', revealCurrent);
  document.getElementById('btn-info-reveal').addEventListener('click', revealCurrent);

  document.getElementById('btn-editor-delete').addEventListener('click', () => {
    const video = getCurrentVideo();
    if (!video) return;
    openConfirmModal({
      title: 'Move Video to Recycle Bin?',
      message: `"${video.filename}" will be sent to the Windows Recycle Bin (you can restore it from there if needed).`,
      confirmLabel: 'Move to Recycle Bin',
      danger: true,
      onConfirm: async () => {
        try {
          pauseAndRelease();
          await new Promise((r) => setTimeout(r, 80));
          await api.deleteVideo(video.id, true);
          state.videos = state.videos.filter((v) => v.id !== video.id);
          state.currentVideoId = null;
          emit('library-updated');
          onBackToLibrary();
          showToast('Moved video to Recycle Bin', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
    });
  });

  // Video element events
  videoEl.addEventListener('click', () => togglePlay());
  videoEl.addEventListener('dblclick', () => toggleFullscreen());

  videoEl.addEventListener('play', () => {
    iconPlay.classList.add('hidden');
    iconPause.classList.remove('hidden');
    startPlayheadLoop();
  });

  videoEl.addEventListener('pause', () => {
    iconPlay.classList.remove('hidden');
    iconPause.classList.add('hidden');
    stopPlayheadLoop();
    const v = getCurrentVideo();
    if (v && videoEl.currentTime > 0) {
      savePositionDebounced(v.id, videoEl.currentTime);
    }
  });

  videoEl.addEventListener('timeupdate', () => {
    updatePlayheadUI();
    const v = getCurrentVideo();
    if (v && !videoEl.paused && videoEl.currentTime > 0) {
      savePositionDebounced(v.id, videoEl.currentTime);
    }
  });

  videoEl.addEventListener('loadedmetadata', () => {
    fallbackBanner.classList.add('hidden');
    const dur = getEffectiveDuration();
    if (state.clipOut <= state.clipIn || state.clipOut > dur) {
      state.clipIn = 0;
      state.clipOut = dur > 30 ? 30 : dur;
    }
    updateSelectionReadout();
    updatePlayheadUI();
  });

  videoEl.addEventListener('error', () => {
    if (!videoEl.getAttribute('src')) return;
    if (!usingPreviewFallback) {
      fallbackBanner.classList.remove('hidden');
    }
  });

  // Fallback actions
  document.getElementById('btn-use-preview').addEventListener('click', () => {
    const v = getCurrentVideo();
    if (!v) return;
    usingPreviewFallback = true;
    fallbackBanner.classList.add('hidden');
    videoEl.src = `/api/videos/${encodeURIComponent(v.id)}/preview?t=0`;
    videoEl.play().catch(() => {});
    showToast('Streaming live-transcoded preview', 'info');
  });

  document.getElementById('btn-remux-mp4').addEventListener('click', async () => {
    const v = getCurrentVideo();
    if (!v) return;
    try {
      await api.startExport({
        videoId: v.id,
        name: `${v.title}_mp4`,
        start: 0,
        end: getEffectiveDuration(),
        mode: 'remux',
      });
      showToast('Started lossless MP4 remux (see Exports)', 'info');
      pollExports();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Transport controls
  document.getElementById('btn-play-pause').addEventListener('click', togglePlay);
  document.getElementById('btn-skip-back').addEventListener('click', () =>
    skipBy(-(state.settings.skipStepSeconds || 5))
  );
  document.getElementById('btn-skip-fwd').addEventListener('click', () =>
    skipBy(state.settings.skipStepSeconds || 5)
  );
  document.getElementById('btn-frame-back').addEventListener('click', () => frameStep(-1));
  document.getElementById('btn-frame-fwd').addEventListener('click', () => frameStep(1));

  document.getElementById('btn-set-in').addEventListener('click', setInHere);
  document.getElementById('btn-set-out').addEventListener('click', setOutHere);
  document.getElementById('selection-readout').addEventListener('click', () => {
    seekTo(state.clipIn);
    showOsd(`Jumped to In ${formatTimeTenths(state.clipIn)}`);
  });
  btnLoop.addEventListener('click', toggleLoop);
  document.getElementById('btn-add-marker-quick').addEventListener('click', () => addMarkerAtPlayhead());

  speedSelect.addEventListener('change', () => {
    videoEl.playbackRate = Number(speedSelect.value) || 1;
    showOsd(`${videoEl.playbackRate}x`);
  });

  volumeSlider.addEventListener('input', () => {
    videoEl.volume = Number(volumeSlider.value);
    if (videoEl.volume > 0 && videoEl.muted) videoEl.muted = false;
    btnMute.classList.toggle('active', videoEl.muted);
  });

  btnMute.addEventListener('click', toggleMute);
  document.getElementById('btn-screenshot').addEventListener('click', takeScreenshot);
  document.getElementById('btn-fullscreen').addEventListener('click', toggleFullscreen);

  // Timeline zoom helpers
  document.getElementById('btn-zoom-fit').addEventListener('click', () => timeline.fitAll());
  document.getElementById('btn-zoom-clip').addEventListener('click', () =>
    timeline.zoomToRange(state.clipIn, state.clipOut)
  );

  // Inspector tabs
  document.querySelectorAll('.inspector-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.inspectorTab = tab.dataset.tab;
      document.querySelectorAll('.inspector-tab').forEach((t) =>
        t.classList.toggle('active', t.dataset.tab === state.inspectorTab)
      );
      document.querySelectorAll('.inspector-pane').forEach((p) =>
        p.classList.toggle('active', p.id === `pane-${state.inspectorTab}`)
      );
    });
  });

  // Clips & Export buttons
  document.getElementById('btn-save-clip').addEventListener('click', saveCurrentClip);
  document.getElementById('btn-export-now').addEventListener('click', exportCurrentRange);
  btnExportAll.addEventListener('click', exportAllClips);

  // Tags & Notes in Info tab
  const addTagFromInput = async () => {
    const video = getCurrentVideo();
    if (!video) return;
    const raw = infoTagInput.value.trim().toLowerCase();
    if (!raw) return;
    const newTags = [...new Set([...(video.tags || []), ...raw.split(',').map((t) => t.trim()).filter(Boolean)])];
    infoTagInput.value = '';
    try {
      const res = await api.updateVideo(video.id, { tags: newTags });
      upsertVideoInState(res.video);
      state.tags = res.tags;
      emit('video-updated', res.video);
      renderInfoTab();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  document.getElementById('btn-add-tag').addEventListener('click', addTagFromInput);
  infoTagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTagFromInput();
    }
  });

  const saveNotesDebounced = debounce(async () => {
    const video = getCurrentVideo();
    if (!video) return;
    try {
      const res = await api.updateVideo(video.id, { notes: infoNotes.value });
      upsertVideoInState(res.video);
      emit('library-updated');
    } catch {}
  }, 450);
  infoNotes.addEventListener('input', saveNotesDebounced);

  // Markers tab
  const addMarkerFromInput = () => {
    const label = markerLabelInput.value.trim();
    markerLabelInput.value = '';
    addMarkerAtPlayhead(label);
  };
  document.getElementById('btn-add-marker').addEventListener('click', addMarkerFromInput);
  markerLabelInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addMarkerFromInput();
  });

  // Exports page
  document.getElementById('btn-open-exports-dir').addEventListener('click', async () => {
    if (!state.settings.exportDir) return;
    try {
      await api.revealPath(state.settings.exportDir);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  on('video-updated', (v) => {
    if (v && v.id === state.currentVideoId) {
      renderEditorChrome();
      renderInfoTab();
      renderClipsList();
      renderMarkersList();
    }
  });

  on('settings-updated', () => {
    if (state.settings.defaultExportMode) {
      exportModeSelect.value = state.settings.defaultExportMode;
    }
    renderExportsView();
  });

  return {
    openVideo,
    pauseAndRelease,
    togglePlay,
    skipBy,
    frameStep,
    setInHere,
    setOutHere,
    saveCurrentClip,
    exportCurrentRange,
    toggleLoop,
    addMarkerAtPlayhead,
    takeScreenshot,
    toggleMute,
    toggleFullscreen,
    stepSpeed,
    focusTitle: () => {
      titleInput.focus();
      titleInput.select();
    },
    pollExports,
    renderExportsView,
  };
}

function loadVideoSource(video, seekTime = 0, autoPlay = false) {
  usingPreviewFallback = false;
  fallbackBanner.classList.add('hidden');
  videoEl.src = `/api/videos/${encodeURIComponent(video.id)}/stream?v=${video.updatedAt || 0}`;
  videoEl.playbackRate = Number(speedSelect.value) || 1;
  videoEl.load();
  if (seekTime > 0) {
    const onLoaded = () => {
      videoEl.removeEventListener('loadedmetadata', onLoaded);
      if (seekTime < (videoEl.duration || Infinity) - 1) {
        videoEl.currentTime = seekTime;
      }
      if (autoPlay) videoEl.play().catch(() => {});
    };
    videoEl.addEventListener('loadedmetadata', onLoaded);
  } else if (autoPlay) {
    videoEl.play().catch(() => {});
  }
}

export async function openVideo(videoId) {
  state.currentVideoId = videoId;
  state.selectedClipId = null;
  state.waveform = null;

  let video = getCurrentVideo();
  if (!video) return;

  // Enable Studio nav tab & update label
  const navEditor = document.getElementById('nav-editor');
  navEditor.disabled = false;
  document.getElementById('nav-editor-title').textContent = video.title;

  // Apply default export mode from settings
  if (state.settings.defaultExportMode) {
    exportModeSelect.value = state.settings.defaultExportMode;
  }

  // Ensure fresh probe info from backend
  try {
    const res = await api.getVideo(videoId);
    if (res.video) {
      upsertVideoInState(res.video);
      video = res.video;
    }
  } catch {}

  const dur = video.probe?.duration || 0;
  state.clipIn = 0;
  state.clipOut = dur > 30 ? 30 : dur;
  clipNameInput.value = '';
  state.loopClip = false;
  btnLoop.classList.remove('active');

  const resumeAt =
    video.lastPosition && dur > 5 && video.lastPosition > 2 && video.lastPosition < dur - 3
      ? video.lastPosition
      : 0;

  loadVideoSource(video, resumeAt, false);
  timeline.fitAll();
  timeline.setData({
    duration: dur,
    currentTime: resumeAt,
    clipIn: state.clipIn,
    clipOut: state.clipOut,
    clips: video.clips || [],
    selectedClipId: null,
    markers: video.markers || [],
    peaks: [],
  });

  renderEditorChrome();
  renderAudioTrackOptions(video);
  renderClipsList();
  renderInfoTab();
  renderMarkersList();
  updateSelectionReadout();

  // Load waveform peaks asynchronously in background
  waveformStatus.textContent = 'Analyzing audio...';
  const reqId = video.id;
  api
    .getWaveform(reqId)
    .then((wf) => {
      if (state.currentVideoId !== reqId) return;
      state.waveform = wf;
      waveformStatus.textContent = '';
      timeline.setData({ peaks: wf.peaks || [] });
    })
    .catch(() => {
      if (state.currentVideoId === reqId) waveformStatus.textContent = '';
    });
}

function pauseAndRelease() {
  try {
    videoEl.pause();
  } catch {}
  stopPlayheadLoop();
}

function navigateAdjacent(delta, onOpenVideo) {
  const list = getFilteredVideos();
  const idx = list.findIndex((v) => v.id === state.currentVideoId);
  if (idx === -1) return;
  const next = list[idx + delta];
  if (next) {
    onOpenVideo(next.id);
  }
}

function renderEditorChrome() {
  const video = getCurrentVideo();
  if (!video) return;
  titleInput.value = video.title;
  filenameEl.textContent = video.customTitle ? video.filename : '';
  document.getElementById('nav-editor-title').textContent = video.title;

  btnFav.classList.toggle('active', Boolean(video.favorite));
  btnFav.querySelector('polygon')?.setAttribute('fill', video.favorite ? 'currentColor' : 'none');
  btnReviewed.classList.toggle('btn-secondary', Boolean(video.reviewed));
  btnReviewed.textContent = video.reviewed ? '✓ Reviewed' : 'Mark Reviewed';

  const list = getFilteredVideos();
  const idx = list.findIndex((v) => v.id === video.id);
  btnPrev.disabled = idx <= 0;
  btnNext.disabled = idx === -1 || idx >= list.length - 1;
}

function renderAudioTrackOptions(video) {
  const tracks = video.probe?.audioTracks || [];
  const opts = [];
  if (tracks.length > 1) {
    opts.push(`<option value="mix">Mix all ${tracks.length} tracks (Recommended)</option>`);
    opts.push(`<option value="all">Keep all ${tracks.length} tracks separate</option>`);
    tracks.forEach((t, i) => {
      const label = `${t.title || `Track ${i + 1}`} (${t.codec}, ${t.channels}ch)`;
      opts.push(`<option value="track:${i}">Only Track ${i + 1}: ${escapeHtml(label)}</option>`);
    });
    opts.push(`<option value="none">No audio (Muted)</option>`);
  } else if (tracks.length === 1) {
    opts.push(`<option value="mix">Include audio (${escapeHtml(tracks[0].codec)})</option>`);
    opts.push(`<option value="none">No audio (Muted)</option>`);
  } else {
    opts.push(`<option value="none">No audio track</option>`);
  }
  exportAudioSelect.innerHTML = opts.join('');
}

function renderClipsList() {
  const video = getCurrentVideo();
  if (!video) return;
  const clips = video.clips || [];
  tabClipsCount.textContent = String(clips.length);
  btnExportAll.classList.toggle('hidden', clips.length < 2);
  btnExportAll.textContent = `Export All (${clips.length})`;

  timeline?.setData({ clips, selectedClipId: state.selectedClipId });

  if (clips.length === 0) {
    clipListEl.innerHTML = `
      <div class="muted" style="font-size:12.5px;text-align:center;padding:18px 8px">
        Set <kbd>[</kbd> In and <kbd>]</kbd> Out points, then press <kbd>C</kbd> to queue clips for batch export — or hit <kbd>E</kbd> to export immediately.
      </div>
    `;
    return;
  }

  clipListEl.innerHTML = clips
    .map((c) => {
      const dur = Math.max(0, c.end - c.start);
      const isSelected = c.id === state.selectedClipId;
      return `
        <div class="clip-item ${isSelected ? 'selected' : ''}" data-clip-id="${escapeHtml(c.id)}">
          <div class="clip-item-top">
            <input type="text" class="clip-item-name" value="${escapeHtml(c.name)}" data-clip-rename="${escapeHtml(c.id)}" />
            ${c.exportedCount > 0 ? `<span class="clip-exported-pill">Exported</span>` : ''}
          </div>
          <div class="clip-item-range">
            <span>${formatTimeTenths(c.start)} &rarr; ${formatTimeTenths(c.end)}</span>
            <strong style="color:var(--accent)">${formatShortDuration(dur)}</strong>
          </div>
          <div class="clip-item-actions">
            <button class="btn btn-ghost btn-xs" data-clip-act="select" title="Load handles & preview">Preview</button>
            <button class="btn btn-primary btn-xs" data-clip-act="export" title="Export this clip">Export</button>
            ${
              c.lastExportPath
                ? `<button class="btn btn-ghost btn-xs" data-clip-act="reveal" title="Reveal last exported file">Reveal</button>`
                : ''
            }
            <button class="icon-btn danger" style="margin-left:auto;height:24px;min-width:24px" data-clip-act="delete" title="Remove clip">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');

  clipListEl.querySelectorAll('[data-clip-rename]').forEach((input) => {
    const commit = async () => {
      const clipId = input.dataset.clipRename;
      const val = input.value.trim();
      if (!val) return;
      try {
        const res = await api.updateClip(video.id, clipId, { name: val });
        upsertVideoInState(res.video);
        timeline.setData({ clips: res.video.clips });
      } catch {}
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
    });
  });

  clipListEl.querySelectorAll('[data-clip-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.clipAct;
      const clipId = btn.closest('[data-clip-id]').dataset.clipId;
      const clip = (getCurrentVideo()?.clips || []).find((c) => c.id === clipId);
      if (!clip) return;

      if (act === 'select') {
        selectClip(clip, true);
      } else if (act === 'export') {
        await startSingleClipExport(clip);
      } else if (act === 'reveal' && clip.lastExportPath) {
        try {
          await api.revealPath(clip.lastExportPath);
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (act === 'delete') {
        try {
          const res = await api.deleteClip(video.id, clip.id);
          upsertVideoInState(res.video);
          if (state.selectedClipId === clip.id) state.selectedClipId = null;
          emit('library-updated');
          renderClipsList();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  });
}

function selectClip(clip, autoPlay = false) {
  state.selectedClipId = clip.id;
  state.clipIn = clip.start;
  state.clipOut = clip.end;
  clipNameInput.value = clip.name;
  updateSelectionReadout();
  renderClipsList();
  seekTo(clip.start);
  timeline.zoomToRange(clip.start, clip.end);
  if (autoPlay) {
    state.loopClip = true;
    btnLoop.classList.add('active');
    videoEl.play().catch(() => {});
  }
}

function renderInfoTab() {
  const video = getCurrentVideo();
  if (!video) return;

  infoTitle.value = video.title;
  infoFilepath.textContent = video.path;
  infoNotes.value = video.notes || '';

  // Tags
  infoTagsList.innerHTML =
    (video.tags || []).length === 0
      ? `<span class="muted" style="font-size:12px">No tags yet</span>`
      : video.tags
          .map(
            (t) => `
        <span class="tag-pill-removable">
          #${escapeHtml(t)}
          <button data-remove-tag="${escapeHtml(t)}" title="Remove tag">&times;</button>
        </span>
      `
          )
          .join('');

  infoTagsList.querySelectorAll('[data-remove-tag]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = (video.tags || []).filter((t) => t !== btn.dataset.removeTag);
      try {
        const res = await api.updateVideo(video.id, { tags: next });
        upsertVideoInState(res.video);
        state.tags = res.tags;
        emit('video-updated', res.video);
        renderInfoTab();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  allTagsDatalist.innerHTML = (state.tags || [])
    .map((item) => `<option value="${escapeHtml(item.tag)}"></option>`)
    .join('');

  // Media metadata
  const p = video.probe;
  if (!p) {
    infoMediaMeta.innerHTML = `<span class="muted">Probing technical details...</span>`;
    return;
  }

  const audioDesc =
    p.audioTracks && p.audioTracks.length > 0
      ? p.audioTracks
          .map((a, i) => `Track ${i + 1}: ${a.title} (${a.codec}, ${a.channels}ch)`)
          .join('<br/>')
      : 'None';

  infoMediaMeta.innerHTML = `
    <div style="font-weight:700;font-size:12px;color:var(--text-1)">Technical Details</div>
    <div class="meta-grid">
      <div class="meta-kv"><span>Resolution</span><strong>${p.width} &times; ${p.height}</strong></div>
      <div class="meta-kv"><span>Frame Rate</span><strong>${p.fps} fps</strong></div>
      <div class="meta-kv"><span>Video Codec</span><strong>${escapeHtml(p.videoCodec)}</strong></div>
      <div class="meta-kv"><span>File Size</span><strong>${formatBytes(video.size)}</strong></div>
      <div class="meta-kv"><span>Bitrate</span><strong>${p.bitrate ? `${(p.bitrate / 1e6).toFixed(1)} Mbps` : '—'}</strong></div>
      <div class="meta-kv"><span>Container</span><strong>${escapeHtml((video.ext || '').replace('.', '').toUpperCase())}</strong></div>
    </div>
    <div class="meta-kv" style="margin-top:4px">
      <span>Audio Tracks (${p.audioTracks?.length || 0})</span>
      <div style="color:var(--text-1);font-size:11.5px;margin-top:2px">${audioDesc}</div>
    </div>
    ${
      video.ext === '.mkv'
        ? `<button class="btn btn-secondary btn-xs" id="btn-info-remux" style="margin-top:6px;align-self:flex-start">Remux MKV &rarr; MP4 (Lossless)</button>`
        : ''
    }
  `;

  const remuxBtn = infoMediaMeta.querySelector('#btn-info-remux');
  if (remuxBtn) {
    remuxBtn.onclick = async () => {
      try {
        await api.startExport({
          videoId: video.id,
          name: `${video.title}_remux`,
          start: 0,
          end: getEffectiveDuration(),
          mode: 'remux',
        });
        showToast('Started lossless MKV -> MP4 remux', 'info');
        pollExports();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }
}

function renderMarkersList() {
  const video = getCurrentVideo();
  if (!video) return;
  const markers = video.markers || [];
  tabMarkersCount.textContent = String(markers.length);
  timeline?.setData({ markers });

  if (markers.length === 0) {
    markerListEl.innerHTML = `
      <div class="muted" style="font-size:12.5px;text-align:center;padding:18px 8px">
        Press <kbd>M</kbd> while watching to drop quick bookmarks on interesting moments.
      </div>
    `;
    return;
  }

  markerListEl.innerHTML = markers
    .map(
      (m) => `
      <div class="marker-item" data-marker-id="${escapeHtml(m.id)}">
        <span class="marker-time">${formatTimeTenths(m.time)}</span>
        <span class="marker-label" title="${escapeHtml(m.label)}">${escapeHtml(m.label)}</span>
        <button class="btn btn-ghost btn-xs" data-mk-act="in" title="Set Clip In here">[</button>
        <button class="btn btn-ghost btn-xs" data-mk-act="out" title="Set Clip Out here">]</button>
        <button class="icon-btn danger" style="height:24px;min-width:24px" data-mk-act="del" title="Delete marker">&times;</button>
      </div>
    `
    )
    .join('');

  markerListEl.querySelectorAll('.marker-item').forEach((row) => {
    const id = row.dataset.markerId;
    const marker = markers.find((m) => m.id === id);
    if (!marker) return;

    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-mk-act]')) return;
      seekTo(marker.time);
    });

    row.querySelectorAll('[data-mk-act]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const act = btn.dataset.mkAct;
        if (act === 'in') {
          state.clipIn = marker.time;
          if (state.clipOut <= state.clipIn) {
            state.clipOut = Math.min(getEffectiveDuration(), state.clipIn + 15);
          }
          updateSelectionReadout();
        } else if (act === 'out') {
          state.clipOut = marker.time;
          if (state.clipIn >= state.clipOut) {
            state.clipIn = Math.max(0, state.clipOut - 15);
          }
          updateSelectionReadout();
        } else if (act === 'del') {
          try {
            const res = await api.deleteMarker(video.id, id);
            upsertVideoInState(res.video);
            renderMarkersList();
          } catch (err) {
            showToast(err.message, 'error');
          }
        }
      });
    });
  });
}

// ---------- Playback & Editing Actions ----------
function seekTo(seconds) {
  const dur = getEffectiveDuration();
  const clamped = Math.max(0, Math.min(dur || 0, seconds));
  videoEl.currentTime = clamped;
  updatePlayheadUI();
}

function togglePlay() {
  if (!videoEl.getAttribute('src')) return;
  if (videoEl.paused || videoEl.ended) {
    if (state.loopClip && (videoEl.currentTime < state.clipIn || videoEl.currentTime >= state.clipOut)) {
      videoEl.currentTime = state.clipIn;
    }
    videoEl.play().catch(() => {});
  } else {
    videoEl.pause();
  }
}

function skipBy(delta) {
  seekTo((videoEl.currentTime || 0) + delta);
  showOsd(`${delta > 0 ? '+' : ''}${delta}s`);
}

function frameStep(dir) {
  videoEl.pause();
  const step = 1 / getEffectiveFps();
  seekTo((videoEl.currentTime || 0) + dir * step);
  showOsd(dir > 0 ? '+1 frame' : '-1 frame');
}

function setInHere() {
  const t = videoEl.currentTime || 0;
  const dur = getEffectiveDuration();
  state.clipIn = t;
  state.selectedClipId = null;
  if (state.clipOut <= state.clipIn + 0.1) {
    state.clipOut = Math.min(dur, state.clipIn + 15);
  }
  updateSelectionReadout();
  renderClipsList();
  showOsd(`IN  ${formatTimeTenths(state.clipIn)}`);
}

function setOutHere() {
  const t = videoEl.currentTime || 0;
  state.clipOut = t;
  state.selectedClipId = null;
  if (state.clipIn >= state.clipOut - 0.1) {
    state.clipIn = Math.max(0, state.clipOut - 15);
  }
  updateSelectionReadout();
  renderClipsList();
  showOsd(`OUT  ${formatTimeTenths(state.clipOut)}`);
}

function toggleLoop() {
  state.loopClip = !state.loopClip;
  btnLoop.classList.toggle('active', state.loopClip);
  showOsd(state.loopClip ? 'Loop Clip: ON' : 'Loop Clip: OFF');
}

function toggleMute() {
  videoEl.muted = !videoEl.muted;
  btnMute.classList.toggle('active', videoEl.muted);
  showOsd(videoEl.muted ? 'Muted' : 'Unmuted');
}

function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    videoStage.requestFullscreen?.().catch(() => {});
  }
}

function stepSpeed(delta) {
  const speeds = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
  const cur = videoEl.playbackRate || 1;
  let idx = speeds.findIndex((s) => Math.abs(s - cur) < 0.05);
  if (idx === -1) idx = 3;
  idx = Math.max(0, Math.min(speeds.length - 1, idx + delta));
  const next = speeds[idx];
  videoEl.playbackRate = next;
  speedSelect.value = String(next);
  showOsd(`${next}x`);
}

async function takeScreenshot() {
  const video = getCurrentVideo();
  if (!video) return;
  try {
    const res = await api.screenshot(video.id, videoEl.currentTime || 0);
    showToast('Saved full-res screenshot', 'success', {
      actionLabel: 'Reveal',
      onAction: () => api.revealPath(res.outputPath),
    });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function addMarkerAtPlayhead(label = '') {
  const video = getCurrentVideo();
  if (!video) return;
  try {
    const t = videoEl.currentTime || 0;
    const res = await api.addMarker(video.id, {
      time: t,
      label: label || `Moment @ ${formatTimeTenths(t)}`,
    });
    upsertVideoInState(res.video);
    renderMarkersList();
    showOsd(`Marker @ ${formatTimeTenths(t)}`);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function saveCurrentClip() {
  const video = getCurrentVideo();
  if (!video) return;
  if (state.clipOut <= state.clipIn + 0.05) {
    showToast('Set an In and Out range first ( [ and ] )', 'error');
    return;
  }
  const suggestedName =
    clipNameInput.value.trim() ||
    `${video.title} - Clip ${(video.clips?.length || 0) + 1}`;
  try {
    const res = await api.addClip(video.id, {
      name: suggestedName,
      start: state.clipIn,
      end: state.clipOut,
      audioMode: exportAudioSelect.value,
    });
    upsertVideoInState(res.video);
    state.selectedClipId = res.clip.id;
    clipNameInput.value = '';
    emit('library-updated');
    renderClipsList();
    showToast(`Queued "${res.clip.name}"`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function exportCurrentRange() {
  const video = getCurrentVideo();
  if (!video) return;
  if (state.clipOut <= state.clipIn + 0.05) {
    showToast('Set an In and Out range first ( [ and ] )', 'error');
    return;
  }
  const name = clipNameInput.value.trim() || undefined;
  try {
    await api.startExport({
      videoId: video.id,
      clipId: state.selectedClipId || null,
      name,
      start: state.clipIn,
      end: state.clipOut,
      mode: exportModeSelect.value,
      audioMode: exportAudioSelect.value,
    });
    showToast('Export started!', 'info');
    pollExports();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function startSingleClipExport(clip) {
  const video = getCurrentVideo();
  if (!video) return;
  try {
    await api.startExport({
      videoId: video.id,
      clipId: clip.id,
      name: clip.name,
      start: clip.start,
      end: clip.end,
      mode: exportModeSelect.value,
      audioMode: clip.audioMode || exportAudioSelect.value,
    });
    showToast(`Exporting "${clip.name}"...`, 'info');
    pollExports();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function exportAllClips() {
  const video = getCurrentVideo();
  if (!video || !video.clips || video.clips.length === 0) return;
  try {
    const items = video.clips.map((c) => ({
      videoId: video.id,
      clipId: c.id,
      name: c.name,
      start: c.start,
      end: c.end,
      audioMode: c.audioMode || exportAudioSelect.value,
    }));
    await api.startBatchExport({
      items,
      mode: exportModeSelect.value,
      audioMode: exportAudioSelect.value,
    });
    showToast(`Queued ${items.length} clips for export`, 'info');
    pollExports();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ---------- Exports Polling & View ----------
export async function pollExports() {
  clearTimeout(exportPollTimer);
  try {
    const res = await api.listExports();
    state.activeExports = res.jobs || [];
    state.recentExports = res.recentExports || [];

    // Notify on newly completed or errored jobs
    let shouldRefreshVideo = false;
    for (const job of state.activeExports) {
      if ((job.status === 'done' || job.status === 'error') && !knownCompletedExports.has(job.id)) {
        knownCompletedExports.add(job.id);
        if (job.status === 'done') {
          shouldRefreshVideo = true;
          showToast(`Exported "${job.clipName}" (${formatBytes(job.outputSize)})`, 'success', {
            actionLabel: 'Reveal',
            onAction: () => api.revealPath(job.outputPath),
            duration: 6500,
          });
        } else {
          showToast(`Export failed: ${job.error || 'FFmpeg error'}`, 'error', { duration: 6000 });
        }
      }
    }

    if (shouldRefreshVideo && state.currentVideoId) {
      api
        .getVideo(state.currentVideoId)
        .then((r) => {
          if (r.video) {
            upsertVideoInState(r.video);
            renderClipsList();
          }
        })
        .catch(() => {});
    }

    renderExportsView();

    const hasActive = state.activeExports.some((j) => j.status === 'running' || j.status === 'queued');
    if (hasActive) {
      exportPollTimer = setTimeout(pollExports, 600);
    }
  } catch {
    // Ignore transient errors
  }
}

const MODE_LABELS = {
  fast: 'Fast Lossless',
  accurate: 'Accurate MP4',
  discord10: 'Discord 10 MB',
  discord25: 'Discord 25 MB',
  remux: 'Remux MP4',
};

export function renderExportsView() {
  const running = state.activeExports.filter((j) => j.status === 'running' || j.status === 'queued');
  if (running.length > 0) {
    navExportBadge.textContent = `${running.length}`;
    navExportBadge.classList.remove('hidden');
    navExportBadge.classList.add('running');
  } else if (state.recentExports.length > 0) {
    navExportBadge.textContent = `${state.recentExports.length}`;
    navExportBadge.classList.remove('hidden', 'running');
  } else {
    navExportBadge.classList.add('hidden');
  }

  exportsDirLabel.textContent = state.settings.exportNextToSource
    ? 'Exporting next to each source video'
    : `Saving to: ${state.settings.exportDir || ''}`;

  // Active & session jobs
  if (state.activeExports.length === 0) {
    activeExportsList.innerHTML = `<div class="muted" style="font-size:12.5px">No export jobs started in this session yet.</div>`;
  } else {
    activeExportsList.innerHTML = state.activeExports
      .map(
        (j) => `
      <div class="export-job-row">
        <div class="export-job-top">
          <div>
            <div class="export-job-title">${escapeHtml(j.clipName)}</div>
            <div class="export-job-meta">
              <span>${escapeHtml(MODE_LABELS[j.mode] || j.mode)}</span>
              <span>${formatShortDuration(j.duration)}</span>
              ${j.speed ? `<span>Speed ${escapeHtml(j.speed)}</span>` : ''}
              ${j.outputSize ? `<span>${formatBytes(j.outputSize)}</span>` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="status-pill status-${escapeHtml(j.status)}">${escapeHtml(j.status === 'running' ? `${j.progress}%` : j.status)}</span>
            ${
              j.status === 'running' || j.status === 'queued'
                ? `<button class="btn btn-danger btn-xs" data-cancel-job="${escapeHtml(j.id)}">Cancel</button>`
                : ''
            }
            ${
              j.status === 'done'
                ? `<button class="btn btn-secondary btn-xs" data-reveal-path="${escapeHtml(j.outputPath)}">Reveal</button>`
                : ''
            }
          </div>
        </div>
        ${
          j.status === 'running' || j.status === 'queued'
            ? `<div class="progress-track"><div class="progress-fill" style="width:${Math.max(3, j.progress)}%"></div></div>`
            : ''
        }
        ${j.error ? `<div style="color:#f87171;font-size:12px">${escapeHtml(j.error)}</div>` : ''}
      </div>
    `
      )
      .join('');

    activeExportsList.querySelectorAll('[data-cancel-job]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.cancelExport(btn.dataset.cancelJob);
          pollExports();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    activeExportsList.querySelectorAll('[data-reveal-path]').forEach((btn) => {
      btn.addEventListener('click', () => api.revealPath(btn.dataset.revealPath).catch((e) => showToast(e.message, 'error')));
    });
  }

  // Recent exports history
  if (state.recentExports.length === 0) {
    recentExportsList.innerHTML = `<div class="muted" style="font-size:12.5px">Exported clips will appear here for quick access.</div>`;
  } else {
    recentExportsList.innerHTML = state.recentExports
      .map(
        (item) => `
      <div class="export-job-row">
        <div class="export-job-top">
          <div style="min-width:0;flex:1">
            <div class="export-job-title">${escapeHtml(item.clipName)}</div>
            <div class="export-job-meta">
              <span>${escapeHtml(MODE_LABELS[item.mode] || item.mode)}</span>
              <span>${formatShortDuration(item.duration)}</span>
              <span>${formatBytes(item.size)}</span>
              <span style="font-family:var(--font-mono);font-size:11px;overflow:hidden;text-overflow:ellipsis">${escapeHtml(item.outputPath)}</span>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button class="btn btn-secondary btn-xs" data-reveal-path="${escapeHtml(item.outputPath)}" ${item.exists === false ? 'disabled' : ''}>
              ${item.exists === false ? 'Missing' : 'Reveal in Explorer'}
            </button>
          </div>
        </div>
      </div>
    `
      )
      .join('');

    recentExportsList.querySelectorAll('[data-reveal-path]').forEach((btn) => {
      btn.addEventListener('click', () => api.revealPath(btn.dataset.revealPath).catch((e) => showToast(e.message, 'error')));
    });
  }
}
