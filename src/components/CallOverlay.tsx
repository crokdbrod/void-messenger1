import {
  Loader2,
  Monitor,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  Video,
  VolumeX,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { usePeerAudioPrefs } from '../hooks/usePeerAudioPrefs';
import { useTranslation } from '../hooks/useTranslation';
import {
  OUTGOING_RING_TIMEOUT_MS,
  type CallLifecycleState,
} from '../services/callSignaling';
import type { CallMediaType } from '../types/messenger';
import { formatDuration } from '../utils/format';
import { PeerAvatar } from './PeerAvatar';
import { PeerVolumeControl } from './PeerVolumeControl';

interface CallOverlayProps {
  lifecycle: CallLifecycleState;
  onAcceptIncoming: () => void;
  onRejectIncoming: () => void;
  onCancelOutgoing: () => void;
  onDismissEnded: () => void;
}

/**
 * Adaptive Call Lifecycle Overlay:
 * - Incoming / Outgoing / Connecting:
 *   Desktop (md+): Centered Discord-style modal card over dimmed backdrop.
 *   Smartphone (<md): Fullscreen calling screen with large bottom thumb-zone buttons.
 * - Ended: Brief, non-blocking status toast at the top center.
 */
export function CallOverlay({
  lifecycle,
  onAcceptIncoming,
  onRejectIncoming,
  onCancelOutgoing,
  onDismissEnded,
}: CallOverlayProps) {
  const { t } = useTranslation();
  const [ringElapsedSec, setRingElapsedSec] = useState(0);
  const { getPeerPref, setPeerVolume, togglePeerMute, resetPeerAudio } = usePeerAudioPrefs();
  const peerPref = getPeerPref(lifecycle.peerId);

  const showFullOverlay =
    lifecycle.phase === 'incoming' ||
    lifecycle.phase === 'outgoing' ||
    lifecycle.phase === 'connecting';

  useEffect(() => {
    if (
      (lifecycle.phase !== 'outgoing' && lifecycle.phase !== 'incoming') ||
      !lifecycle.ringingStartedAt
    ) {
      setRingElapsedSec(0);
      return;
    }
    const update = () => {
      setRingElapsedSec(
        Math.max(
          0,
          Math.floor((Date.now() - (lifecycle.ringingStartedAt || Date.now())) / 1000)
        )
      );
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [lifecycle.phase, lifecycle.ringingStartedAt]);

  const isIncoming = lifecycle.phase === 'incoming';
  const isOutgoing = lifecycle.phase === 'outgoing';
  const isConnecting = lifecycle.phase === 'connecting';
  const maxTimeoutSec = Math.round(OUTGOING_RING_TIMEOUT_MS / 1000);

  const getCallTypeDescriptor = (
    callType: CallMediaType,
    incoming: boolean
  ): {
    label: string;
    Icon: typeof Phone;
  } => {
    if (callType === 'video') {
      return {
        label: incoming ? t('calls.incomingVideoLabel') : t('calls.videoCall'),
        Icon: Video,
      };
    }
    if (callType === 'screen') {
      return {
        label: incoming ? t('calls.incomingScreenLabel') : t('calls.screenShare'),
        Icon: Monitor,
      };
    }
    return {
      label: incoming ? t('calls.incomingAudioLabel') : t('calls.audioCall'),
      Icon: incoming ? PhoneIncoming : Phone,
    };
  };

  const descriptor = getCallTypeDescriptor(lifecycle.callType, isIncoming);
  const TypeIcon = descriptor.Icon;

  return (
    <>
      {/* Fullscreen (mobile) / Centered Discord Modal (desktop) for Incoming, Outgoing, Connecting */}
      <AnimatePresence>
        {showFullOverlay && (
          <motion.div
            key="call-modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            role="dialog"
            aria-modal="true"
            aria-label={isIncoming ? t('calls.incomingCallAria') : t('calls.outgoingCallAria')}
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-stretch md:items-center justify-center md:p-6"
          >
            <motion.div
              key={`call-card-${lifecycle.phase}`}
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="w-full h-full md:h-auto md:max-w-sm bg-[var(--bg-primary)] md:bg-[var(--bg-secondary)] md:border md:border-[var(--border-color)] md:rounded-3xl flex flex-col justify-between px-6 py-10 md:px-7 md:py-8 shadow-2xl"
            >
              {/* Top call type header + per-peer audio popover */}
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-secondary)]">
                <div className="flex items-center gap-2 min-w-0">
                  <TypeIcon className="w-4 h-4 shrink-0" />
                  <span className="truncate" title={descriptor.label}>
                    {descriptor.label}
                  </span>
                  <span aria-hidden="true" className="opacity-40">
                    ·
                  </span>
                  <span className="font-mono shrink-0">E2EE</span>
                </div>

                {lifecycle.peerId && (
                  <PeerVolumeControl
                    peerName={lifecycle.peerName || t('calls.peerFallback')}
                    volume={peerPref.volume}
                    muted={peerPref.muted}
                    onChangeVolume={(v) => setPeerVolume(lifecycle.peerId!, v)}
                    onToggleMute={() => togglePeerMute(lifecycle.peerId!)}
                    onReset={() => resetPeerAudio(lifecycle.peerId!)}
                    placement="bottom"
                    align="right"
                  />
                )}
              </div>

              {/* Center Avatar + Caller Name + Live State */}
              <div className="flex flex-col items-center text-center my-auto py-8 md:py-7">
                <div className="relative flex items-center justify-center mb-6">
                  {/* Subtle acoustic pulse wave during active ringing */}
                  {(isIncoming || isOutgoing) && (
                    <>
                      <motion.span
                        aria-hidden="true"
                        animate={{ scale: [1, 1.48], opacity: [0.42, 0] }}
                        transition={{
                          duration: 1.9,
                          repeat: Infinity,
                          ease: 'easeOut',
                        }}
                        className={`absolute w-24 h-24 rounded-full border-2 pointer-events-none ${
                          isIncoming ? 'border-[#22C55E]' : 'border-[var(--accent-color)]'
                        }`}
                      />
                      <motion.span
                        aria-hidden="true"
                        animate={{ scale: [1, 1.32], opacity: [0.3, 0] }}
                        transition={{
                          duration: 1.9,
                          delay: 0.55,
                          repeat: Infinity,
                          ease: 'easeOut',
                        }}
                        className={`absolute w-24 h-24 rounded-full border pointer-events-none ${
                          isIncoming ? 'border-[#22C55E]' : 'border-[var(--accent-color)]'
                        }`}
                      />
                    </>
                  )}
                  <div className="relative z-10 rounded-full ring-4 ring-[var(--bg-primary)] md:ring-[var(--bg-secondary)]">
                    <PeerAvatar
                      name={lifecycle.peerName || 'VOID'}
                      avatarDataUrl={lifecycle.peerAvatar}
                      size="xl"
                    />
                    {peerPref.muted && (
                      <span
                        className="w-7 h-7 rounded-full bg-[#DC2626] border-2 border-[var(--bg-secondary)] text-white flex items-center justify-center absolute -bottom-0.5 -right-0.5"
                        title={t('calls.mutedLocally')}
                      >
                        <VolumeX className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>
                </div>

                <h2 className="font-display text-2xl md:text-xl font-semibold text-[var(--text-primary)] tracking-tight max-w-full truncate px-2">
                  {isOutgoing
                    ? t('calls.callingName', {
                        name: lifecycle.peerName || t('calls.peerFallback'),
                      })
                    : lifecycle.peerName || t('calls.peerFallback')}
                </h2>

                <div className="mt-2 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                  {isConnecting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#22C55E]" />
                      <span>{t('calls.connectingAv')}</span>
                    </>
                  ) : isOutgoing ? (
                    <>
                      <span>{t('calls.waitingAnswer')}</span>
                      <span aria-hidden="true" className="opacity-40">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[var(--text-muted)]">
                        {formatDuration(ringElapsedSec)} / {formatDuration(maxTimeoutSec)}
                      </span>
                    </>
                  ) : (
                    <>
                      <span>{t('calls.callingYou')}</span>
                      <span aria-hidden="true" className="opacity-40">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[var(--text-muted)]">
                        {formatDuration(ringElapsedSec)}
                      </span>
                    </>
                  )}
                </div>

                {lifecycle.error && (
                  <p className="mt-3 text-xs text-[#EF4444] max-w-xs leading-relaxed">
                    {lifecycle.error}
                  </p>
                )}
              </div>

              {/* Bottom Thumb-Zone Actions */}
              <div className="pt-2">
                {isIncoming ? (
                  <div className="grid grid-cols-2 gap-3.5">
                    <button
                      type="button"
                      onClick={onRejectIncoming}
                      className="btn-tactile min-h-[56px] md:min-h-[48px] px-4 rounded-2xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-lg shadow-red-950/30 min-w-0"
                    >
                      <PhoneOff className="w-5 h-5 shrink-0" />
                      <span className="truncate">{t('calls.rejectCall')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={onAcceptIncoming}
                      className="btn-tactile min-h-[56px] md:min-h-[48px] px-4 rounded-2xl bg-[#16A34A] hover:bg-[#15803D] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-lg shadow-emerald-950/30 min-w-0"
                    >
                      {lifecycle.callType === 'video' ? (
                        <Video className="w-5 h-5 shrink-0" />
                      ) : (
                        <Phone className="w-5 h-5 shrink-0" />
                      )}
                      <span className="truncate">{t('calls.acceptCall')}</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={onCancelOutgoing}
                      className="btn-tactile w-full min-h-[54px] md:min-h-[48px] px-6 rounded-2xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-lg shadow-red-950/30"
                    >
                      <PhoneOff className="w-5 h-5 shrink-0" />
                      <span>{t('calls.cancelCall')}</span>
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Brief Transient Ended / Busy / Timeout Banner */}
      <AnimatePresence>
        {lifecycle.phase === 'ended' && lifecycle.endMessage && (
          <motion.div
            key="call-ended-toast"
            initial={{ opacity: 0, y: -18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.96 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            role="status"
            className="fixed top-4 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] sm:max-w-md px-4 py-3 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] shadow-2xl flex items-center gap-3"
          >
            <span
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                lifecycle.endReason === 'busy' || lifecycle.endReason === 'timeout'
                  ? 'bg-[#F59E0B]/15 text-[#F59E0B]'
                  : lifecycle.endReason === 'rejected' || lifecycle.endReason === 'error'
                  ? 'bg-[#DC2626]/15 text-[#EF4444]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
              }`}
            >
              <PhoneMissed className="w-4 h-4" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                {lifecycle.endMessage}
              </div>
              {lifecycle.peerName && (
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {lifecycle.peerName}
                  {lifecycle.error ? ` · ${lifecycle.error}` : ''}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onDismissEnded}
              className="btn-tactile h-8 w-8 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
              aria-label={t('calls.closeNotice')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
