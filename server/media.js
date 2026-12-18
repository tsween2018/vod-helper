import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  store,
  APP_ROOT,
  THUMBS_DIR,
  WAVEFORMS_DIR,
  DEFAULT_EXPORTS_DIR,
} from './store.js';

function resolveBundledTool(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const bundled = path.join(APP_ROOT, 'runtime', exe);
  return fs.existsSync(bundled) ? bundled : name;
}

const FFMPEG_BIN = resolveBundledTool('ffmpeg');
const FFPROBE_BIN = resolveBundledTool('ffprobe');
import {
  getMimeType,
  hashId,
  makeId,
  sanitizeFilename,
  formatTimeForFilename,
} from './utils.js';

// ---------- Concurrency Queue Helper ----------
class TaskQueue {
  constructor(concurrency = 3) {
    this.concurrency = concurrency;
    this.running = 0;
    this.queue = [];
  }

  run(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this._drain();
    });
  }

  _drain() {
    while (this.running < this.concurrency && this.queue.length > 0) {
      const { fn, resolve, reject } = this.queue.shift();
      this.running++;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          this.running--;
          this._drain();
        });
    }
  }
}

const probeQueue = new TaskQueue(4);
const thumbQueue = new TaskQueue(3);
const waveformQueue = new TaskQueue(2);

const inFlightProbes = new Map();
const inFlightThumbs = new Map();
const inFlightWaveforms = new Map();

// Track open read streams so Windows file renames/deletes never hit EBUSY
const activeStreamsByVideo = new Map();

export function closeVideoStreams(videoId) {
  const streams = activeStreamsByVideo.get(videoId);
  if (!streams) return;
  for (const s of streams) {
    try {
      s.destroy();
    } catch {}
  }
  streams.clear();
  activeStreamsByVideo.delete(videoId);
}

// ---------- FFmpeg / Encoder Capabilities ----------
let cachedCapabilities = null;

function testEncoder(encoderName) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'lavfi',
      '-i', 'color=black:s=128x128:d=0.1',
      '-frames:v', '1',
      '-c:v', encoderName,
      '-f', 'null',
      '-',
    ];
    execFile(FFMPEG_BIN, args, { windowsHide: true, timeout: 5000 }, (err) => {
      resolve(!err);
    });
  });
}

export async function getMediaCapabilities() {
  if (cachedCapabilities) return cachedCapabilities;

  const caps = {
    ffmpeg: false,
    ffprobe: false,
    encoders: ['libx264'],
    recommendedEncoder: 'libx264',
  };

  await new Promise((resolve) => {
    execFile(FFMPEG_BIN, ['-version'], { windowsHide: true, timeout: 4000 }, (err) => {
      caps.ffmpeg = !err;
      resolve();
    });
  });

  await new Promise((resolve) => {
    execFile(FFPROBE_BIN, ['-version'], { windowsHide: true, timeout: 4000 }, (err) => {
      caps.ffprobe = !err;
      resolve();
    });
  });

  if (caps.ffmpeg) {
    const hwCandidates = ['h264_nvenc', 'h264_qsv', 'h264_amf'];
    const checks = await Promise.all(
      hwCandidates.map(async (enc) => ({ enc, ok: await testEncoder(enc) }))
    );
    for (const { enc, ok } of checks) {
      if (ok) caps.encoders.push(enc);
    }
    // Keep libx264 as ultra-reliable default unless user picks HW encoder,
    // or expose hardware encoder clearly in UI
    if (caps.encoders.includes('h264_nvenc')) {
      caps.recommendedEncoder = 'h264_nvenc';
    }
  }

  cachedCapabilities = caps;
  return caps;
}

// ---------- FFprobe ----------
function parseFraction(str) {
  if (!str) return null;
  const parts = String(str).split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num / den)) {
      return Number((num / den).toFixed(3));
    }
  }
  const n = Number(str);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : null;
}

export async function probeVideo(video) {
  if (!video || !video.path || !fs.existsSync(video.path)) {
    throw new Error('Video file not found on disk');
  }

  const expectedSig = `${video.size}:${Math.round(video.mtimeMs || 0)}`;
  if (video.probe && video.probeSignature === expectedSig) {
    return video.probe;
  }

  if (inFlightProbes.has(video.id)) {
    return inFlightProbes.get(video.id);
  }

  const promise = probeQueue.run(
    () =>
      new Promise((resolve, reject) => {
        const args = [
          '-v', 'quiet',
          '-print_format', 'json',
          '-show_format',
          '-show_streams',
          video.path,
        ];
        execFile(
          FFPROBE_BIN,
          args,
          { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout) => {
            if (err) {
              reject(new Error(`ffprobe failed: ${err.message}`));
              return;
            }
            try {
              const data = JSON.parse(stdout);
              const streams = Array.isArray(data.streams) ? data.streams : [];
              const format = data.format || {};
              const vStream = streams.find((s) => s.codec_type === 'video');
              const aStreams = streams.filter((s) => s.codec_type === 'audio');

              const duration =
                Number(format.duration) ||
                Number(vStream?.duration) ||
                0;

              const fps =
                parseFraction(vStream?.avg_frame_rate) ||
                parseFraction(vStream?.r_frame_rate) ||
                30;

              const probe = {
                duration: Number.isFinite(duration) ? Number(duration.toFixed(3)) : 0,
                width: Number(vStream?.width) || 0,
                height: Number(vStream?.height) || 0,
                fps: fps > 0 && fps < 1000 ? fps : 30,
                videoCodec: vStream?.codec_name || 'unknown',
                pixFmt: vStream?.pix_fmt || '',
                bitrate: Number(format.bit_rate) || 0,
                formatName: format.format_name || '',
                audioTracks: aStreams.map((a, idx) => ({
                  index: idx,
                  streamIndex: a.index,
                  codec: a.codec_name || 'unknown',
                  channels: Number(a.channels) || 2,
                  sampleRate: Number(a.sample_rate) || 48000,
                  title:
                    a.tags?.title ||
                    a.tags?.handler_name ||
                    `Track ${idx + 1}`,
                  language: a.tags?.language || '',
                })),
              };

              store.updateVideoProbe(video.id, probe);
              resolve(probe);
            } catch (parseErr) {
              reject(parseErr);
            }
          }
        );
      })
  );

  inFlightProbes.set(video.id, promise);
  try {
    return await promise;
  } finally {
    inFlightProbes.delete(video.id);
  }
}

// ---------- Thumbnails ----------
export async function getOrCreateThumbnail(video) {
  if (!video || !video.path || !fs.existsSync(video.path)) {
    throw new Error('Video file not found');
  }

  const sig = hashId(`${video.path}:${video.size}:${Math.round(video.mtimeMs || 0)}`);
  const outPath = path.join(THUMBS_DIR, `${video.id}_${sig}.jpg`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    return outPath;
  }

  if (inFlightThumbs.has(outPath)) {
    return inFlightThumbs.get(outPath);
  }

  const promise = thumbQueue.run(async () => {
    let duration = video.probe?.duration || 0;
    if (!duration) {
      try {
        const probe = await probeVideo(video);
        duration = probe.duration || 0;
      } catch {
        duration = 0;
      }
    }

    const seekSec = duration > 10 ? Math.min(duration * 0.15, 120) : Math.max(0, duration * 0.2);

    const tryGenerate = (ss) =>
      new Promise((resolve, reject) => {
        const tmpPath = `${outPath}.${Date.now()}.tmp.jpg`;
        const args = [
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', String(ss.toFixed(2)),
          '-i', video.path,
          '-frames:v', '1',
          '-vf', 'scale=480:-2:force_original_aspect_ratio=decrease',
          '-q:v', '4',
          '-y',
          tmpPath,
        ];
        execFile(FFMPEG_BIN, args, { windowsHide: true, timeout: 20000 }, (err) => {
          if (err || !fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) {
            try {
              if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {}
            reject(err || new Error('Thumbnail output empty'));
            return;
          }
          try {
            fs.renameSync(tmpPath, outPath);
            resolve(outPath);
          } catch (renameErr) {
            reject(renameErr);
          }
        });
      });

    try {
      return await tryGenerate(seekSec);
    } catch {
      // Fallback to t=0 if seek missed a frame
      return await tryGenerate(0);
    }
  });

  inFlightThumbs.set(outPath, promise);
  try {
    return await promise;
  } finally {
    inFlightThumbs.delete(outPath);
  }
}

// ---------- Audio Waveform Peaks ----------
export async function getOrCreateWaveform(video, numBuckets = 600) {
  if (!video || !video.path || !fs.existsSync(video.path)) {
    throw new Error('Video file not found');
  }

  const sig = hashId(`${video.path}:${video.size}:${Math.round(video.mtimeMs || 0)}:${numBuckets}`);
  const cachePath = path.join(WAVEFORMS_DIR, `${video.id}_${sig}.json`);

  if (fs.existsSync(cachePath)) {
    try {
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch {}
  }

  if (inFlightWaveforms.has(cachePath)) {
    return inFlightWaveforms.get(cachePath);
  }

  const promise = waveformQueue.run(async () => {
    const probe = video.probe || (await probeVideo(video));
    if (!probe.audioTracks || probe.audioTracks.length === 0 || !probe.duration) {
      const empty = { peaks: [], duration: probe.duration || 0, hasAudio: false };
      fs.writeFileSync(cachePath, JSON.stringify(empty), 'utf8');
      return empty;
    }

    // Choose sample rate proportional to duration so decoding stays super fast (~1-2s even for 3h VODs)
    // Target ~400 samples per bucket
    const targetTotalSamples = numBuckets * 250;
    const sampleRate = Math.max(200, Math.min(4000, Math.round(targetTotalSamples / Math.max(1, probe.duration))));
    const expectedTotalSamples = Math.max(numBuckets, Math.ceil(probe.duration * sampleRate));
    const samplesPerBucket = expectedTotalSamples / numBuckets;

    const peaks = new Float32Array(numBuckets);
    let sampleIndex = 0;
    let leftover = null;

    await new Promise((resolve, reject) => {
      const args = [
        '-hide_banner',
        '-loglevel', 'error',
        '-i', video.path,
        '-vn',
        '-sn',
        '-dn',
        '-map', '0:a:0',
        '-ac', '1',
        '-ar', String(sampleRate),
        '-f', 's16le',
        'pipe:1',
      ];
      const proc = spawn(FFMPEG_BIN, args, { windowsHide: true });

      proc.stdout.on('data', (chunk) => {
        const buf = leftover ? Buffer.concat([leftover, chunk]) : chunk;
        const usableLen = buf.length - (buf.length % 2);
        leftover = usableLen < buf.length ? buf.subarray(usableLen) : null;

        for (let i = 0; i < usableLen; i += 2) {
          const val = Math.abs(buf.readInt16LE(i)) / 32768;
          const bucket = Math.min(numBuckets - 1, Math.floor(sampleIndex / samplesPerBucket));
          if (val > peaks[bucket]) peaks[bucket] = val;
          sampleIndex++;
        }
      });

      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code !== 0 && sampleIndex === 0) {
          reject(new Error(`Waveform ffmpeg exited with code ${code}`));
        } else {
          resolve();
        }
      });
    });

    // Normalize nicely so quiet recordings are still readable
    let maxPeak = 0;
    for (let i = 0; i < peaks.length; i++) {
      if (peaks[i] > maxPeak) maxPeak = peaks[i];
    }
    const scale = maxPeak > 0.01 ? 1 / maxPeak : 1;
    const normalized = Array.from(peaks, (v) => Number(Math.min(1, v * scale).toFixed(3)));

    const result = {
      peaks: normalized,
      duration: probe.duration,
      hasAudio: true,
    };
    fs.writeFileSync(cachePath, JSON.stringify(result), 'utf8');
    return result;
  });

  inFlightWaveforms.set(cachePath, promise);
  try {
    return await promise;
  } finally {
    inFlightWaveforms.delete(cachePath);
  }
}

// ---------- Screenshot Capture ----------
function uniqueOutputPath(dir, baseName, ext) {
  fs.mkdirSync(dir, { recursive: true });
  const clean = sanitizeFilename(baseName);
  let candidate = path.join(dir, `${clean}${ext}`);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${clean}_${n}${ext}`);
    n++;
  }
  return candidate;
}

export async function captureScreenshot(video, timeSec) {
  if (!video || !fs.existsSync(video.path)) {
    throw new Error('Video file not found');
  }
  const settings = store.getSettings();
  const outDir = settings.exportNextToSource
    ? path.dirname(video.path)
    : settings.exportDir || DEFAULT_EXPORTS_DIR;

  const baseName = `${video.title}_${formatTimeForFilename(timeSec)}`;
  const outputPath = uniqueOutputPath(outDir, baseName, '.png');
  const ss = Math.max(0, Number(timeSec) || 0);

  await new Promise((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-ss', ss.toFixed(3),
      '-i', video.path,
      '-frames:v', '1',
      '-y',
      outputPath,
    ];
    execFile(FFMPEG_BIN, args, { windowsHide: true, timeout: 30000 }, (err) => {
      if (err) reject(new Error(`Screenshot failed: ${err.message}`));
      else resolve();
    });
  });

  const stat = fs.statSync(outputPath);
  return { outputPath, size: stat.size };
}

// ---------- Export Job Manager ----------
const exportJobs = new Map(); // jobId -> job state
const activeExportProcs = new Map(); // jobId -> ChildProcess
const exportQueue = []; // pending { jobId, run }
let runningExportCount = 0;
const MAX_CONCURRENT_EXPORTS = 2;

function drainExportQueue() {
  while (runningExportCount < MAX_CONCURRENT_EXPORTS && exportQueue.length > 0) {
    const next = exportQueue.shift();
    const job = exportJobs.get(next.jobId);
    if (!job || job.status === 'cancelled') continue;
    runningExportCount++;
    next.run();
  }
}

export function getExportJob(jobId) {
  return exportJobs.get(jobId) || null;
}

export function listExportJobs() {
  return [...exportJobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 40);
}

export function cancelExportJob(jobId) {
  const job = exportJobs.get(jobId);
  if (!job) throw new Error('Export job not found');
  if (job.status === 'queued') {
    job.status = 'cancelled';
    job.finishedAt = Date.now();
    return job;
  }
  const proc = activeExportProcs.get(jobId);
  if (proc) {
    job.status = 'cancelled';
    try {
      proc.kill('SIGTERM');
    } catch {}
    activeExportProcs.delete(jobId);
    // Cleanup partial output file after brief delay
    setTimeout(() => {
      try {
        if (job.outputPath && fs.existsSync(job.outputPath)) {
          fs.unlinkSync(job.outputPath);
        }
      } catch {}
    }, 400);
  }
  return job;
}

function resolveEncoder(preferred, caps) {
  if (preferred && preferred !== 'auto' && caps.encoders.includes(preferred)) {
    return preferred;
  }
  return 'libx264';
}

function buildAudioArgs({ audioMode, audioTrackCount, isFastVideoCopy }) {
  if (!audioTrackCount || audioTrackCount === 0 || audioMode === 'none') {
    return {
      mapArgs: ['-map', '0:v:0', '-an'],
      filterArgs: [],
      codecArgs: [],
      needsAudioReencode: false,
    };
  }

  if (audioMode && audioMode.startsWith('track:')) {
    const idx = Math.max(0, Math.min(audioTrackCount - 1, parseInt(audioMode.split(':')[1], 10) || 0));
    return {
      mapArgs: ['-map', '0:v:0', '-map', `0:a:${idx}`],
      filterArgs: [],
      codecArgs: isFastVideoCopy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k'],
      needsAudioReencode: !isFastVideoCopy,
    };
  }

  if (audioMode === 'all') {
    return {
      mapArgs: ['-map', '0:v:0', '-map', '0:a?'],
      filterArgs: [],
      codecArgs: isFastVideoCopy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k'],
      needsAudioReencode: !isFastVideoCopy,
    };
  }

  // Default: 'mix' — if >1 tracks, mix down to one stereo track so Discord/browsers play all audio
  if (audioTrackCount > 1) {
    const inputs = Array.from({ length: audioTrackCount }, (_, i) => `[0:a:${i}]`).join('');
    return {
      mapArgs: ['-map', '0:v:0', '-map', '[aout]'],
      filterArgs: [
        '-filter_complex',
        `${inputs}amix=inputs=${audioTrackCount}:duration=longest:dropout_transition=0:normalize=0[aout]`,
      ],
      codecArgs: ['-c:a', 'aac', '-ac', '2', '-b:a', '160k'],
      needsAudioReencode: true,
    };
  }

  return {
    mapArgs: ['-map', '0:v:0', '-map', '0:a:0'],
    filterArgs: [],
    codecArgs: isFastVideoCopy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k'],
    needsAudioReencode: !isFastVideoCopy,
  };
}

export async function startExportJob({
  videoId,
  clipId = null,
  name,
  start,
  end,
  mode = 'accurate', // 'fast' | 'accurate' | 'discord10' | 'discord25' | 'remux'
  audioMode = 'mix',
  outputDir = null,
}) {
  const video = store.getVideo(videoId);
  if (!video || !fs.existsSync(video.path)) {
    throw new Error('Video not found on disk');
  }

  const probe = video.probe || (await probeVideo(video));
  const settings = store.getSettings();
  const caps = await getMediaCapabilities();

  const totalDur = probe.duration || 0;
  let s = Math.max(0, Number(start) || 0);
  let e = Number(end);
  if (!Number.isFinite(e) || e <= s) {
    e = mode === 'remux' ? totalDur : Math.min(totalDur || s + 10, s + 10);
  }
  if (totalDur > 0) {
    s = Math.min(s, Math.max(0, totalDur - 0.1));
    e = Math.min(e, totalDur);
  }
  const duration = Math.max(0.1, e - s);

  const targetDir = outputDir
    ? path.resolve(outputDir)
    : settings.exportNextToSource
      ? path.dirname(video.path)
      : settings.exportDir || DEFAULT_EXPORTS_DIR;

  const baseName =
    (name && String(name).trim()) ||
    (mode === 'remux'
      ? `${video.title}_remux`
      : `${video.title}_${formatTimeForFilename(s)}-${formatTimeForFilename(e)}`);

  // Fast copy keeps MP4 for mp4/mkv/mov/m4v/ts if compatible, or falls back to source ext for webm/avi
  const sourceExt = path.extname(video.path).toLowerCase();
  let outExt = '.mp4';
  if (mode === 'fast' && (sourceExt === '.webm' || sourceExt === '.avi')) {
    outExt = sourceExt;
  }

  const outputPath = uniqueOutputPath(targetDir, baseName, outExt);

  const jobId = makeId('exp');
  const job = {
    id: jobId,
    videoId: video.id,
    clipId,
    clipName: baseName,
    mode,
    audioMode,
    start: Number(s.toFixed(3)),
    end: Number(e.toFixed(3)),
    duration: Number(duration.toFixed(3)),
    outputPath,
    status: 'queued',
    progress: 0,
    speed: '',
    outputSize: 0,
    error: null,
    createdAt: Date.now(),
    finishedAt: null,
  };
  exportJobs.set(jobId, job);

  const audioTrackCount = probe.audioTracks?.length || 0;
  const encoder = resolveEncoder(settings.preferredEncoder, caps);

  let args = ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats'];

  if (mode === 'remux') {
    args.push(
      '-i', video.path,
      '-map', '0:v:0',
      '-map', '0:a?',
      '-c', 'copy',
      '-movflags', '+faststart',
      '-y',
      outputPath
    );
  } else if (mode === 'fast') {
    const audio = buildAudioArgs({ audioMode, audioTrackCount, isFastVideoCopy: true });
    args.push(
      '-ss', s.toFixed(3),
      '-i', video.path,
      '-t', duration.toFixed(3),
      ...audio.filterArgs,
      ...audio.mapArgs,
      '-c:v', 'copy',
      ...audio.codecArgs,
      '-avoid_negative_ts', 'make_zero'
    );
    if (outExt === '.mp4') {
      args.push('-movflags', '+faststart');
    }
    args.push('-y', outputPath);
  } else {
    // Frame-accurate re-encode ('accurate' | 'discord10' | 'discord25')
    // Hybrid seek: fast coarse seek before -i, exact fine seek after -i
    const coarse = Math.max(0, s - 3);
    const fine = Math.max(0, s - coarse);
    const audio = buildAudioArgs({ audioMode, audioTrackCount, isFastVideoCopy: false });

    args.push('-ss', coarse.toFixed(3), '-i', video.path);
    if (fine > 0.001) {
      args.push('-ss', fine.toFixed(3));
    }
    args.push('-t', duration.toFixed(3));

    // Video filter / bitrate calculation
    const vfParts = [];
    const videoCodecArgs = [];

    if (mode === 'discord10' || mode === 'discord25') {
      const targetMB = mode === 'discord10' ? 9.4 : 23.8;
      const audioKbps = audioTrackCount > 0 && audioMode !== 'none' ? 96 : 0;
      const totalKbps = Math.floor((targetMB * 8192) / duration);
      const videoKbps = Math.max(250, Math.min(12000, totalKbps - audioKbps));

      // Smart downscale when bitrate gets tight so it stays sharp instead of blocky
      if (videoKbps < 1400 && (probe.height || 1080) > 720) {
        vfParts.push('scale=-2:720');
      } else if (videoKbps < 600 && (probe.height || 1080) > 480) {
        vfParts.push('scale=-2:480');
      }

      if (encoder === 'h264_nvenc') {
        videoCodecArgs.push(
          '-c:v', 'h264_nvenc',
          '-preset', 'p4',
          '-b:v', `${videoKbps}k`,
          '-maxrate', `${Math.round(videoKbps * 1.2)}k`,
          '-bufsize', `${Math.round(videoKbps * 2)}k`
        );
      } else {
        videoCodecArgs.push(
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-b:v', `${videoKbps}k`,
          '-maxrate', `${Math.round(videoKbps * 1.15)}k`,
          '-bufsize', `${Math.round(videoKbps * 2)}k`
        );
      }

      // Override audio bitrate for Discord presets
      const bIdx = audio.codecArgs.indexOf('-b:a');
      if (bIdx !== -1 && audioKbps > 0) {
        audio.codecArgs[bIdx + 1] = `${audioKbps}k`;
      }
    } else {
      // 'accurate' high quality
      if (encoder === 'h264_nvenc') {
        videoCodecArgs.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '20', '-b:v', '0');
      } else if (encoder === 'h264_qsv') {
        videoCodecArgs.push('-c:v', 'h264_qsv', '-global_quality', '21');
      } else if (encoder === 'h264_amf') {
        videoCodecArgs.push('-c:v', 'h264_amf', '-quality', 'balanced', '-qp_i', '20', '-qp_p', '20');
      } else {
        videoCodecArgs.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19');
      }
    }

    if (audio.filterArgs.length > 0) {
      args.push(...audio.filterArgs);
    }
    args.push(...audio.mapArgs);
    if (vfParts.length > 0) {
      args.push('-vf', vfParts.join(','));
    }
    args.push(
      ...videoCodecArgs,
      '-pix_fmt', 'yuv420p',
      ...audio.codecArgs,
      '-movflags', '+faststart',
      '-y',
      outputPath
    );
  }

  const runFfmpeg = () => {
    if (job.status === 'cancelled') {
      runningExportCount = Math.max(0, runningExportCount - 1);
      drainExportQueue();
      return;
    }
    job.status = 'running';
    const proc = spawn(FFMPEG_BIN, args, { windowsHide: true });
    activeExportProcs.set(jobId, proc);

    let stderrBuf = '';
    let progressBuf = '';

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    proc.stdout.on('data', (chunk) => {
      progressBuf += chunk.toString('utf8');
      const lines = progressBuf.split(/\r?\n/);
      progressBuf = lines.pop() || '';
      for (const line of lines) {
        const [k, v] = line.split('=');
        if (k === 'out_time_us' || k === 'out_time_ms') {
          const us = Number(v);
          if (Number.isFinite(us) && us >= 0 && duration > 0) {
            const outSec = us / 1_000_000;
            job.progress = Math.min(99, Math.max(0, Math.round((outSec / duration) * 100)));
          }
        } else if (k === 'speed' && v) {
          job.speed = v.trim();
        } else if (k === 'progress' && v === 'end') {
          job.progress = 100;
        }
      }
    });

    let finished = false;
    const onDone = () => {
      if (finished) return;
      finished = true;
      activeExportProcs.delete(jobId);
      runningExportCount = Math.max(0, runningExportCount - 1);
      drainExportQueue();
    };

    proc.on('error', (err) => {
      if (job.status !== 'cancelled') {
        job.status = 'error';
        job.error = err.message;
        job.finishedAt = Date.now();
      }
      onDone();
    });

    proc.on('close', (code) => {
      if (job.status === 'cancelled') {
        job.finishedAt = Date.now();
        onDone();
        return;
      }
      if (code === 0 && fs.existsSync(outputPath)) {
        const stat = fs.statSync(outputPath);
        job.status = 'done';
        job.progress = 100;
        job.outputSize = stat.size;
        job.finishedAt = Date.now();

        store.recordClipExport(video.id, clipId, {
          id: job.id,
          videoId: video.id,
          videoTitle: video.title,
          clipName: job.clipName,
          outputPath: job.outputPath,
          duration: job.duration,
          size: stat.size,
          mode: job.mode,
          createdAt: job.finishedAt,
        });
      } else {
        job.status = 'error';
        job.error = stderrBuf.trim() || `FFmpeg exited with code ${code}`;
        job.finishedAt = Date.now();
        try {
          if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
        } catch {}
      }
      onDone();
    });
  };

  exportQueue.push({ jobId, run: runFfmpeg });
  drainExportQueue();

  return job;
}

// ---------- HTTP Range Video Streaming ----------
export function streamVideoFile(req, res, video) {
  if (!video || !video.path || !fs.existsSync(video.path)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Video file not found');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(video.path);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Cannot read video file');
    return;
  }

  const fileSize = stat.size;
  const contentType = getMimeType(video.path);
  const range = req.headers.range;

  let start = 0;
  let end = fileSize - 1;
  let statusCode = 200;
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
  };

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }
    start = match[1] ? parseInt(match[1], 10) : 0;
    end = match[2] ? parseInt(match[2], 10) : fileSize - 1;

    if (Number.isNaN(start) || Number.isNaN(end) || start >= fileSize || end >= fileSize || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }

    statusCode = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${fileSize}`;
    headers['Content-Length'] = end - start + 1;
  } else {
    headers['Content-Length'] = fileSize;
  }

  res.writeHead(statusCode, headers);

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(video.path, { start, end });
  if (!activeStreamsByVideo.has(video.id)) {
    activeStreamsByVideo.set(video.id, new Set());
  }
  const tracked = activeStreamsByVideo.get(video.id);
  tracked.add(stream);

  const cleanup = () => {
    tracked.delete(stream);
    if (tracked.size === 0) activeStreamsByVideo.delete(video.id);
    if (!stream.destroyed) stream.destroy();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  stream.on('end', cleanup);
  stream.on('error', () => {
    cleanup();
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
  });

  stream.pipe(res);
}

/**
 * Fallback live-transcoded MP4 preview stream (fragmented MP4) for codecs
 * the browser cannot natively decode (e.g., certain AVI/WMV/DTS/PCM MKVs).
 */
export function streamTranscodedPreview(req, res, video, startSec = 0) {
  if (!video || !video.path || !fs.existsSync(video.path)) {
    res.writeHead(404);
    res.end('Video not found');
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Cache-Control': 'no-store',
  });

  const ss = Math.max(0, Number(startSec) || 0);
  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    ...(ss > 0 ? ['-ss', ss.toFixed(3)] : []),
    '-i', video.path,
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '24',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-ac', '2',
    '-b:a', '128k',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4',
    'pipe:1',
  ];

  const proc = spawn(FFMPEG_BIN, args, { windowsHide: true });
  proc.stdout.pipe(res);

  const killProc = () => {
    try {
      proc.kill('SIGTERM');
    } catch {}
  };
  req.on('close', killProc);
  res.on('close', killProc);
  proc.on('error', killProc);
}
