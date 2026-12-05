import {
  AlertCircle,
  Camera,
  CameraOff,
  ChevronDown,
  Headphones,
  Mic,
  RefreshCw,
  Volume2,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useMediaDevices } from '../hooks/useMediaDevices';
import { useTranslation } from '../hooks/useTranslation';
import type { MediaPreferences } from '../services/mediaManager';

export interface MediaSettingsContentProps {
  /** Must be true only while this view is visible; when false all preview tracks stop immediately */
  active: boolean;
  callActive: boolean;
  callAudioEnabled?: boolean;
  callScreenSharing?: boolean;
  activeCallLocalStream: MediaStream | null;
  onHotSwitchAudio: (prefs: MediaPreferences) => Promise<void>;
  onHotSwitchVideo: (prefs: MediaPreferences) => Promise<void>;
}

const AUDIO_TOGGLE_KEYS = [
  'noiseSuppression',
  'echoCancellation',
  'autoGainControl',
] as const;

export function MediaSettingsContent({
  active,
  callActive,
  callAudioEnabled = true,
  callScreenSharing = false,
  activeCallLocalStream,
  onHotSwitchAudio,
  onHotSwitchVideo,
}: MediaSettingsContentProps) {
  const { t } = useTranslation();
  const {
    devices,
    preferences,
    supportsAudioOutput,
    loadingDevices,
    permissionError,
    switchingDevice,
    switchError,
    micLevel,
    micError,
    cameraPreviewStream,
    cameraPreviewActive,
    cameraPreviewError,
    testingSpeaker,
    speakerTestError,
    refreshDevices,
    selectAudioInput,
    selectAudioOutput,
    selectVideoInput,
    toggleAudioConstraint,
    setCameraPreviewEnabled,
    testSpeaker,
  } = useMediaDevices({
    active,
    callActive,
    callScreenSharing,
    activeCallLocalStream,
    onHotSwitchAudio,
    onHotSwitchVideo,
  });

  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoPreviewRef.current;
    if (!el) return;
    el.srcObject = cameraPreviewStream;
    return () => {
      el.srcObject = null;
    };
  }, [cameraPreviewStream]);

  const micPercent = Math.round(micLevel * 100);
  const micMutedInCall = callActive && !callAudioEnabled;

  // Ensure the currently selected value always exists in options
  const hasExplicitDefaultAudioIn = devices.audioInputs.some((d) => d.deviceId === 'default');
  const hasExplicitDefaultAudioOut = devices.audioOutputs.some((d) => d.deviceId === 'default');
  const hasExplicitDefaultVideoIn = devices.videoInputs.some((d) => d.deviceId === 'default');

  const AUDIO_TOGGLES: Array<{
    key: (typeof AUDIO_TOGGLE_KEYS)[number];
    title: string;
    description: string;
  }> = [
    {
      key: 'noiseSuppression',
      title: t('media.noiseSuppression'),
      description: t('media.noiseSuppressionHint'),
    },
    {
      key: 'echoCancellation',
      title: t('media.echoCancellation'),
      description: t('media.echoCancellationHint'),
    },
    {
      key: 'autoGainControl',
      title: t('media.autoGainControl'),
      description: t('media.autoGainControlHint'),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top context row */}
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
          {callActive ? t('media.liveSwitchDesc') : t('media.savedSwitchDesc')}
        </p>
        <button
          type="button"
          onClick={() => void refreshDevices()}
          disabled={loadingDevices}
          className="btn-tactile h-9 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap disabled:opacity-50"
          title={t('media.refreshDevicesTip')}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingDevices ? 'animate-spin' : ''}`} />
          <span>{t('media.refreshBtn')}</span>
        </button>
      </div>

      {/* Permission / hot-switch errors */}
      {(permissionError || switchError) && (
        <div className="p-3.5 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/25 flex items-start gap-2.5 text-xs text-[#EF4444]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            {permissionError && <p>{permissionError}</p>}
            {switchError && <p>{switchError}</p>}
          </div>
        </div>
      )}

      {/* 1. Microphone + Live Volume Meter */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="void-mic-select"
            className="text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-2"
          >
            <Mic className="w-4 h-4 text-[var(--text-secondary)]" />
            <span>{t('media.microphone')}</span>
          </label>
          {switchingDevice && (
            <span className="text-[11px] font-mono text-[var(--text-muted)]">
              {t('media.applying')}
            </span>
          )}
        </div>

        <div className="relative">
          <select
            id="void-mic-select"
            value={preferences.audioInputId}
            onChange={(e) => void selectAudioInput(e.target.value)}
            disabled={switchingDevice}
            className="w-full min-h-[44px] pl-3.5 pr-10 py-2.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] appearance-none cursor-pointer focus:outline-none focus:border-[var(--accent-color)] disabled:opacity-60 truncate"
          >
            {!hasExplicitDefaultAudioIn && (
              <option value="default" className="bg-[var(--bg-secondary)] text-[var(--text-primary)]">
                {t('media.defaultMic')}
              </option>
            )}
            {devices.audioInputs.map((dev) => (
              <option
                key={dev.deviceId}
                value={dev.deviceId}
                className="bg-[var(--bg-secondary)] text-[var(--text-primary)]"
              >
                {dev.label}
              </option>
            ))}
          </select>
          <ChevronDown className="w-4 h-4 text-[var(--text-muted)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        </div>

        {/* Live AnalyserNode Volume Indicator */}
        <div className="p-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[var(--text-secondary)]">
              {micError
                ? micError
                : micMutedInCall
                ? t('media.micMutedInCall')
                : micPercent > 6
                ? t('media.micReceiving')
                : t('media.micCheckLevel')}
            </span>
            <span className="font-mono tabular-nums text-[var(--text-muted)]">
              {micMutedInCall ? 'MUTE' : `${micPercent}%`}
            </span>
          </div>

          <div
            className="h-2.5 w-full rounded-full bg-[var(--bg-primary)] border border-[var(--border-color)] overflow-hidden p-[1px]"
            role="meter"
            aria-label={t('media.micMeterAria')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={micMutedInCall ? 0 : micPercent}
          >
            <div
              className="h-full rounded-full transition-[transform,background-color] duration-75 origin-left"
              style={{
                transform: `scaleX(${micMutedInCall ? 0 : Math.max(0.015, micLevel)})`,
                backgroundColor:
                  micLevel > 0.85 ? '#EF4444' : micLevel > 0.6 ? '#F59E0B' : '#22C55E',
              }}
            />
          </div>
        </div>
      </section>

      {/* 2. Audio Output / Speakers (Hidden automatically when setSinkId is unsupported, e.g. Android WebView) */}
      {supportsAudioOutput && (
        <section className="space-y-3 pt-4 border-t border-[var(--border-color)]">
          <label
            htmlFor="void-speaker-select"
            className="text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-2"
          >
            <Headphones className="w-4 h-4 text-[var(--text-secondary)]" />
            <span>{t('media.speakersOutputLabel')}</span>
          </label>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <select
                id="void-speaker-select"
                value={preferences.audioOutputId}
                onChange={(e) => selectAudioOutput(e.target.value)}
                className="w-full min-h-[44px] pl-3.5 pr-10 py-2.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] appearance-none cursor-pointer focus:outline-none focus:border-[var(--accent-color)] truncate"
              >
                {!hasExplicitDefaultAudioOut && (
                  <option
                    value="default"
                    className="bg-[var(--bg-secondary)] text-[var(--text-primary)]"
                  >
                    {t('media.systemDefaultOutput')}
                  </option>
                )}
                {devices.audioOutputs.map((dev) => (
                  <option
                    key={dev.deviceId}
                    value={dev.deviceId}
                    className="bg-[var(--bg-secondary)] text-[var(--text-primary)]"
                  >
                    {dev.label}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-[var(--text-muted)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            <button
              type="button"
              onClick={() => void testSpeaker()}
              disabled={testingSpeaker}
              className="btn-tactile min-h-[44px] px-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-2 shrink-0 whitespace-nowrap disabled:opacity-60"
            >
              <Volume2 className={`w-4 h-4 shrink-0 ${testingSpeaker ? 'text-[#22C55E]' : ''}`} />
              <span>{testingSpeaker ? t('media.playing') : t('media.testSoundShort')}</span>
            </button>
          </div>

          {speakerTestError && <p className="text-xs text-[#EF4444]">{speakerTestError}</p>}
        </section>
      )}

      {/* 3. Audio Processing Switches (DSP Constraints) */}
      <section className="space-y-3 pt-4 border-t border-[var(--border-color)]">
        <div className="text-xs font-semibold text-[var(--text-primary)]">
          {t('media.voiceProcessing')}
        </div>

        <div className="divide-y divide-[var(--border-color)] rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] overflow-hidden">
          {AUDIO_TOGGLES.map((item) => {
            const enabled = preferences[item.key];
            return (
              <div
                key={item.key}
                className="px-4 py-3.5 flex items-center justify-between gap-4 min-h-[56px]"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    {item.title}
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-snug">
                    {item.description}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={item.title}
                  disabled={switchingDevice}
                  onClick={() => void toggleAudioConstraint(item.key)}
                  className={`btn-tactile w-11 h-6 rounded-full transition-colors relative shrink-0 disabled:opacity-60 ${
                    enabled
                      ? 'bg-[#22C55E]'
                      : 'bg-[var(--bg-elevated)] border border-[var(--border-color)]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                      enabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Camera Selector + Guarded Live Preview */}
      <section className="space-y-3 pt-4 border-t border-[var(--border-color)]">
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor="void-camera-select"
            className="text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-2"
          >
            <Camera className="w-4 h-4 text-[var(--text-secondary)]" />
            <span>{t('media.camera')}</span>
          </label>

          <button
            type="button"
            onClick={() => setCameraPreviewEnabled(!cameraPreviewActive)}
            className="btn-tactile h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {cameraPreviewActive ? (
              <>
                <CameraOff className="w-3.5 h-3.5" />
                <span>{t('media.disablePreview')}</span>
              </>
            ) : (
              <>
                <Camera className="w-3.5 h-3.5" />
                <span>{t('media.enablePreview')}</span>
              </>
            )}
          </button>
        </div>

        <div className="relative">
          <select
            id="void-camera-select"
            value={preferences.videoInputId}
            onChange={(e) => void selectVideoInput(e.target.value)}
            disabled={switchingDevice || devices.videoInputs.length === 0}
            className="w-full min-h-[44px] pl-3.5 pr-10 py-2.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] appearance-none cursor-pointer focus:outline-none focus:border-[var(--accent-color)] disabled:opacity-60 truncate"
          >
            {devices.videoInputs.length === 0 ? (
              <option value="default" className="bg-[var(--bg-secondary)] text-[var(--text-primary)]">
                {t('media.cameraNotFound')}
              </option>
            ) : (
              <>
                {!hasExplicitDefaultVideoIn && (
                  <option
                    value="default"
                    className="bg-[var(--bg-secondary)] text-[var(--text-primary)]"
                  >
                    {t('media.defaultCamera')}
                  </option>
                )}
                {devices.videoInputs.map((dev) => (
                  <option
                    key={dev.deviceId}
                    value={dev.deviceId}
                    className="bg-[var(--bg-secondary)] text-[var(--text-primary)]"
                  >
                    {dev.label}
                  </option>
                ))}
              </>
            )}
          </select>
          <ChevronDown className="w-4 h-4 text-[var(--text-muted)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        </div>

        {/* Live Camera Preview Frame */}
        <div className="aspect-video w-full rounded-xl bg-[#050505] border border-[var(--border-color)] overflow-hidden relative flex items-center justify-center">
          {cameraPreviewStream ? (
            <video
              ref={videoPreviewRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover scale-x-[-1]"
            />
          ) : (
            <div className="px-6 text-center space-y-2">
              <CameraOff className="w-6 h-6 text-[#71717A] mx-auto" />
              <p className="text-xs text-[#A1A1AA] max-w-xs leading-relaxed">
                {cameraPreviewError
                  ? cameraPreviewError
                  : !cameraPreviewActive
                  ? t('media.previewPaused')
                  : devices.videoInputs.length === 0
                  ? t('media.connectCameraPrompt')
                  : t('media.initializingVideo')}
              </p>
            </div>
          )}
        </div>

        <p className="text-[11px] text-[var(--text-muted)]">
          {t('media.cameraPrivacyNote')}
        </p>
      </section>
    </div>
  );
}
