import { Sliders, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect } from 'react';
import { useTranslation } from '../hooks/useTranslation';
import type { MediaPreferences } from '../services/mediaManager';
import { MediaSettingsContent } from './MediaSettingsContent';

interface MediaSettingsModalProps {
  open: boolean;
  onClose: () => void;
  callActive: boolean;
  callAudioEnabled: boolean;
  callScreenSharing: boolean;
  activeCallLocalStream: MediaStream | null;
  onHotSwitchAudio: (prefs: MediaPreferences) => Promise<void>;
  onHotSwitchVideo: (prefs: MediaPreferences) => Promise<void>;
}

/**
 * Adaptive overlay modal (desktop dialog / smartphone bottom sheet) for switching
 * microphone, speakers, camera, and audio DSP settings without leaving an active call.
 */
export function MediaSettingsModal({
  open,
  onClose,
  callActive,
  callAudioEnabled,
  callScreenSharing,
  activeCallLocalStream,
  onHotSwitchAudio,
  onHotSwitchVideo,
}: MediaSettingsModalProps) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 18, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="media-settings-modal-title"
            className="w-full sm:max-w-lg max-h-[90dvh] sm:max-h-[86dvh] bg-[var(--bg-primary)] border-t sm:border border-[var(--border-color)] rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden shadow-2xl"
          >
            {/* Mobile drag handle indicator */}
            <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 rounded-full bg-[var(--border-color)]" />
            </div>

            {/* Header */}
            <div className="h-14 sm:h-16 px-5 sm:px-6 flex items-center justify-between gap-3 border-b border-[var(--border-color)] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <Sliders className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <h2
                  id="media-settings-modal-title"
                  className="font-display text-base font-semibold text-[var(--text-primary)] truncate"
                >
                  {t('media.modalTitle')}
                </h2>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="btn-tactile h-10 w-10 -mr-1.5 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center shrink-0"
                aria-label={t('media.closeDevicesAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Body — MediaSettingsContent mounts ONLY while open */}
            <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5">
              <MediaSettingsContent
                active={open}
                callActive={callActive}
                callAudioEnabled={callAudioEnabled}
                callScreenSharing={callScreenSharing}
                activeCallLocalStream={activeCallLocalStream}
                onHotSwitchAudio={onHotSwitchAudio}
                onHotSwitchVideo={onHotSwitchVideo}
              />
            </div>

            {/* Footer */}
            <div className="px-5 sm:px-6 py-3.5 border-t border-[var(--border-color)] bg-[var(--bg-primary)] flex justify-end shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="btn-tactile w-full sm:w-auto min-h-[44px] px-6 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 whitespace-nowrap"
              >
                {t('media.doneBtn')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
