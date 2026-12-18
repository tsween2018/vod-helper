import { api } from './api.js';
import { state, emit, upsertVideoInState } from './state.js';
import { escapeHtml } from './utils.js';

const overlay = document.getElementById('modal-overlay');
const dialog = document.getElementById('modal-dialog');
const toastContainer = document.getElementById('toast-container');

overlay.addEventListener('click', (e) => {
  if (e.target === overlay) closeModal();
});

export function closeModal() {
  overlay.classList.add('hidden');
  dialog.innerHTML = '';
}

export function isModalOpen() {
  return !overlay.classList.contains('hidden');
}

export function showToast(message, type = 'info', { actionLabel = null, onAction = null, duration = 4200 } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.className = 'btn btn-secondary btn-xs';
    btn.textContent = actionLabel;
    btn.addEventListener('click', () => {
      onAction();
      el.remove();
    });
    el.appendChild(btn);
  }
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function openConfirmModal({ title, message, confirmLabel = 'Confirm', danger = false, onConfirm }) {
  dialog.innerHTML = `
    <div class="modal-header">
      <h3>${escapeHtml(title)}</h3>
      <button class="icon-btn" id="modal-close">&times;</button>
    </div>
    <div class="modal-body">
      <p style="margin:0;color:var(--text-1)">${escapeHtml(message)}</p>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="modal-cancel">Cancel</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="modal-ok">${escapeHtml(confirmLabel)}</button>
    </div>
  `;
  overlay.classList.remove('hidden');
  dialog.querySelector('#modal-close').onclick = closeModal;
  dialog.querySelector('#modal-cancel').onclick = closeModal;
  dialog.querySelector('#modal-ok').onclick = async () => {
    closeModal();
    await onConfirm?.();
  };
}

export function openQuickTitleModal(video) {
  dialog.innerHTML = `
    <div class="modal-header">
      <h3>Edit Title &amp; Reminder</h3>
      <button class="icon-btn" id="modal-close">&times;</button>
    </div>
    <div class="modal-body">
      <div class="form-field">
        <label for="qt-title">Display Title</label>
        <input type="text" id="qt-title" class="text-input full" value="${escapeHtml(video.title)}" />
        <span class="muted" style="font-size:11.5px">Actual file: ${escapeHtml(video.filename)}</span>
      </div>
      <div class="form-field">
        <label for="qt-tags">Tags (comma separated)</label>
        <input type="text" id="qt-tags" class="text-input full" value="${escapeHtml((video.tags || []).join(', '))}" placeholder="clutch, funny, ranked" />
      </div>
      <div class="form-field">
        <label for="qt-notes">Notes</label>
        <textarea id="qt-notes" class="textarea-input" rows="3" placeholder="Quick reminder of what happened in this VOD...">${escapeHtml(video.notes || '')}</textarea>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-secondary" id="qt-rename-disk" style="margin-right:auto">Rename File on Disk...</button>
      <button class="btn btn-ghost" id="modal-cancel">Cancel</button>
      <button class="btn btn-primary" id="modal-save">Save</button>
    </div>
  `;
  overlay.classList.remove('hidden');
  const titleInput = dialog.querySelector('#qt-title');
  titleInput.focus();
  titleInput.select();

  dialog.querySelector('#modal-close').onclick = closeModal;
  dialog.querySelector('#modal-cancel').onclick = closeModal;
  dialog.querySelector('#qt-rename-disk').onclick = () => {
    openRenameFileModal(video);
  };

  const save = async () => {
    const title = titleInput.value.trim();
    const notes = dialog.querySelector('#qt-notes').value;
    const tags = dialog
      .querySelector('#qt-tags')
      .value.split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    try {
      const res = await api.updateVideo(video.id, { title, notes, tags });
      upsertVideoInState(res.video);
      state.tags = res.tags;
      emit('library-updated');
      emit('video-updated', res.video);
      closeModal();
      showToast('Updated video details', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  dialog.querySelector('#modal-save').onclick = save;
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
  });
}

export function openRenameFileModal(video, { onBeforeRename = null, onRenamed = null } = {}) {
  const ext = video.ext || '';
  const currentStem = video.filename.endsWith(ext)
    ? video.filename.slice(0, -ext.length)
    : video.filename;
  const suggested = video.customTitle && video.title ? video.title : currentStem;

  dialog.innerHTML = `
    <div class="modal-header">
      <h3>Rename File on Disk</h3>
      <button class="icon-btn" id="modal-close">&times;</button>
    </div>
    <div class="modal-body">
      <div class="form-field">
        <label>Current File</label>
        <div class="file-path-text">${escapeHtml(video.path)}</div>
      </div>
      <div class="form-field">
        <label for="rf-name">New Filename (extension <code>${escapeHtml(ext)}</code> kept automatically)</label>
        <input type="text" id="rf-name" class="text-input full" value="${escapeHtml(suggested)}" />
      </div>
      <label class="checkbox-row">
        <input type="checkbox" id="rf-sync-title" checked />
        <span>Also set display title to match new filename</span>
      </label>
      <div id="rf-error" class="hidden" style="color:#f87171;font-size:12.5px"></div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="modal-cancel">Cancel</button>
      <button class="btn btn-primary" id="modal-confirm">Rename File</button>
    </div>
  `;
  overlay.classList.remove('hidden');

  const input = dialog.querySelector('#rf-name');
  const errEl = dialog.querySelector('#rf-error');
  const syncBox = dialog.querySelector('#rf-sync-title');
  input.focus();
  input.select();

  dialog.querySelector('#modal-close').onclick = closeModal;
  dialog.querySelector('#modal-cancel').onclick = closeModal;

  const submit = async () => {
    const newName = input.value.trim();
    if (!newName) return;
    errEl.classList.add('hidden');
    const btn = dialog.querySelector('#modal-confirm');
    btn.disabled = true;
    btn.textContent = 'Renaming...';
    try {
      await onBeforeRename?.();
      const res = await api.renameVideoFile(video.id, newName, syncBox.checked);
      upsertVideoInState(res.video);
      emit('library-updated');
      emit('video-updated', res.video);
      await onRenamed?.(res.video);
      closeModal();
      showToast(`Renamed file to ${res.video.filename}`, 'success');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      btn.disabled = false;
      btn.textContent = 'Rename File';
    }
  };

  dialog.querySelector('#modal-confirm').onclick = submit;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
}

export async function addFolderViaPicker() {
  try {
    showToast('Opening folder picker...', 'info', { duration: 2200 });
    const picked = await api.pickFolder();
    if (!picked.path) return false;
    const res = await api.addFolder({ path: picked.path, recursive: true });
    state.folders = res.folders;
    state.videos = res.videos;
    state.tags = res.tags;
    emit('library-updated');
    showToast(`Added folder (${res.scan.total} videos in library)`, 'success');
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  }
}

export function openSettingsModal() {
  const render = () => {
    const s = state.settings;
    const encoders = state.capabilities.encoders || ['libx264'];
    const encoderOptions = [
      { value: 'auto', label: 'Auto (libx264 - universal & fast)' },
      ...encoders.map((e) => ({
        value: e,
        label:
          e === 'libx264'
            ? 'libx264 (CPU - reliable high quality)'
            : e === 'h264_nvenc'
              ? 'h264_nvenc (NVIDIA GPU hardware)'
              : e === 'h264_qsv'
                ? 'h264_qsv (Intel QuickSync hardware)'
                : e === 'h264_amf'
                  ? 'h264_amf (AMD GPU hardware)'
                  : e,
      })),
    ];

    dialog.innerHTML = `
      <div class="modal-header">
        <h3>Folders &amp; Settings</h3>
        <button class="icon-btn" id="modal-close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="form-field">
          <label>Watched Video Folders</label>
          <div style="display:flex;flex-direction:column;gap:6px" id="settings-folders-list">
            ${
              state.folders.length === 0
                ? `<div class="muted" style="font-size:12.5px">No folders added yet.</div>`
                : state.folders
                    .map(
                      (f) => `
                  <div class="folder-manage-row">
                    <div style="min-width:0;flex:1">
                      <div style="font-weight:600">${escapeHtml(f.label)} ${!f.exists ? '<span style="color:#f87171">(missing)</span>' : ''}</div>
                      <div class="folder-manage-path">${escapeHtml(f.path)}</div>
                    </div>
                    <label class="checkbox-row" style="font-size:11.5px;white-space:nowrap">
                      <input type="checkbox" class="folder-rec-toggle" data-id="${escapeHtml(f.id)}" ${f.recursive ? 'checked' : ''} />
                      <span>Subfolders</span>
                    </label>
                    <button class="icon-btn danger folder-del-btn" data-id="${escapeHtml(f.id)}" title="Remove folder">&times;</button>
                  </div>
                `
                    )
                    .join('')
            }
          </div>
          <div style="display:flex;gap:6px;margin-top:8px">
            <input type="text" id="settings-folder-path" class="text-input" style="flex:1" placeholder="Paste folder path, e.g. D:\\Recordings\\OBS" />
            <button class="btn btn-secondary btn-sm" id="btn-settings-add-path">Add Path</button>
            <button class="btn btn-primary btn-sm" id="btn-settings-browse">Browse...</button>
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:2px 0" />

        <div class="form-field">
          <label for="set-export-dir">Default Export Folder</label>
          <div style="display:flex;gap:6px">
            <input type="text" id="set-export-dir" class="text-input" style="flex:1" value="${escapeHtml(s.exportDir || '')}" />
            <button class="btn btn-secondary btn-sm" id="btn-browse-export">Browse...</button>
          </div>
          <label class="checkbox-row" style="margin-top:4px">
            <input type="checkbox" id="set-export-next" ${s.exportNextToSource ? 'checked' : ''} />
            <span>Export clips into the same folder as the source video instead</span>
          </label>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="set-default-mode">Default Export Mode</label>
            <select id="set-default-mode" class="select-input full">
              <option value="accurate" ${s.defaultExportMode === 'accurate' ? 'selected' : ''}>Accurate MP4 (H.264)</option>
              <option value="fast" ${s.defaultExportMode === 'fast' ? 'selected' : ''}>Fast Lossless Cut</option>
              <option value="discord10" ${s.defaultExportMode === 'discord10' ? 'selected' : ''}>Discord &le; 10 MB</option>
              <option value="discord25" ${s.defaultExportMode === 'discord25' ? 'selected' : ''}>Discord &le; 25 MB</option>
            </select>
          </div>
          <div class="form-field">
            <label for="set-encoder">H.264 Video Encoder</label>
            <select id="set-encoder" class="select-input full">
              ${encoderOptions
                .map(
                  (opt) =>
                    `<option value="${escapeHtml(opt.value)}" ${s.preferredEncoder === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="set-skip-step">J / L Skip Step (seconds)</label>
            <input type="number" id="set-skip-step" class="text-input full" min="1" max="60" value="${Number(s.skipStepSeconds || 5)}" />
          </div>
          <div class="form-field">
            <label for="set-fine-step">Arrow Key Skip (seconds)</label>
            <input type="number" id="set-fine-step" class="text-input full" min="0.5" max="30" step="0.5" value="${Number(s.fineStepSeconds || 2)}" />
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" id="modal-cancel">Close</button>
        <button class="btn btn-primary" id="btn-save-settings">Save Settings</button>
      </div>
    `;

    dialog.querySelector('#modal-close').onclick = closeModal;
    dialog.querySelector('#modal-cancel').onclick = closeModal;

    dialog.querySelector('#btn-settings-browse').onclick = async () => {
      const added = await addFolderViaPicker();
      if (added) render();
    };

    dialog.querySelector('#btn-settings-add-path').onclick = async () => {
      const val = dialog.querySelector('#settings-folder-path').value.trim();
      if (!val) return;
      try {
        const res = await api.addFolder({ path: val, recursive: true });
        state.folders = res.folders;
        state.videos = res.videos;
        state.tags = res.tags;
        emit('library-updated');
        showToast(`Added folder (${res.scan.total} videos)`, 'success');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    dialog.querySelectorAll('.folder-rec-toggle').forEach((cb) => {
      cb.addEventListener('change', async () => {
        try {
          const res = await api.updateFolder(cb.dataset.id, { recursive: cb.checked });
          state.folders = res.folders;
          state.videos = res.videos;
          state.tags = res.tags;
          emit('library-updated');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    dialog.querySelectorAll('.folder-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api.removeFolder(btn.dataset.id);
          state.folders = res.folders;
          state.videos = res.videos;
          state.tags = res.tags;
          if (state.folderFilter === btn.dataset.id) {
            state.folderFilter = null;
            state.folderPathFilter = null;
          }
          emit('library-updated');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    dialog.querySelector('#btn-browse-export').onclick = async () => {
      try {
        const picked = await api.pickFolder(dialog.querySelector('#set-export-dir').value);
        if (picked.path) {
          dialog.querySelector('#set-export-dir').value = picked.path;
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    dialog.querySelector('#btn-save-settings').onclick = async () => {
      try {
        const patch = {
          exportDir: dialog.querySelector('#set-export-dir').value.trim(),
          exportNextToSource: dialog.querySelector('#set-export-next').checked,
          defaultExportMode: dialog.querySelector('#set-default-mode').value,
          preferredEncoder: dialog.querySelector('#set-encoder').value,
          skipStepSeconds: Math.max(1, Number(dialog.querySelector('#set-skip-step').value) || 5),
          fineStepSeconds: Math.max(0.5, Number(dialog.querySelector('#set-fine-step').value) || 2),
        };
        const res = await api.updateSettings(patch);
        state.settings = res.settings;
        emit('settings-updated');
        closeModal();
        showToast('Settings saved', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  };

  render();
  overlay.classList.remove('hidden');
}

export function openShortcutsModal() {
  const rows = [
    ['Play / Pause', 'Space / K'],
    ['Skip Back / Forward', 'J / L'],
    ['Big Skip (±30s)', 'Shift + J / L'],
    ['Fine Seek', '← / →'],
    ['Frame Step Back / Fwd', ', / .'],
    ['Set Clip In Point', '[ or I'],
    ['Set Clip Out Point', '] or O'],
    ['Save Range to Clip Queue', 'C'],
    ['Export Current Range Now', 'E'],
    ['Loop Between In & Out', 'R'],
    ['Add Bookmark Marker', 'M'],
    ['Capture Screenshot PNG', 'S'],
    ['Playback Speed Slower / Faster', '- / ='],
    ['Mute / Unmute', 'V'],
    ['Fullscreen', 'F'],
    ['Edit Video Title', 'F2'],
    ['Search Library', '/'],
    ['Back to Library / Close Modal', 'Esc'],
  ];

  dialog.innerHTML = `
    <div class="modal-header">
      <h3>Keyboard Shortcuts</h3>
      <button class="icon-btn" id="modal-close">&times;</button>
    </div>
    <div class="modal-body">
      <div class="shortcut-grid">
        ${rows
          .map(
            ([label, key]) => `
          <div class="shortcut-row">
            <span>${escapeHtml(label)}</span>
            <kbd>${escapeHtml(key)}</kbd>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-primary" id="modal-ok">Got it</button>
    </div>
  `;
  overlay.classList.remove('hidden');
  dialog.querySelector('#modal-close').onclick = closeModal;
  dialog.querySelector('#modal-ok').onclick = closeModal;
}
