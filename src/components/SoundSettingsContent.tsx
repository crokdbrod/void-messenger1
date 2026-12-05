import {
  AlertCircle,
  Play,
  RotateCcw,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../hooks/useTranslation';
import {
  SOUND_EVENT_CATALOG,
  soundEffects,
  type SoundEffectsSnapshot,
  type SoundEventId,
} from '../services/soundEffects';
import { formatBytes } from '../utils/format';

interface SoundSettingsContentProps {
  soundEnabled: boolean;
  desktopNotifications: boolean;
  notifHint: string | null;
  onToggleSoundEnabled: () => void;
  onToggleDesktopNotifications: () => void;
}

/**
 * Settings view for interface sound effects, master volume control,
 * OS desktop notifications, and per-event custom audio upload (IndexedDB <= 3 MB).
 */
export function SoundSettingsContent({
  soundEnabled,
  desktopNotifications,
  notifHint,
  onToggleSoundEnabled,
  onToggleDesktopNotifications,
}: SoundSettingsContentProps) {
  const { t, locale } = useTranslation();
  const [snapshot, setSnapshot] = useState<SoundEffectsSnapshot>(() =>
    soundEffects.getSnapshot()
  );
  const [uploadingEvent, setUploadingEvent] = useState<SoundEventId | null>(null);
  const [soundError, setSoundError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadEventRef = useRef<SoundEventId | null>(null);

  useEffect(() => {
    void soundEffects.hydrate();
    const unsub = soundEffects.subscribe((next) => {
      setSnapshot(next);
    });
    return () => {
      unsub();
      soundEffects.stopPreview();
    };
  }, []);

  const volumePercent = Math.round(snapshot.volume * 100);

  const handleOpenUpload = (eventId: SoundEventId) => {
    setSoundError(null);
    pendingUploadEventRef.current = eventId;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (file: File | undefined) => {
    const targetEvent = pendingUploadEventRef.current;
    pendingUploadEventRef.current = null;
    if (!file || !targetEvent) return;

    setSoundError(null);
    setUploadingEvent(targetEvent);
    try {
      await soundEffects.uploadCustomSound(targetEvent, file);
    } catch (err) {
      setSoundError(
        err instanceof Error ? err.message : t('sound.saveAudioError')
      );
    } finally {
      setUploadingEvent(null);
    }
  };

  const handlePreview = async (eventId: SoundEventId) => {
    setSoundError(null);
    try {
      await soundEffects.preview(eventId);
    } catch (err) {
      setSoundError(
        err instanceof Error ? err.message : t('sound.previewError')
      );
    }
  };

  const handleReset = async (eventId: SoundEventId) => {
    setSoundError(null);
    try {
      await soundEffects.resetCustomSound(eventId);
    } catch (err) {
      setSoundError(
        err instanceof Error ? err.message : t('sound.resetError')
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Hidden shared file input for custom audio upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".mp3,.wav,.ogg,audio/mpeg,audio/wav,audio/ogg"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          void handleFileChange(f);
          e.target.value = '';
        }}
      />

      {/* General switches */}
      <div className="divide-y divide-[var(--border-color)] rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] overflow-hidden">
        <div className="p-4 flex items-center justify-between gap-4 min-h-[60px]">
          <div className="min-w-0">
            <div className="text-sm font-medium text-[var(--text-primary)]">
              {t('sound.togglesAudioTitle')}
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {t('sound.togglesAudioDesc')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={soundEnabled}
            aria-label={t('sound.toggleAudioAria')}
            onClick={onToggleSoundEnabled}
            className={`btn-tactile w-11 h-6 rounded-full transition-colors relative shrink-0 ${
              soundEnabled
                ? 'bg-[#22C55E]'
                : 'bg-[var(--bg-elevated)] border border-[var(--border-color)]'
            }`}
          >
            <span
              className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                soundEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="p-4 flex items-center justify-between gap-4 min-h-[60px]">
          <div className="min-w-0">
            <div className="text-sm font-medium text-[var(--text-primary)]">
              {t('sound.togglesOsTitle')}
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {t('sound.togglesOsDesc')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={desktopNotifications}
            aria-label={t('sound.toggleOsAria')}
            onClick={onToggleDesktopNotifications}
            className={`btn-tactile w-11 h-6 rounded-full transition-colors relative shrink-0 ${
              desktopNotifications
                ? 'bg-[#22C55E]'
                : 'bg-[var(--bg-elevated)] border border-[var(--border-color)]'
            }`}
          >
            <span
              className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                desktopNotifications ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {notifHint && <p className="text-xs text-[#F59E0B]">{notifHint}</p>}

      {/* Master Volume Slider */}
      <section className="space-y-3 pt-4 border-t border-[var(--border-color)]">
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor="void-master-volume"
            className="text-xs font-semibold text-[var(--text-primary)]"
          >
            {t('sound.masterVolumeLabel')}
          </label>
          <span className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">
            {volumePercent}%
          </span>
        </div>

        <div className="p-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] flex items-center gap-3">
          <button
            type="button"
            onClick={() =>
              soundEffects.setVolume(snapshot.volume > 0.01 ? 0 : 0.8)
            }
            className="btn-tactile h-9 w-9 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
            aria-label={
              snapshot.volume > 0.01
                ? t('sound.muteVolumeAria')
                : t('sound.unmuteVolumeAria')
            }
          >
            {snapshot.volume <= 0.01 || !soundEnabled ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>

          <input
            id="void-master-volume"
            type="range"
            min={0}
            max={100}
            step={1}
            value={volumePercent}
            onChange={(e) => soundEffects.setVolume(Number(e.target.value) / 100)}
            className="flex-1 h-1.5 rounded-full accent-[var(--accent-color)] cursor-pointer"
          />
        </div>
      </section>

      {/* Validation / playback error */}
      {soundError && (
        <div className="p-3.5 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/25 flex items-start gap-2.5 text-xs text-[#EF4444]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <p>{soundError}</p>
        </div>
      )}

      {/* Per-event Custom Sound Matrix */}
      <section className="space-y-3 pt-4 border-t border-[var(--border-color)]">
        <div className="space-y-1">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            {t('sound.customSoundsTitle')}
          </div>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            {t('sound.customSoundsDesc')}
          </p>
        </div>

        <div className="divide-y divide-[var(--border-color)] rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] overflow-hidden">
          {SOUND_EVENT_CATALOG.map((item) => {
            const custom = snapshot.customSounds[item.id];
            const isPreviewing = snapshot.previewingEvent === item.id;
            const isUploading = uploadingEvent === item.id;

            return (
              <div key={item.id} className="p-4 space-y-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    {t(`sound.events.${item.id}.title`)}
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-snug">
                    {t(`sound.events.${item.id}.description`)}
                  </p>
                  <div className="mt-1.5 text-[11px] font-mono text-[var(--text-muted)] flex items-center gap-1.5 flex-wrap">
                    {custom ? (
                      <>
                        <span className="text-[#22C55E] truncate max-w-[220px]">
                          {custom.fileName}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatBytes(custom.size, locale)}</span>
                      </>
                    ) : (
                      <span>{t('sound.defaultSynth')}</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => void handlePreview(item.id)}
                    className={`btn-tactile min-h-[40px] px-3.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                      isPreviewing
                        ? 'bg-[var(--accent-color)] text-[var(--accent-fg)] border-transparent'
                        : 'bg-[var(--bg-primary)] border-[var(--border-color)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                    }`}
                  >
                    {isPreviewing ? (
                      <>
                        <Square className="w-3.5 h-3.5 shrink-0 fill-current" />
                        <span>{t('sound.stopBtn')}</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 shrink-0" />
                        <span>{t('sound.previewBtn')}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => handleOpenUpload(item.id)}
                    className="btn-tactile min-h-[40px] px-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {isUploading ? t('sound.uploadingBtn') : t('sound.uploadCustomBtn')}
                    </span>
                  </button>

                  {custom && (
                    <button
                      type="button"
                      onClick={() => void handleReset(item.id)}
                      className="btn-tactile min-h-[40px] px-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
                      title={t('sound.resetDefaultTip')}
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('sound.resetBtn')}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
