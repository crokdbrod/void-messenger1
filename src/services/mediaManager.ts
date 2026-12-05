import { clampPeerVolume } from '../core/peerAudioPrefs';
import { translate } from '../i18n';

/**
 * Isolated Media Device & Stream Service (React-agnostic).
 * Designed with clean boundaries so device enumeration, stream acquisition,
 * and sink routing can later be bridged to native Rust / Tauri audio-video backends.
 */

interface RemoteBoostPipelineEntry {
  streamId: string;
  audioTrackId: string;
  source: MediaStreamAudioSourceNode;
  gainNode: GainNode;
  destination: MediaStreamAudioDestinationNode;
}

export interface MediaPreferences {
  audioInputId: string;
  audioOutputId: string;
  videoInputId: string;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
}

export interface MediaDeviceOption {
  deviceId: string;
  groupId: string;
  kind: MediaDeviceKind;
  label: string;
}

export interface CategorizedMediaDevices {
  audioInputs: MediaDeviceOption[];
  audioOutputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
  hasLabels: boolean;
}

export interface PermissionEnumerateResult {
  devices: CategorizedMediaDevices;
  permissionError: string | null;
}

type PreferencesListener = (prefs: MediaPreferences) => void;

const STORAGE_KEY = 'void_media_preferences_v1';

export const DEFAULT_MEDIA_PREFERENCES: MediaPreferences = {
  audioInputId: 'default',
  audioOutputId: 'default',
  videoInputId: 'default',
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
};

function readPreferencesFromStorage(): MediaPreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_MEDIA_PREFERENCES };
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MEDIA_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<MediaPreferences>;
    return {
      audioInputId:
        typeof parsed.audioInputId === 'string' && parsed.audioInputId.length > 0
          ? parsed.audioInputId
          : 'default',
      audioOutputId:
        typeof parsed.audioOutputId === 'string' && parsed.audioOutputId.length > 0
          ? parsed.audioOutputId
          : 'default',
      videoInputId:
        typeof parsed.videoInputId === 'string' && parsed.videoInputId.length > 0
          ? parsed.videoInputId
          : 'default',
      noiseSuppression:
        typeof parsed.noiseSuppression === 'boolean'
          ? parsed.noiseSuppression
          : DEFAULT_MEDIA_PREFERENCES.noiseSuppression,
      echoCancellation:
        typeof parsed.echoCancellation === 'boolean'
          ? parsed.echoCancellation
          : DEFAULT_MEDIA_PREFERENCES.echoCancellation,
      autoGainControl:
        typeof parsed.autoGainControl === 'boolean'
          ? parsed.autoGainControl
          : DEFAULT_MEDIA_PREFERENCES.autoGainControl,
    };
  } catch {
    return { ...DEFAULT_MEDIA_PREFERENCES };
  }
}

function writePreferencesToStorage(prefs: MediaPreferences): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

/**
 * Generates a short, warm two-note harmonic chime as a 16-bit PCM WAV Blob.
 * Using an <audio> element with a Blob URL guarantees setSinkId() routes the
 * test sound to the exact selected speakers / headphones across WebView2 & browsers.
 */
function buildTestChimeWavBlob(): Blob {
  const sampleRate = 44100;
  const durationSec = 0.72;
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Warm two-step chord: C5 (523.25 Hz) -> G5 (783.99 Hz) with gentle overtone
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;

    // First bell note: 0.00s .. 0.45s
    if (t < 0.45) {
      const env1 = Math.min(1, t / 0.015) * Math.exp(-t * 7.5);
      sample += (Math.sin(2 * Math.PI * 523.25 * t) * 0.7 + Math.sin(2 * Math.PI * 1046.5 * t) * 0.18) * env1;
    }

    // Second harmonic note: 0.16s .. 0.72s
    if (t >= 0.16) {
      const t2 = t - 0.16;
      const env2 = Math.min(1, t2 / 0.015) * Math.exp(-t2 * 6.2);
      sample += (Math.sin(2 * Math.PI * 783.99 * t2) * 0.65 + Math.sin(2 * Math.PI * 1567.98 * t2) * 0.15) * env2;
    }

    const clamped = Math.max(-1, Math.min(1, sample * 0.36));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

class MediaManagerService {
  private prefs: MediaPreferences = readPreferencesFromStorage();
  private listeners: Set<PreferencesListener> = new Set();
  private activeTestAudio: HTMLAudioElement | null = null;
  private activeTestUrl: string | null = null;
  private boostAudioCtx: AudioContext | null = null;
  private remoteBoostPipelines = new WeakMap<HTMLAudioElement, RemoteBoostPipelineEntry>();

  public getPreferences(): MediaPreferences {
    return { ...this.prefs };
  }

  public updatePreferences(patch: Partial<MediaPreferences>): MediaPreferences {
    const next: MediaPreferences = {
      ...this.prefs,
      ...patch,
    };
    this.prefs = next;
    writePreferencesToStorage(next);
    this.notifyListeners();
    return { ...next };
  }

  public subscribePreferences(listener: PreferencesListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    const snapshot = { ...this.prefs };
    this.listeners.forEach((fn) => fn(snapshot));
  }

  public isMediaDevicesSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices) &&
      typeof navigator.mediaDevices.enumerateDevices === 'function'
    );
  }

  public supportsAudioOutputSelection(): boolean {
    return (
      typeof HTMLMediaElement !== 'undefined' &&
      'setSinkId' in HTMLMediaElement.prototype
    );
  }

  public async enumerateDevices(): Promise<CategorizedMediaDevices> {
    if (!this.isMediaDevicesSupported()) {
      return {
        audioInputs: [],
        audioOutputs: [],
        videoInputs: [],
        hasLabels: false,
      };
    }

    const raw = await navigator.mediaDevices.enumerateDevices();
    let hasLabels = false;
    const audioInputs: MediaDeviceOption[] = [];
    const audioOutputs: MediaDeviceOption[] = [];
    const videoInputs: MediaDeviceOption[] = [];

    const seenByKind: Record<MediaDeviceKind, Set<string>> = {
      audioinput: new Set(),
      audiooutput: new Set(),
      videoinput: new Set(),
    };

    for (const d of raw) {
      const id = d.deviceId;
      if (!id && !d.label) continue;
      const dedupeKey = id || `${d.kind}-${d.groupId}-${d.label}`;
      if (seenByKind[d.kind].has(dedupeKey)) continue;
      seenByKind[d.kind].add(dedupeKey);

      if (d.label && d.label.trim().length > 0) {
        hasLabels = true;
      }

      if (d.kind === 'audioinput') {
        audioInputs.push({
          deviceId: id,
          groupId: d.groupId,
          kind: d.kind,
          label:
            d.label.trim() ||
            (id === 'default'
              ? translate('media.defaultMic')
              : translate('media.micSlot', { index: audioInputs.length + 1 })),
        });
      } else if (d.kind === 'audiooutput') {
        audioOutputs.push({
          deviceId: id,
          groupId: d.groupId,
          kind: d.kind,
          label:
            d.label.trim() ||
            (id === 'default'
              ? translate('media.defaultSpeakers')
              : translate('media.outputSlot', { index: audioOutputs.length + 1 })),
        });
      } else if (d.kind === 'videoinput') {
        videoInputs.push({
          deviceId: id,
          groupId: d.groupId,
          kind: d.kind,
          label:
            d.label.trim() ||
            translate('media.cameraSlot', { index: videoInputs.length + 1 }),
        });
      }
    }

    return { audioInputs, audioOutputs, videoInputs, hasLabels };
  }

  /**
   * Checks whether previously persisted deviceIds are still connected.
   * If a saved device was unplugged, falls back cleanly to 'default'.
   */
  public reconcilePreferencesWithDevices(devices: CategorizedMediaDevices): MediaPreferences {
    const patch: Partial<MediaPreferences> = {};

    if (
      this.prefs.audioInputId !== 'default' &&
      devices.audioInputs.length > 0 &&
      !devices.audioInputs.some((d) => d.deviceId === this.prefs.audioInputId)
    ) {
      patch.audioInputId = 'default';
    }

    if (
      this.prefs.audioOutputId !== 'default' &&
      devices.audioOutputs.length > 0 &&
      !devices.audioOutputs.some((d) => d.deviceId === this.prefs.audioOutputId)
    ) {
      patch.audioOutputId = 'default';
    }

    if (
      this.prefs.videoInputId !== 'default' &&
      devices.videoInputs.length > 0 &&
      !devices.videoInputs.some((d) => d.deviceId === this.prefs.videoInputId)
    ) {
      patch.videoInputId = 'default';
    }

    if (Object.keys(patch).length > 0) {
      return this.updatePreferences(patch);
    }
    return this.getPreferences();
  }

  /**
   * If device labels are empty (permissions not granted yet), requests a brief
   * temporary getUserMedia handle, immediately stops all tracks to release hardware,
   * and re-enumerates devices with full human-readable labels.
   */
  public async ensureDeviceLabels(): Promise<PermissionEnumerateResult> {
    const initial = await this.enumerateDevices();
    if (initial.hasLabels || !this.isMediaDevicesSupported()) {
      this.reconcilePreferencesWithDevices(initial);
      return { devices: initial, permissionError: null };
    }

    if (typeof navigator.mediaDevices.getUserMedia !== 'function') {
      this.reconcilePreferencesWithDevices(initial);
      return { devices: initial, permissionError: null };
    }

    let permissionError: string | null = null;
    let tempStream: MediaStream | null = null;

    try {
      // Try requesting both audio & video first so both mic and camera labels unlock
      tempStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    } catch {
      // If camera is missing/denied, try audio only
      try {
        tempStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        // Last resort: try video only
        try {
          tempStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        } catch (err) {
          permissionError =
            err instanceof Error && err.name === 'NotAllowedError'
              ? translate('media.errPermDeniedLabels')
              : translate('media.errMediaAccessLabels');
        }
      }
    } finally {
      // Immediately release all temporary hardware tracks so mic/webcam LEDs turn off
      if (tempStream) {
        this.stopStream(tempStream);
      }
    }

    const updated = await this.enumerateDevices();
    this.reconcilePreferencesWithDevices(updated);
    return { devices: updated, permissionError };
  }

  public subscribeDeviceChange(handler: () => void): () => void {
    if (!this.isMediaDevicesSupported()) {
      return () => undefined;
    }
    navigator.mediaDevices.addEventListener('devicechange', handler);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handler);
    };
  }

  public buildAudioConstraints(
    overridePrefs?: Partial<MediaPreferences>,
    useExactDevice = true
  ): MediaTrackConstraints {
    const p = { ...this.prefs, ...overridePrefs };
    const constraints: MediaTrackConstraints = {
      noiseSuppression: p.noiseSuppression,
      echoCancellation: p.echoCancellation,
      autoGainControl: p.autoGainControl,
    };
    if (p.audioInputId && p.audioInputId !== 'default') {
      constraints.deviceId = useExactDevice
        ? { exact: p.audioInputId }
        : { ideal: p.audioInputId };
    }
    return constraints;
  }

  public buildVideoConstraints(
    overridePrefs?: Partial<MediaPreferences>,
    useExactDevice = true
  ): MediaTrackConstraints {
    const p = { ...this.prefs, ...overridePrefs };
    const constraints: MediaTrackConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    };
    if (p.videoInputId && p.videoInputId !== 'default') {
      constraints.deviceId = useExactDevice
        ? { exact: p.videoInputId }
        : { ideal: p.videoInputId };
    }
    return constraints;
  }

  /**
   * Acquires an audio MediaStream honoring saved deviceId + DSP switches.
   * Automatically falls back to the system default microphone if the saved device was unplugged.
   */
  public async acquireAudioStream(
    overridePrefs?: Partial<MediaPreferences>
  ): Promise<MediaStream> {
    const p = { ...this.prefs, ...overridePrefs };
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: this.buildAudioConstraints(p, true),
        video: false,
      });
    } catch (err) {
      if (
        p.audioInputId !== 'default' &&
        err instanceof Error &&
        (err.name === 'OverconstrainedError' ||
          err.name === 'NotFoundError' ||
          err.name === 'ConstraintNotSatisfiedError')
      ) {
        this.updatePreferences({ audioInputId: 'default' });
        return navigator.mediaDevices.getUserMedia({
          audio: this.buildAudioConstraints({ ...p, audioInputId: 'default' }, false),
          video: false,
        });
      }
      throw err;
    }
  }

  /**
   * Acquires a video MediaStream honoring saved camera deviceId.
   * Automatically falls back to the system default camera if the saved webcam was unplugged.
   */
  public async acquireVideoStream(
    overridePrefs?: Partial<MediaPreferences>
  ): Promise<MediaStream> {
    const p = { ...this.prefs, ...overridePrefs };
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: this.buildVideoConstraints(p, true),
      });
    } catch (err) {
      if (
        p.videoInputId !== 'default' &&
        err instanceof Error &&
        (err.name === 'OverconstrainedError' ||
          err.name === 'NotFoundError' ||
          err.name === 'ConstraintNotSatisfiedError')
      ) {
        this.updatePreferences({ videoInputId: 'default' });
        return navigator.mediaDevices.getUserMedia({
          audio: false,
          video: this.buildVideoConstraints({ ...p, videoInputId: 'default' }, false),
        });
      }
      throw err;
    }
  }

  /**
   * Acquires combined audio/video stream for call initiation using current saved preferences.
   */
  public async acquireCallStream(options: {
    audio: boolean;
    video: boolean;
  }): Promise<MediaStream> {
    if (options.audio && !options.video) {
      return this.acquireAudioStream();
    }
    if (!options.audio && options.video) {
      return this.acquireVideoStream();
    }
    if (!options.audio && !options.video) {
      return new MediaStream();
    }

    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: this.buildAudioConstraints(undefined, true),
        video: this.buildVideoConstraints(undefined, true),
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === 'OverconstrainedError' ||
          err.name === 'NotFoundError' ||
          err.name === 'ConstraintNotSatisfiedError')
      ) {
        // Fallback: acquire audio and video individually with auto-fallback to default
        const combined = new MediaStream();
        const [audioRes, videoRes] = await Promise.allSettled([
          this.acquireAudioStream(),
          this.acquireVideoStream(),
        ]);
        if (audioRes.status === 'fulfilled') {
          audioRes.value.getAudioTracks().forEach((t) => combined.addTrack(t));
        }
        if (videoRes.status === 'fulfilled') {
          videoRes.value.getVideoTracks().forEach((t) => combined.addTrack(t));
        }
        if (combined.getTracks().length > 0) {
          return combined;
        }
      }
      throw err;
    }
  }

  public stopStream(stream: MediaStream | null | undefined): void {
    if (!stream) return;
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignore already stopped track
      }
    });
  }

  /**
   * Routes an HTMLAudioElement or HTMLVideoElement to the chosen output device
   * via HTMLMediaElement.setSinkId() if supported by the current runtime.
   */
  public async applyAudioOutputSink(
    element: HTMLMediaElement | null,
    deviceId?: string
  ): Promise<boolean> {
    if (!element || !this.supportsAudioOutputSelection()) {
      return false;
    }
    if (typeof element.setSinkId !== 'function') {
      return false;
    }
    const targetId = deviceId ?? this.prefs.audioOutputId;
    const sinkId = !targetId || targetId === 'default' ? '' : targetId;
    try {
      await element.setSinkId(sinkId);
      return true;
    } catch (err) {
      // Fallback to system default sink if the saved headset was disconnected
      if (sinkId !== '') {
        try {
          await element.setSinkId('');
          this.updatePreferences({ audioOutputId: 'default' });
          return true;
        } catch {
          // Ignore secondary sink error
        }
      }
      console.warn('[VOID Media] setSinkId failed:', err);
      return false;
    }
  }

  /**
   * Plays a pleasant short test chime explicitly routed to the chosen audio output device.
   */
  public async playSpeakerTestTone(deviceId?: string): Promise<void> {
    this.stopSpeakerTestTone();

    const blob = buildTestChimeWavBlob();
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.volume = 0.9;
    this.activeTestAudio = audio;
    this.activeTestUrl = url;

    await this.applyAudioOutputSink(audio, deviceId ?? this.prefs.audioOutputId);

    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        if (this.activeTestAudio === audio) {
          this.activeTestAudio = null;
        }
        if (this.activeTestUrl === url) {
          this.activeTestUrl = null;
        }
        URL.revokeObjectURL(url);
      };

      audio.onended = () => {
        cleanup();
        resolve();
      };
      audio.onerror = () => {
        cleanup();
        reject(new Error(translate('media.errTestTone')));
      };

      audio.play().catch((err) => {
        cleanup();
        reject(err instanceof Error ? err : new Error(translate('media.errAudioBlocked')));
      });
    });
  }

  public stopSpeakerTestTone(): void {
    if (this.activeTestAudio) {
      try {
        this.activeTestAudio.pause();
        this.activeTestAudio.currentTime = 0;
      } catch {
        // Ignore
      }
      this.activeTestAudio = null;
    }
    if (this.activeTestUrl) {
      URL.revokeObjectURL(this.activeTestUrl);
      this.activeTestUrl = null;
    }
  }

  /**
   * Starts real-time RMS volume metering on an audio MediaStream via AudioContext + AnalyserNode.
   * Returns a cleanup function that cancels RAF and closes the AudioContext immediately.
   */
  public createMicLevelMonitor(
    stream: MediaStream,
    onLevel: (level: number) => void
  ): () => void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtx || stream.getAudioTracks().length === 0) {
      onLevel(0);
      return () => undefined;
    }

    let stopped = false;
    let rafId = 0;
    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;

    try {
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const samples = new Uint8Array(analyser.fftSize);
      let smoothed = 0;

      const tick = () => {
        if (stopped || !analyser) return;
        analyser.getByteTimeDomainData(samples);
        let sumSquares = 0;
        for (let i = 0; i < samples.length; i++) {
          const normalized = (samples[i] - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / samples.length);
        // Perceptual boost so normal speech fills ~35-85% of the bar
        const boosted = Math.min(1, Math.pow(rms * 3.4, 0.8));
        smoothed = smoothed * 0.55 + boosted * 0.45;
        onLevel(smoothed < 0.01 ? 0 : smoothed);
        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);
    } catch {
      onLevel(0);
    }

    return () => {
      stopped = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      try {
        source?.disconnect();
      } catch {
        // Ignore
      }
      try {
        analyser?.disconnect();
      } catch {
        // Ignore
      }
      if (ctx) {
        void ctx.close().catch(() => undefined);
      }
      onLevel(0);
    };
  }

  private getOrCreateBoostAudioContext(): AudioContext | null {
    try {
      if (this.boostAudioCtx && this.boostAudioCtx.state !== 'closed') {
        if (this.boostAudioCtx.state === 'suspended') {
          void this.boostAudioCtx.resume().catch(() => undefined);
        }
        return this.boostAudioCtx;
      }
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.boostAudioCtx = new AudioCtx();
      if (this.boostAudioCtx.state === 'suspended') {
        void this.boostAudioCtx.resume().catch(() => undefined);
      }
      return this.boostAudioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Disconnects any active AudioContext GainNode boost pipeline attached to an <audio> element.
   */
  public cleanupRemoteAudioPipeline(audioEl: HTMLAudioElement | null, clearSrc = true): void {
    if (!audioEl) return;
    const entry = this.remoteBoostPipelines.get(audioEl);
    if (entry) {
      try {
        entry.source.disconnect();
      } catch {
        // Ignore
      }
      try {
        entry.gainNode.disconnect();
      } catch {
        // Ignore
      }
      this.remoteBoostPipelines.delete(audioEl);
    }
    if (clearSrc && audioEl.srcObject) {
      audioEl.srcObject = null;
    }
  }

  /**
   * Safe WebView2 / Chromium / Android remote audio playback pipeline supporting 0-200% volume:
   * - 0-100%: uses direct raw MediaStream + audioEl.volume = volume / 100 (maximally reliable).
   * - 101-200%: routes through AudioContext -> MediaStreamAudioSourceNode -> GainNode -> MediaStreamAudioDestinationNode -> audioEl.srcObject,
   *   wrapped in strict try/catch with automatic fallback to audioEl.volume = 1 on raw stream if WebView blocks AudioContext.
   */
  public applyRemoteAudioPipeline(
    audioEl: HTMLAudioElement | null,
    stream: MediaStream | null,
    options: { volumePercent: number; muted: boolean; audioOutputId?: string }
  ): void {
    if (!audioEl) return;

    const vol = clampPeerVolume(options.volumePercent);
    audioEl.muted = Boolean(options.muted);
    void this.applyAudioOutputSink(audioEl, options.audioOutputId);

    if (!stream) {
      this.cleanupRemoteAudioPipeline(audioEl, true);
      return;
    }

    const audioTracks = stream.getAudioTracks();

    // Standard 0..100% path (or stream has no audio tracks yet): direct HTMLAudioElement.volume
    if (vol <= 100 || audioTracks.length === 0) {
      this.cleanupRemoteAudioPipeline(audioEl, false);
      audioEl.volume = Math.max(0, Math.min(1, vol / 100));
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      void audioEl.play().catch(() => undefined);
      return;
    }

    // Boost 101..200% path via AudioContext + GainNode -> MediaStreamDestination -> <audio>
    try {
      const ctx = this.getOrCreateBoostAudioContext();
      if (!ctx) {
        throw new Error('AudioContext unavailable');
      }

      const firstAudioTrackId = audioTracks[0]?.id || '';
      const existing = this.remoteBoostPipelines.get(audioEl);
      const gainValue = vol / 100;

      if (
        existing &&
        existing.streamId === stream.id &&
        existing.audioTrackId === firstAudioTrackId
      ) {
        existing.gainNode.gain.value = gainValue;
        audioEl.volume = 1;
        if (audioEl.srcObject !== existing.destination.stream) {
          audioEl.srcObject = existing.destination.stream;
        }
      } else {
        this.cleanupRemoteAudioPipeline(audioEl, false);
        const source = ctx.createMediaStreamSource(stream);
        const gainNode = ctx.createGain();
        gainNode.gain.value = gainValue;
        const destination = ctx.createMediaStreamDestination();
        source.connect(gainNode);
        gainNode.connect(destination);

        this.remoteBoostPipelines.set(audioEl, {
          streamId: stream.id,
          audioTrackId: firstAudioTrackId,
          source,
          gainNode,
          destination,
        });

        audioEl.volume = 1;
        audioEl.srcObject = destination.stream;
      }

      void audioEl.play().catch(() => undefined);
    } catch {
      // Automatic fallback to standard HTMLAudioElement.volume = 1 on raw WebRTC stream
      this.cleanupRemoteAudioPipeline(audioEl, false);
      audioEl.volume = 1;
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      void audioEl.play().catch(() => undefined);
    }
  }
}

export const mediaManager = new MediaManagerService();
