import { RotateCcw, SlidersHorizontal, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  PEER_AUDIO_MAX_VOLUME,
  PEER_AUDIO_MIN_VOLUME,
} from '../core/peerAudioPrefs';
import { useTranslation } from '../hooks/useTranslation';

interface PeerVolumeControlProps {
  peerName: string;
  volume: number; // 0..200
  muted: boolean;
  onChangeVolume: (volume: number) => void;
  onToggleMute: () => void;
  onReset: () => void;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
}

/**
 * Discord-style per-peer local volume (0–200%) & mute popover control.
 * - Uses VOID CSS theme variables only, NO backdrop-blur for crisp WebView2 compositing.
 * - Touch target is >= 40x40px for Android ergonomics.
 * - Desktop supports both hover-open and click-pin; double-clicking the slider resets to 100%.
 */
export function PeerVolumeControl({
  peerName,
  volume,
  muted,
  onChangeVolume,
  onToggleMute,
  onReset,
  placement = 'top',
  align = 'right',
}: PeerVolumeControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const clearHoverTimer = () => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearHoverTimer();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setPinned(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const effectivePercent = muted ? 0 : volume;
  const isBoosted = !muted && volume > 100;
  const isCustom = muted || volume !== 100;

  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 70 ? Volume1 : Volume2;

  const handleMouseEnter = () => {
    clearHoverTimer();
    if (typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches) {
      setOpen(true);
    }
  };

  const handleMouseLeave = () => {
    if (pinned) return;
    if (typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches) {
      clearHoverTimer();
      hoverCloseTimerRef.current = window.setTimeout(() => {
        setOpen(false);
      }, 160);
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          clearHoverTimer();
          if (open && pinned) {
            setOpen(false);
            setPinned(false);
          } else {
            setOpen(true);
            setPinned(true);
          }
        }}
        className={`btn-tactile min-w-[40px] min-h-[40px] h-10 px-2 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
          muted
            ? 'bg-[#DC2626]/20 border-[#DC2626]/50 text-[#FCA5A5]'
            : isCustom
            ? 'bg-[var(--bg-elevated)] border-[var(--accent-color)]/60 text-[var(--text-primary)]'
            : 'bg-[var(--bg-elevated)] border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        }`}
        title={
          muted
            ? t('calls.mutedLocally')
            : t('calls.volumeOf', { name: peerName, volume })
        }
        aria-label={
          muted
            ? t('calls.configureVolumeMutedAria', { name: peerName })
            : t('calls.configureVolumeAria', { name: peerName, volume })
        }
        aria-expanded={open}
      >
        <VolumeIcon className="w-4 h-4 shrink-0" />
        {isCustom && (
          <span className="font-mono tabular-nums text-[11px] leading-none">
            {muted ? '0%' : `${volume}%`}
          </span>
        )}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-label={t('calls.volumeDialogAria', { name: peerName })}
          className={`absolute z-50 w-64 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)] shadow-2xl p-3 space-y-2.5 ${
            placement === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'
          } ${align === 'right' ? 'right-0' : 'left-0'}`}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
              <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                {peerName}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <span
                className={`font-mono tabular-nums text-xs font-semibold ${
                  muted
                    ? 'text-[#EF4444]'
                    : isBoosted
                    ? 'text-[var(--accent-color)]'
                    : 'text-[var(--text-primary)]'
                }`}
              >
                {effectivePercent}%
              </span>
              {isCustom && (
                <button
                  type="button"
                  onClick={onReset}
                  className="w-6 h-6 rounded-md border border-[var(--border-color)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer"
                  title={t('calls.resetTo100Tip')}
                  aria-label={t('calls.resetTo100Aria')}
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* 0% - 200% Range Slider (double-click resets to 100%) */}
          <div className="space-y-1">
            <div className="relative flex items-center">
              <input
                type="range"
                min={PEER_AUDIO_MIN_VOLUME}
                max={PEER_AUDIO_MAX_VOLUME}
                step={1}
                value={effectivePercent}
                onChange={(e) => onChangeVolume(Number(e.target.value))}
                onDoubleClick={onReset}
                style={{ accentColor: 'var(--accent-color)' }}
                className="w-full h-2 rounded-lg cursor-pointer"
                title={t('calls.doubleClickResetTip')}
                aria-label={t('calls.volumeSliderAria', { name: peerName })}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
              <span>0%</span>
              <button
                type="button"
                onClick={onReset}
                className="hover:text-[var(--text-primary)] cursor-pointer"
                title={t('calls.resetTo100Tip')}
              >
                100%
              </button>
              <span className={isBoosted ? 'text-[var(--accent-color)] font-semibold' : ''}>
                200%
              </span>
            </div>
          </div>

          {/* Local Mute Button */}
          <button
            type="button"
            onClick={onToggleMute}
            className={`btn-tactile w-full min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              muted
                ? 'bg-[#DC2626]/20 border-[#DC2626]/50 text-[#FCA5A5]'
                : 'bg-[var(--bg-secondary)] border-[var(--border-color)] text-[var(--text-primary)] hover:bg-[var(--bg-primary)]'
            }`}
          >
            {muted ? (
              <>
                <VolumeX className="w-4 h-4 shrink-0" />
                <span className="truncate">{t('calls.unmuteForMe')}</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4 shrink-0" />
                <span className="truncate">{t('calls.muteLocallyOnly')}</span>
              </>
            )}
          </button>

          {muted && (
            <p className="text-[11px] text-[#FCA5A5] leading-snug text-center">
              {t('calls.mutedLocally')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
