async function request(url, options = {}) {
  const opts = {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  bootstrap: () => request('/api/bootstrap'),
  scan: () => request('/api/scan', { method: 'POST' }),

  // Settings & Folders
  updateSettings: (patch) => request('/api/settings', { method: 'PATCH', body: patch }),
  addFolder: (payload) => request('/api/folders', { method: 'POST', body: payload }),
  updateFolder: (id, patch) => request(`/api/folders/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  removeFolder: (id) => request(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Videos
  getVideos: () => request('/api/videos'),
  getVideo: (id) => request(`/api/videos/${encodeURIComponent(id)}`),
  updateVideo: (id, patch) => request(`/api/videos/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  probeVideo: (id) => request(`/api/videos/${encodeURIComponent(id)}/probe`, { method: 'POST' }),
  renameVideoFile: (id, newName, syncTitle = true) =>
    request(`/api/videos/${encodeURIComponent(id)}/rename-file`, {
      method: 'POST',
      body: { newName, syncTitle },
    }),
  deleteVideo: (id, disk = true) =>
    request(`/api/videos/${encodeURIComponent(id)}?disk=${disk ? 'true' : 'false'}`, {
      method: 'DELETE',
    }),
  getWaveform: (id) => request(`/api/videos/${encodeURIComponent(id)}/waveform`),
  screenshot: (id, time) =>
    request(`/api/videos/${encodeURIComponent(id)}/screenshot`, {
      method: 'POST',
      body: { time },
    }),

  // Clips
  addClip: (videoId, payload) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/clips`, {
      method: 'POST',
      body: payload,
    }),
  updateClip: (videoId, clipId, patch) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/clips/${encodeURIComponent(clipId)}`, {
      method: 'PATCH',
      body: patch,
    }),
  deleteClip: (videoId, clipId) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/clips/${encodeURIComponent(clipId)}`, {
      method: 'DELETE',
    }),

  // Markers
  addMarker: (videoId, payload) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/markers`, {
      method: 'POST',
      body: payload,
    }),
  updateMarker: (videoId, markerId, patch) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/markers/${encodeURIComponent(markerId)}`, {
      method: 'PATCH',
      body: patch,
    }),
  deleteMarker: (videoId, markerId) =>
    request(`/api/videos/${encodeURIComponent(videoId)}/markers/${encodeURIComponent(markerId)}`, {
      method: 'DELETE',
    }),

  // Exports
  listExports: () => request('/api/exports'),
  startExport: (payload) => request('/api/exports', { method: 'POST', body: payload }),
  startBatchExport: (payload) => request('/api/exports/batch', { method: 'POST', body: payload }),
  cancelExport: (jobId) => request(`/api/exports/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),

  // System helpers
  pickFolder: (initialDir = '') =>
    request('/api/system/pick-folder', { method: 'POST', body: { initialDir } }),
  revealPath: (targetPath) =>
    request('/api/system/reveal', { method: 'POST', body: { path: targetPath } }),
};
