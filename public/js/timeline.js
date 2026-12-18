import { formatTimeTenths, formatDurationBadge } from './utils.js';

const RULER_HEIGHT = 22;
const CLIP_LANE_HEIGHT = 18;
const HANDLE_HIT_PX = 12;

export class Timeline {
  constructor({ canvas, wrap, tooltip, zoomSlider, zoomLabel, scrollWrap, scrollSlider, callbacks }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wrap = wrap;
    this.tooltip = tooltip;
    this.zoomSlider = zoomSlider;
    this.zoomLabel = zoomLabel;
    this.scrollWrap = scrollWrap;
    this.scrollSlider = scrollSlider;
    this.cb = callbacks || {};

    this.duration = 0;
    this.currentTime = 0;
    this.clipIn = 0;
    this.clipOut = 0;
    this.clips = [];
    this.selectedClipId = null;
    this.markers = [];
    this.peaks = [];

    this.zoom = 1; // 1..50
    this.viewStart = 0; // seconds

    this.dragMode = null; // 'scrub' | 'in' | 'out' | 'range'
    this.dragAnchorOffset = 0;
    this.hoverTime = null;

    this._raf = null;
    this._bindEvents();
    this._resize();
  }

  _bindEvents() {
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(this.wrap);

    this.canvas.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    window.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', () => this._onPointerUp());

    this.canvas.addEventListener('pointerleave', () => {
      if (!this.dragMode) {
        this.hoverTime = null;
        this.tooltip.classList.add('hidden');
        this.requestDraw();
      }
    });

    this.wrap.addEventListener(
      'wheel',
      (e) => {
        if (!this.duration) return;
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const anchorTime = this.xToTime(x, rect.width);

        if (e.shiftKey && this.zoom > 1) {
          // Horizontal pan with Shift+Wheel
          const visible = this.visibleDuration();
          const delta = (e.deltaY > 0 ? 1 : -1) * visible * 0.15;
          this.setViewStart(this.viewStart + delta);
        } else {
          const factor = e.deltaY < 0 ? 1.28 : 1 / 1.28;
          this.setZoom(this.zoom * factor, anchorTime, x / Math.max(1, rect.width));
        }
      },
      { passive: false }
    );

    this.zoomSlider.addEventListener('input', () => {
      const z = Number(this.zoomSlider.value) || 1;
      const centerTime = this.viewStart + this.visibleDuration() / 2;
      this.setZoom(z, centerTime, 0.5);
    });

    this.scrollSlider.addEventListener('input', () => {
      const maxStart = Math.max(0, this.duration - this.visibleDuration());
      this.setViewStart(Number(this.scrollSlider.value) * maxStart);
    });
  }

  _resize() {
    const rect = this.wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(60, Math.floor(rect.height));
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    this.requestDraw();
  }

  setData({ duration, currentTime, clipIn, clipOut, clips, selectedClipId, markers, peaks }) {
    if (duration !== undefined) this.duration = Math.max(0, duration || 0);
    if (currentTime !== undefined) this.currentTime = Math.max(0, currentTime || 0);
    if (clipIn !== undefined) this.clipIn = Math.max(0, clipIn || 0);
    if (clipOut !== undefined) this.clipOut = Math.max(0, clipOut || 0);
    if (clips !== undefined) this.clips = clips || [];
    if (selectedClipId !== undefined) this.selectedClipId = selectedClipId;
    if (markers !== undefined) this.markers = markers || [];
    if (peaks !== undefined) this.peaks = peaks || [];
    this._clampView();
    this.requestDraw();
  }

  visibleDuration() {
    if (!this.duration) return 1;
    return this.duration / Math.max(1, this.zoom);
  }

  _clampView() {
    const vis = this.visibleDuration();
    const maxStart = Math.max(0, this.duration - vis);
    this.viewStart = Math.max(0, Math.min(maxStart, this.viewStart));
    this._syncZoomUI();
  }

  _syncZoomUI() {
    this.zoomSlider.value = String(this.zoom.toFixed(1));
    this.zoomLabel.textContent = this.zoom >= 10 ? `${Math.round(this.zoom)}x` : `${this.zoom.toFixed(1).replace(/\.0$/, '')}x`;
    if (this.zoom > 1.02 && this.duration > 0) {
      this.scrollWrap.classList.remove('hidden');
      const maxStart = Math.max(0.001, this.duration - this.visibleDuration());
      this.scrollSlider.value = String(Math.min(1, Math.max(0, this.viewStart / maxStart)));
    } else {
      this.scrollWrap.classList.add('hidden');
    }
  }

  setZoom(nextZoom, anchorTime = null, anchorRatio = 0.5) {
    if (!this.duration) return;
    this.zoom = Math.max(1, Math.min(50, nextZoom));
    const vis = this.visibleDuration();
    if (anchorTime !== null) {
      this.viewStart = anchorTime - vis * anchorRatio;
    }
    this._clampView();
    this.requestDraw();
  }

  setViewStart(start) {
    this.viewStart = start;
    this._clampView();
    this.requestDraw();
  }

  fitAll() {
    this.zoom = 1;
    this.viewStart = 0;
    this._clampView();
    this.requestDraw();
  }

  zoomToRange(start, end) {
    if (!this.duration || end <= start) return;
    const span = Math.max(2, end - start);
    const padded = span * 1.6;
    const z = Math.max(1, Math.min(50, this.duration / padded));
    const center = (start + end) / 2;
    this.setZoom(z, center, 0.5);
  }

  ensurePlayheadVisible() {
    if (this.zoom <= 1.02 || !this.duration) return;
    const vis = this.visibleDuration();
    if (this.currentTime < this.viewStart || this.currentTime > this.viewStart + vis) {
      this.setViewStart(this.currentTime - vis * 0.25);
    }
  }

  timeToX(time, w = this.width) {
    const vis = this.visibleDuration();
    return ((time - this.viewStart) / vis) * w;
  }

  xToTime(x, w = this.width) {
    const vis = this.visibleDuration();
    return Math.max(0, Math.min(this.duration, this.viewStart + (x / Math.max(1, w)) * vis));
  }

  _hitTest(x, y) {
    if (!this.duration) return { mode: 'scrub' };
    const inX = this.timeToX(this.clipIn);
    const outX = this.timeToX(this.clipOut);

    if (y >= RULER_HEIGHT) {
      if (Math.abs(x - inX) <= HANDLE_HIT_PX) return { mode: 'in' };
      if (Math.abs(x - outX) <= HANDLE_HIT_PX) return { mode: 'out' };
    }

    // Check markers on ruler
    if (y <= RULER_HEIGHT + 8) {
      for (const m of this.markers) {
        const mx = this.timeToX(m.time);
        if (Math.abs(x - mx) <= 8) {
          return { mode: 'marker', marker: m };
        }
      }
    }

    // Check saved clip pills in top clip lane
    if (y > RULER_HEIGHT && y <= RULER_HEIGHT + CLIP_LANE_HEIGHT) {
      for (const c of this.clips) {
        const cx1 = this.timeToX(c.start);
        const cx2 = this.timeToX(c.end);
        if (x >= cx1 - 2 && x <= cx2 + 2) {
          return { mode: 'savedClip', clip: c };
        }
      }
    }

    return { mode: 'scrub' };
  }

  _onPointerDown(e) {
    if (!this.duration || e.button !== 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = this._hitTest(x, y);

    if (hit.mode === 'marker') {
      this.cb.onSeek?.(hit.marker.time);
      return;
    }

    if (hit.mode === 'savedClip') {
      this.cb.onSelectClip?.(hit.clip);
      return;
    }

    this.dragMode = hit.mode;
    this.canvas.setPointerCapture?.(e.pointerId);
    this._applyDrag(x);
  }

  _onPointerMove(e) {
    if (!this.duration) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = e.clientY - rect.top;

    if (this.dragMode) {
      this._applyDrag(x);
      this._showTooltip(x, this.xToTime(x, rect.width));
      return;
    }

    // Hover state & cursor feedback
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      const hit = this._hitTest(x, y);
      this.canvas.style.cursor =
        hit.mode === 'in' || hit.mode === 'out'
          ? 'ew-resize'
          : hit.mode === 'marker' || hit.mode === 'savedClip'
            ? 'pointer'
            : 'crosshair';
      this.hoverTime = this.xToTime(x, rect.width);
      this._showTooltip(x, this.hoverTime);
      this.requestDraw();
    }
  }

  _onPointerUp() {
    if (!this.dragMode) return;
    const prev = this.dragMode;
    this.dragMode = null;
    if (prev === 'in' || prev === 'out') {
      this.cb.onRangeCommit?.(this.clipIn, this.clipOut);
    }
  }

  _applyDrag(x) {
    const t = this.xToTime(x);
    if (this.dragMode === 'scrub') {
      this.currentTime = t;
      this.cb.onSeek?.(t);
    } else if (this.dragMode === 'in') {
      const nextIn = Math.min(t, Math.max(0, this.clipOut - 0.1));
      this.clipIn = nextIn;
      this.currentTime = nextIn;
      this.cb.onRangeChange?.(this.clipIn, this.clipOut, true);
      this.cb.onSeek?.(nextIn);
    } else if (this.dragMode === 'out') {
      const nextOut = Math.max(t, Math.min(this.duration, this.clipIn + 0.1));
      this.clipOut = nextOut;
      this.currentTime = nextOut;
      this.cb.onRangeChange?.(this.clipIn, this.clipOut, true);
      this.cb.onSeek?.(nextOut);
    }
    this.requestDraw();
  }

  _showTooltip(x, time) {
    const clampedX = Math.max(36, Math.min(this.width - 36, x));
    this.tooltip.style.left = `${clampedX}px`;
    this.tooltip.textContent = formatTimeTenths(time);
    this.tooltip.classList.remove('hidden');
  }

  requestDraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.draw();
    });
  }

  _chooseTickInterval(visibleSec, widthPx) {
    const targetTicks = Math.max(4, Math.floor(widthPx / 90));
    const raw = visibleSec / targetTicks;
    const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    for (const s of steps) {
      if (s >= raw) return s;
    }
    return 3600;
  }

  draw() {
    const ctx = this.ctx;
    const w = this.width || 300;
    const h = this.height || 100;

    ctx.clearRect(0, 0, w, h);

    // Background
    ctx.fillStyle = '#090a0e';
    ctx.fillRect(0, 0, w, h);

    // Ruler background
    ctx.fillStyle = '#12151d';
    ctx.fillRect(0, 0, w, RULER_HEIGHT);
    ctx.strokeStyle = '#252a38';
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT + 0.5);
    ctx.lineTo(w, RULER_HEIGHT + 0.5);
    ctx.stroke();

    if (!this.duration) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '12px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Load a video to inspect its timeline', w / 2, h / 2 + 6);
      return;
    }

    const vis = this.visibleDuration();
    const viewEnd = this.viewStart + vis;

    // 1. Time Ruler Ticks
    const step = this._chooseTickInterval(vis, w);
    const firstTick = Math.ceil(this.viewStart / step) * step;
    ctx.font = '10.5px Consolas, monospace';
    ctx.textAlign = 'left';

    for (let t = firstTick; t <= viewEnd + 0.001; t += step) {
      const x = Math.round(this.timeToX(t, w)) + 0.5;
      ctx.strokeStyle = '#333a4d';
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT - 7);
      ctx.lineTo(x, RULER_HEIGHT);
      ctx.stroke();

      // Subtle vertical grid line
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillStyle = '#868fa4';
      const label = step < 1 ? formatTimeTenths(t) : formatDurationBadge(t);
      if (x < w - 40) {
        ctx.fillText(label, x + 4, 14);
      }
    }

    // 2. Waveform
    const waveTop = RULER_HEIGHT + CLIP_LANE_HEIGHT + 4;
    const waveHeight = Math.max(20, h - waveTop - 6);
    const waveMid = waveTop + waveHeight / 2;

    if (this.peaks && this.peaks.length > 0) {
      const n = this.peaks.length;
      const barCount = Math.min(w, 420);
      const barW = w / barCount;

      for (let i = 0; i < barCount; i++) {
        const t0 = this.viewStart + (i / barCount) * vis;
        const t1 = this.viewStart + ((i + 1) / barCount) * vis;
        const idx0 = Math.max(0, Math.min(n - 1, Math.floor((t0 / this.duration) * n)));
        const idx1 = Math.max(idx0, Math.min(n - 1, Math.ceil((t1 / this.duration) * n)));
        let amp = 0;
        for (let k = idx0; k <= idx1; k++) {
          if (this.peaks[k] > amp) amp = this.peaks[k];
        }
        const barH = Math.max(2, amp * waveHeight * 0.92);
        const insideSelection = t1 >= this.clipIn && t0 <= this.clipOut;
        ctx.fillStyle = insideSelection ? 'rgba(245, 158, 11, 0.72)' : 'rgba(99, 102, 241, 0.42)';
        ctx.fillRect(i * barW, waveMid - barH / 2, Math.max(1, barW - 0.8), barH);
      }
    } else {
      // Subtle baseline
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath();
      ctx.moveTo(0, waveMid);
      ctx.lineTo(w, waveMid);
      ctx.stroke();
    }

    // 3. Saved Clips Lane
    for (const c of this.clips) {
      const x1 = this.timeToX(c.start, w);
      const x2 = this.timeToX(c.end, w);
      if (x2 < 0 || x1 > w) continue;
      const rx1 = Math.max(0, x1);
      const rx2 = Math.min(w, x2);
      const rw = Math.max(4, rx2 - rx1);
      const isSel = c.id === this.selectedClipId;

      ctx.fillStyle = isSel ? 'rgba(99, 102, 241, 0.6)' : 'rgba(99, 102, 241, 0.28)';
      ctx.fillRect(rx1, RULER_HEIGHT + 2, rw, CLIP_LANE_HEIGHT - 3);
      ctx.strokeStyle = isSel ? '#818cf8' : 'rgba(129, 140, 248, 0.55)';
      ctx.strokeRect(rx1 + 0.5, RULER_HEIGHT + 2.5, Math.max(2, rw - 1), CLIP_LANE_HEIGHT - 4);

      if (rw > 44) {
        ctx.fillStyle = '#e0e7ff';
        ctx.font = '10.5px Segoe UI, sans-serif';
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx1 + 3, RULER_HEIGHT + 2, rw - 6, CLIP_LANE_HEIGHT - 3);
        ctx.clip();
        ctx.fillText(c.name, rx1 + 5, RULER_HEIGHT + 13);
        ctx.restore();
      }
    }

    // 4. Active In -> Out Trim Selection
    const inX = this.timeToX(this.clipIn, w);
    const outX = this.timeToX(this.clipOut, w);

    // Dim outside selection slightly
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    if (inX > 0) ctx.fillRect(0, RULER_HEIGHT, Math.min(w, inX), h - RULER_HEIGHT);
    if (outX < w) ctx.fillRect(Math.max(0, outX), RULER_HEIGHT, w - Math.max(0, outX), h - RULER_HEIGHT);

    // Highlight active range
    const sx1 = Math.max(0, inX);
    const sx2 = Math.min(w, outX);
    if (sx2 > sx1) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.13)';
      ctx.fillRect(sx1, RULER_HEIGHT, sx2 - sx1, h - RULER_HEIGHT);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(sx1, RULER_HEIGHT, sx2 - sx1, 2.5);
      ctx.fillRect(sx1, h - 2.5, sx2 - sx1, 2.5);
    }

    // Draw Left (In) Handle
    if (inX >= -12 && inX <= w + 12) {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(inX - 1.5, RULER_HEIGHT, 3, h - RULER_HEIGHT);
      // Grip tab
      ctx.beginPath();
      ctx.roundRect(inX - 8, RULER_HEIGHT + (h - RULER_HEIGHT) / 2 - 14, 10, 28, [4, 0, 0, 4]);
      ctx.fill();
      ctx.fillStyle = '#0b0c10';
      ctx.fillRect(inX - 4.5, RULER_HEIGHT + (h - RULER_HEIGHT) / 2 - 6, 1.5, 12);
    }

    // Draw Right (Out) Handle
    if (outX >= -12 && outX <= w + 12) {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(outX - 1.5, RULER_HEIGHT, 3, h - RULER_HEIGHT);
      // Grip tab
      ctx.beginPath();
      ctx.roundRect(outX - 2, RULER_HEIGHT + (h - RULER_HEIGHT) / 2 - 14, 10, 28, [0, 4, 4, 0]);
      ctx.fill();
      ctx.fillStyle = '#0b0c10';
      ctx.fillRect(outX + 3, RULER_HEIGHT + (h - RULER_HEIGHT) / 2 - 6, 1.5, 12);
    }

    // 5. Markers on Ruler
    for (const m of this.markers) {
      const mx = this.timeToX(m.time, w);
      if (mx < -10 || mx > w + 10) continue;
      ctx.strokeStyle = m.color || '#f59e0b';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(mx, RULER_HEIGHT);
      ctx.lineTo(mx, h);
      ctx.stroke();

      ctx.fillStyle = m.color || '#f59e0b';
      ctx.beginPath();
      ctx.moveTo(mx, RULER_HEIGHT);
      ctx.lineTo(mx - 5, RULER_HEIGHT - 8);
      ctx.lineTo(mx + 5, RULER_HEIGHT - 8);
      ctx.closePath();
      ctx.fill();
    }

    // 6. Hover Hairline
    if (this.hoverTime !== null && !this.dragMode) {
      const hx = this.timeToX(this.hoverTime, w);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, h);
      ctx.stroke();
    }

    // 7. Playhead
    const px = this.timeToX(this.currentTime, w);
    if (px >= -8 && px <= w + 8) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px + 6, 9);
      ctx.lineTo(px, 16);
      ctx.lineTo(px - 6, 9);
      ctx.closePath();
      ctx.fill();
    }
  }
}
