import { api } from './api.js';
import {
  state,
  on,
  emit,
  getFilteredVideos,
  upsertVideoInState,
  normalizePathSlash,
  saveExpandedMap,
} from './state.js';
import {
  escapeHtml,
  formatDurationBadge,
  formatBytes,
  formatDate,
  formatResolution,
} from './utils.js';
import {
  showToast,
  openQuickTitleModal,
  addFolderViaPicker,
  openSettingsModal,
} from './modals.js';

const smartFiltersEl = document.getElementById('smart-filters');
const folderFiltersEl = document.getElementById('folder-filters');
const tagFiltersEl = document.getElementById('tag-filters');
const breadcrumbEl = document.getElementById('library-breadcrumb');
const contentEl = document.getElementById('library-content');
const searchInput = document.getElementById('library-search');
const searchClear = document.getElementById('library-search-clear');
const sortSelect = document.getElementById('library-sort');
const resultCountEl = document.getElementById('library-result-count');
const btnGrid = document.getElementById('btn-layout-grid');
const btnList = document.getElementById('btn-layout-list');
const navVideoCount = document.getElementById('nav-video-count');

export function initLibrary({ onOpenVideo }) {
  document.getElementById('btn-sidebar-add-folder').addEventListener('click', () => {
    addFolderViaPicker();
  });

  searchInput.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    searchClear.classList.toggle('hidden', !state.searchQuery);
    renderLibraryContent(onOpenVideo);
  });

  searchClear.addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    searchClear.classList.add('hidden');
    searchInput.focus();
    renderLibraryContent(onOpenVideo);
  });

  sortSelect.addEventListener('change', () => {
    state.sortBy = sortSelect.value;
    renderLibraryContent(onOpenVideo);
  });

  const setLayout = (layout) => {
    state.layout = layout;
    localStorage.setItem('vodHelper.layout', layout);
    btnGrid.classList.toggle('active', layout === 'grid');
    btnList.classList.toggle('active', layout === 'list');
    renderLibraryContent(onOpenVideo);
  };

  btnGrid.addEventListener('click', () => setLayout('grid'));
  btnList.addEventListener('click', () => setLayout('list'));
  btnGrid.classList.toggle('active', state.layout === 'grid');
  btnList.classList.toggle('active', state.layout === 'list');

  on('library-updated', () => renderLibrary(onOpenVideo));
  on('video-updated', () => renderLibrary(onOpenVideo));

  return {
    render: () => renderLibrary(onOpenVideo),
    focusSearch: () => {
      searchInput.focus();
      searchInput.select();
    },
  };
}

function renderSidebar(onOpenVideo) {
  const activeVideos = state.videos.filter((v) => !v.missing);
  navVideoCount.textContent = String(activeVideos.length);

  const favCount = activeVideos.filter((v) => v.favorite).length;
  const unreviewedCount = activeVideos.filter((v) => !v.reviewed).length;
  const hasClipsCount = activeVideos.filter((v) => v.clips && v.clips.length > 0).length;

  const smartItems = [
    { id: 'all', label: 'All Videos', count: activeVideos.length },
    { id: 'unreviewed', label: 'Unreviewed', count: unreviewedCount },
    { id: 'favorites', label: 'Favorites', count: favCount },
    { id: 'hasClips', label: 'With Clips', count: hasClipsCount },
  ];

  smartFiltersEl.innerHTML = smartItems
    .map(
      (item) => `
      <button class="sidebar-item ${state.smartFilter === item.id && !state.folderFilter && !state.tagFilter ? 'active' : ''}" data-smart="${item.id}">
        <span class="sidebar-item-label">${escapeHtml(item.label)}</span>
        <span class="sidebar-count">${item.count}</span>
      </button>
    `
    )
    .join('');

  smartFiltersEl.querySelectorAll('.sidebar-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.smartFilter = btn.dataset.smart;
      state.folderFilter = null;
      state.folderPathFilter = null;
      state.tagFilter = null;
      renderLibrary(onOpenVideo);
    });
  });

  // Folders & Subdirectories Tree
  if (state.folders.length === 0) {
    folderFiltersEl.innerHTML = `<div class="muted" style="font-size:12px;padding:4px 8px">No folders yet</div>`;
  } else {
    const roots = buildFolderTree(state.folders, activeVideos);
    folderFiltersEl.innerHTML = roots.map((root) => renderFolderTreeNode(root)).join('');

    folderFiltersEl.querySelectorAll('[data-tree-toggle]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = btn.dataset.treeToggle;
        const defaultOpen = btn.dataset.defaultOpen === 'true';
        const cur =
          key in state.folderTreeExpanded ? Boolean(state.folderTreeExpanded[key]) : defaultOpen;
        state.folderTreeExpanded[key] = !cur;
        saveExpandedMap();
        renderSidebar(onOpenVideo);
      });
    });

    folderFiltersEl.querySelectorAll('[data-folder-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const folderId = btn.dataset.folderId;
        const normPath = btn.dataset.normPath || null;
        const isRoot = btn.dataset.isRoot === 'true';
        const isSame =
          state.folderFilter === folderId &&
          (isRoot ? !state.folderPathFilter : state.folderPathFilter === normPath);

        if (isSame) {
          state.folderFilter = null;
          state.folderPathFilter = null;
        } else {
          state.folderFilter = folderId;
          state.folderPathFilter = isRoot ? null : normPath;
          // Auto-expand clicked folder if it has children so user can drill deeper
          const nodeKey = btn.dataset.nodeKey;
          if (nodeKey && btn.dataset.hasChildren === 'true') {
            state.folderTreeExpanded[nodeKey] = true;
            saveExpandedMap();
          }
        }
        renderLibrary(onOpenVideo);
      });
    });
  }

  // Tags
  if (!state.tags || state.tags.length === 0) {
    tagFiltersEl.innerHTML = `<div class="muted" style="font-size:12px;padding:2px">Add tags to organize VODs</div>`;
  } else {
    tagFiltersEl.innerHTML = state.tags
      .map(
        ({ tag, count }) => `
        <button class="tag-chip ${state.tagFilter === tag ? 'active' : ''}" data-tag="${escapeHtml(tag)}">
          #${escapeHtml(tag)} <span style="opacity:0.65">${count}</span>
        </button>
      `
      )
      .join('');

    tagFiltersEl.querySelectorAll('.tag-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.tag;
        state.tagFilter = state.tagFilter === t ? null : t;
        renderLibrary(onOpenVideo);
      });
    });
  }
}

function renderLibraryContent(onOpenVideo) {
  const videos = getFilteredVideos();
  resultCountEl.textContent = `${videos.length} video${videos.length === 1 ? '' : 's'}`;

  if (state.folders.length === 0) {
    contentEl.innerHTML = `
      <div class="empty-state">
        <h3>Add your video folders to get started</h3>
        <p>Point VOD Helper at your OBS, ShadowPlay, Medal, or Videos folders. Your files stay right where they are.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" id="empty-pick-folder">Pick Video Folder...</button>
          <button class="btn btn-secondary" id="empty-open-settings">Open Settings</button>
        </div>
      </div>
    `;
    contentEl.querySelector('#empty-pick-folder').onclick = addFolderViaPicker;
    contentEl.querySelector('#empty-open-settings').onclick = openSettingsModal;
    return;
  }

  if (videos.length === 0) {
    const hasFilter =
      state.searchQuery || state.folderFilter || state.tagFilter || state.smartFilter !== 'all';
    contentEl.innerHTML = `
      <div class="empty-state">
        <h3>${hasFilter ? 'No matching videos' : 'No videos found yet'}</h3>
        <p>${
          hasFilter
            ? 'Try clearing your search or switching filters.'
            : 'Add another folder where your recordings live, or hit Rescan if you just recorded something.'
        }</p>
        <div class="empty-actions">
          ${
            hasFilter
              ? `<button class="btn btn-secondary" id="empty-clear-filters">Clear Filters</button>`
              : `<button class="btn btn-primary" id="empty-pick-folder">Add Video Folder...</button>`
          }
        </div>
      </div>
    `;
    const clearBtn = contentEl.querySelector('#empty-clear-filters');
    if (clearBtn) {
      clearBtn.onclick = () => {
        state.searchQuery = '';
        searchInput.value = '';
        searchClear.classList.add('hidden');
        state.smartFilter = 'all';
        state.folderFilter = null;
        state.folderPathFilter = null;
        state.tagFilter = null;
        renderLibrary(onOpenVideo);
      };
    }
    const pickBtn = contentEl.querySelector('#empty-pick-folder');
    if (pickBtn) pickBtn.onclick = addFolderViaPicker;
    return;
  }

  if (state.layout === 'list') {
    contentEl.innerHTML = `<div class="video-list">${videos.map(renderVideoRow).join('')}</div>`;
  } else {
    contentEl.innerHTML = `<div class="video-grid">${videos.map(renderVideoCard).join('')}</div>`;
  }

  // Bind card clicks and quick action buttons
  contentEl.querySelectorAll('[data-video-id]').forEach((el) => {
    const vidId = el.dataset.videoId;
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-action]')) return;
      onOpenVideo(vidId);
    });
  });

  contentEl.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const action = btn.dataset.action;
      const vidId = btn.closest('[data-video-id]').dataset.videoId;
      const video = state.videos.find((v) => v.id === vidId);
      if (!video) return;

      if (action === 'favorite') {
        try {
          const res = await api.updateVideo(video.id, { favorite: !video.favorite });
          upsertVideoInState(res.video);
          emit('library-updated');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'rename') {
        openQuickTitleModal(video);
      } else if (action === 'reveal') {
        try {
          await api.revealPath(video.path);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  });
}

function renderVideoCard(v) {
  const thumbUrl = `/api/videos/${encodeURIComponent(v.id)}/thumbnail?m=${Math.round(v.mtimeMs || 0)}`;
  const dur = formatDurationBadge(v.probe?.duration);
  const res = formatResolution(v.probe);
  const clipCount = v.clips?.length || 0;
  const showFilename = v.customTitle && v.title !== v.filename;

  return `
    <article class="video-card ${v.reviewed ? 'reviewed' : ''}" data-video-id="${escapeHtml(v.id)}">
      <div class="card-thumb-wrap">
        <img class="card-thumb" src="${thumbUrl}" loading="lazy" alt="" onerror="this.style.display='none'" />
        ${res ? `<span class="thumb-badge badge-res">${escapeHtml(res)}</span>` : ''}
        <span class="thumb-badge badge-duration">${dur}</span>
        ${clipCount > 0 ? `<span class="thumb-badge badge-clips">${clipCount} clip${clipCount > 1 ? 's' : ''}</span>` : ''}
        <div class="card-hover-actions ${v.favorite ? 'pinned' : ''}">
          <button class="card-action-pill ${v.favorite ? 'starred' : ''}" data-action="favorite" title="${v.favorite ? 'Unfavorite' : 'Favorite'}">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="${v.favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
            </svg>
          </button>
          <button class="card-action-pill" data-action="rename" title="Rename / Notes / Tags">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 20h9"></path>
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
            </svg>
          </button>
          <button class="card-action-pill" data-action="reveal" title="Reveal in Explorer">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
            </svg>
          </button>
        </div>
      </div>

      <div class="card-body">
        <div class="card-title-row">
          <div class="card-title" title="${escapeHtml(v.title)}">${escapeHtml(v.title)}</div>
          ${v.reviewed ? `<span class="badge-reviewed">Done</span>` : ''}
        </div>
        ${showFilename ? `<div class="card-sub" title="${escapeHtml(v.filename)}">${escapeHtml(v.filename)}</div>` : ''}
        ${v.notes ? `<div class="card-sub" style="color:var(--text-1)">${escapeHtml(v.notes)}</div>` : ''}
        <div class="card-meta">
          <span>${formatDate(v.mtimeMs)} &bull; ${formatBytes(v.size)}</span>
          <span>${(v.ext || '').replace('.', '').toUpperCase()}</span>
        </div>
        ${
          v.tags && v.tags.length > 0
            ? `<div class="card-tags">${v.tags
                .slice(0, 5)
                .map((t) => `<span class="mini-tag">#${escapeHtml(t)}</span>`)
                .join('')}</div>`
            : ''
        }
      </div>
    </article>
  `;
}

function renderVideoRow(v) {
  const thumbUrl = `/api/videos/${encodeURIComponent(v.id)}/thumbnail?m=${Math.round(v.mtimeMs || 0)}`;
  const dur = formatDurationBadge(v.probe?.duration);
  const res = formatResolution(v.probe) || '—';
  const clipCount = v.clips?.length || 0;

  return `
    <div class="video-row" data-video-id="${escapeHtml(v.id)}">
      <img class="row-thumb" src="${thumbUrl}" loading="lazy" alt="" />
      <div class="row-title-col">
        <div class="row-title">${escapeHtml(v.title)} ${v.reviewed ? '<span class="badge-reviewed" style="margin-left:6px">Done</span>' : ''}</div>
        <div class="row-sub">${escapeHtml(v.filename)}${v.notes ? ' — ' + escapeHtml(v.notes) : ''}</div>
      </div>
      <div class="row-cell" style="font-family:var(--font-mono)">${dur}</div>
      <div class="row-cell">${escapeHtml(res)}</div>
      <div class="row-cell">${formatBytes(v.size)}</div>
      <div class="row-cell">${clipCount > 0 ? `<span style="color:var(--accent);font-weight:600">${clipCount} clip${clipCount > 1 ? 's' : ''}</span>` : formatDate(v.mtimeMs)}</div>
      <div class="row-actions">
        <button class="icon-btn ${v.favorite ? 'active' : ''}" data-action="favorite" title="Favorite">&#9733;</button>
        <button class="icon-btn" data-action="rename" title="Edit title & notes">&#9998;</button>
        <button class="icon-btn" data-action="reveal" title="Reveal in Explorer">&#128193;</button>
      </div>
    </div>
  `;
}

export function renderLibrary(onOpenVideo) {
  renderSidebar(onOpenVideo);
  renderBreadcrumb(onOpenVideo);
  renderLibraryContent(onOpenVideo);
}

function buildFolderTree(folders, activeVideos) {
  const roots = folders.map((f) => {
    const rootSlash = normalizePathSlash(f.path);
    return {
      key: `${f.id}::`,
      folderId: f.id,
      isRoot: true,
      name: f.label,
      fullPath: f.path,
      normPath: rootSlash.toLowerCase(),
      rootSlash,
      depth: 0,
      count: 0,
      childrenMap: new Map(),
      children: [],
    };
  });

  const rootById = new Map(roots.map((r) => [r.folderId, r]));

  for (const v of activeVideos) {
    const root = rootById.get(v.folderId);
    if (!root) continue;
    root.count++;

    const fileSlash = normalizePathSlash(v.path);
    const lastSlash = fileSlash.lastIndexOf('/');
    const dirSlash = lastSlash >= 0 ? fileSlash.slice(0, lastSlash) : '';
    const rootPrefix = `${root.normPath}/`;

    if (!dirSlash.toLowerCase().startsWith(rootPrefix)) continue;

    const relDir = dirSlash.slice(rootPrefix.length);
    if (!relDir) continue;

    const segments = relDir.split('/').filter(Boolean);
    let current = root;
    let accumSlash = root.rootSlash;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      accumSlash = `${accumSlash}/${seg}`;
      const segNorm = accumSlash.toLowerCase();
      let child = current.childrenMap.get(segNorm);
      if (!child) {
        child = {
          key: `${root.folderId}::${segNorm}`,
          folderId: root.folderId,
          isRoot: false,
          name: seg,
          fullPath: accumSlash.replace(/\//g, '\\'),
          normPath: segNorm,
          depth: i + 1,
          count: 0,
          childrenMap: new Map(),
          children: [],
        };
        current.childrenMap.set(segNorm, child);
      }
      child.count++;
      current = child;
    }
  }

  const finalize = (node) => {
    node.children = [...node.childrenMap.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );
    for (const c of node.children) finalize(c);
  };
  for (const r of roots) finalize(r);

  return roots;
}

function isNodeExpanded(node) {
  if (node.children.length === 0) return false;
  // Auto-expand ancestors of the currently active subdirectory
  if (
    state.folderFilter === node.folderId &&
    state.folderPathFilter &&
    state.folderPathFilter.startsWith(`${node.normPath}/`)
  ) {
    return true;
  }
  if (node.key in state.folderTreeExpanded) {
    return Boolean(state.folderTreeExpanded[node.key]);
  }
  return node.depth === 0;
}

function renderFolderTreeNode(node) {
  const hasChildren = node.children.length > 0;
  const expanded = isNodeExpanded(node);
  const isActive =
    state.folderFilter === node.folderId &&
    (node.isRoot ? !state.folderPathFilter : state.folderPathFilter === node.normPath);

  const indentPx = Math.min(node.depth, 5) * 14;
  const chevron = hasChildren
    ? `<span class="tree-caret ${expanded ? 'open' : ''}" data-tree-toggle="${escapeHtml(node.key)}" data-default-open="${node.depth === 0 ? 'true' : 'false'}" title="${expanded ? 'Collapse' : 'Expand'}">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="9 18 15 12 9 6"></polyline>
        </svg>
      </span>`
    : `<span class="tree-caret-spacer"></span>`;

  const folderIcon = node.isRoot
    ? `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
      </svg>`
    : `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" style="flex-shrink:0;opacity:0.8">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
      </svg>`;

  let html = `
    <div class="folder-tree-node">
      <button
        class="sidebar-item folder-tree-row ${isActive ? 'active' : ''}"
        style="padding-left:${6 + indentPx}px"
        data-folder-select="1"
        data-folder-id="${escapeHtml(node.folderId)}"
        data-norm-path="${escapeHtml(node.normPath)}"
        data-is-root="${node.isRoot ? 'true' : 'false'}"
        data-node-key="${escapeHtml(node.key)}"
        data-has-children="${hasChildren ? 'true' : 'false'}"
        title="${escapeHtml(node.fullPath)}"
      >
        <span class="sidebar-item-label">
          ${chevron}
          ${folderIcon}
          <span class="folder-tree-name">${escapeHtml(node.name)}</span>
        </span>
        <span class="sidebar-count">${node.count}</span>
      </button>
  `;

  if (hasChildren && expanded) {
    html += `<div class="folder-tree-children">${node.children.map(renderFolderTreeNode).join('')}</div>`;
  }

  html += `</div>`;
  return html;
}

function renderBreadcrumb(onOpenVideo) {
  if (!state.folderFilter) {
    breadcrumbEl.classList.add('hidden');
    breadcrumbEl.innerHTML = '';
    return;
  }

  const root = state.folders.find((f) => f.id === state.folderFilter);
  if (!root) {
    breadcrumbEl.classList.add('hidden');
    return;
  }

  const rootSlash = normalizePathSlash(root.path);
  const rootNorm = rootSlash.toLowerCase();
  const crumbs = [
    { label: 'All Videos', folderId: null, normPath: null },
    { label: root.label, folderId: root.id, normPath: null },
  ];

  let activeRealPath = root.path;

  if (state.folderPathFilter && state.folderPathFilter.startsWith(`${rootNorm}/`)) {
    // Recover original display casing from any matching video path
    const sample = state.videos.find(
      (v) =>
        !v.missing &&
        v.folderId === root.id &&
        normalizePathSlash(v.path).toLowerCase().startsWith(`${state.folderPathFilter}/`)
    );
    const relNorm = state.folderPathFilter.slice(rootNorm.length + 1);
    const sampleDir = sample
      ? normalizePathSlash(sample.path).slice(0, normalizePathSlash(sample.path).lastIndexOf('/'))
      : null;
    const displayRel =
      sampleDir && sampleDir.length >= rootSlash.length + 1 + relNorm.length
        ? sampleDir.slice(rootSlash.length + 1, rootSlash.length + 1 + relNorm.length)
        : relNorm;

    const segs = displayRel.split('/').filter(Boolean);
    let accum = rootNorm;
    let accumDisplay = rootSlash;
    for (const seg of segs) {
      accum = `${accum}/${seg.toLowerCase()}`;
      accumDisplay = `${accumDisplay}/${seg}`;
      crumbs.push({ label: seg, folderId: root.id, normPath: accum });
    }
    activeRealPath = accumDisplay.replace(/\//g, '\\');
  }

  breadcrumbEl.classList.remove('hidden');
  breadcrumbEl.innerHTML = `
    <div class="breadcrumb-trail">
      ${crumbs
        .map((c, idx) => {
          const isLast = idx === crumbs.length - 1;
          const sep = idx > 0 ? `<span class="breadcrumb-sep">/</span>` : '';
          if (isLast) {
            return `${sep}<span class="breadcrumb-current">${escapeHtml(c.label)}</span>`;
          }
          return `${sep}<button class="breadcrumb-link" data-bc-folder="${escapeHtml(c.folderId || '')}" data-bc-path="${escapeHtml(c.normPath || '')}">${escapeHtml(c.label)}</button>`;
        })
        .join('')}
    </div>
    <div class="breadcrumb-actions">
      <button class="btn btn-ghost btn-xs" id="btn-bc-reveal" title="Open this folder in File Explorer">Open in Explorer</button>
      <button class="btn btn-ghost btn-xs" id="btn-bc-clear" title="Show all folders">&times; Clear</button>
    </div>
  `;

  breadcrumbEl.querySelectorAll('.breadcrumb-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fId = btn.dataset.bcFolder || null;
      const p = btn.dataset.bcPath || null;
      state.folderFilter = fId;
      state.folderPathFilter = p;
      renderLibrary(onOpenVideo);
    });
  });

  breadcrumbEl.querySelector('#btn-bc-reveal')?.addEventListener('click', async () => {
    try {
      await api.revealPath(activeRealPath);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  breadcrumbEl.querySelector('#btn-bc-clear')?.addEventListener('click', () => {
    state.folderFilter = null;
    state.folderPathFilter = null;
    renderLibrary(onOpenVideo);
  });
}
