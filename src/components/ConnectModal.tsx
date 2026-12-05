import {
  AlertTriangle,
  AtSign,
  Check,
  Copy,
  Link2,
  Loader2,
  QrCode,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  UserX,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { generateRoomCode } from '../core/crypto';
import { lookupUserByUsername } from '../core/nostrSignaling';
import {
  normalizeUsernameInput,
  PROFILE_USERNAME_MAX,
  USERNAME_REGEX,
} from '../core/profileManager';
import { isWebRtcSupported } from '../core/webrtcSession';
import { useTranslation } from '../hooks/useTranslation';
import type { DirectoryUserRecord, IceDiagnostics, RelayStatus } from '../types/messenger';
import { PeerAvatar } from './PeerAvatar';

interface ConnectModalProps {
  open: boolean;
  onClose: () => void;
  iceDiagnostics: IceDiagnostics;
  nostrActiveRoom: string | null;
  nostrStatusText: string | null;
  nostrError: string | null;
  relayStatuses: RelayStatus[];
  nostrRelays: string[];
  ownNostrPubkey?: string;
  onStartNostrRoom: (roomCode: string) => void;
  onConnectByPubkey: (pubkeyOrNpub: string, targetLabel?: string) => Promise<void>;
  onCancelNostrRoom: () => void;
  manualOfferCode: string;
  manualAnswerCode: string;
  manualBusy: boolean;
  manualError: string | null;
  onGenerateManualOffer: () => Promise<void>;
  onAcceptManualOffer: (offerCode: string) => Promise<void>;
  onApplyManualAnswer: (answerCode: string) => Promise<void>;
  onResetAllSignaling: () => void;
  onOpenNetworkSettings?: () => void;
}

function formatIceBadgeColor(state: IceDiagnostics['iceConnectionState']): string {
  switch (state) {
    case 'connected':
    case 'completed':
      return 'text-[#22C55E]';
    case 'checking':
      return 'text-[#F59E0B]';
    case 'failed':
    case 'disconnected':
      return 'text-[#EF4444]';
    default:
      return 'text-[var(--text-muted)]';
  }
}

export function ConnectModal({
  open,
  onClose,
  iceDiagnostics,
  nostrActiveRoom,
  nostrStatusText,
  nostrError,
  relayStatuses,
  nostrRelays,
  ownNostrPubkey,
  onStartNostrRoom,
  onConnectByPubkey,
  onCancelNostrRoom,
  manualOfferCode,
  manualAnswerCode,
  manualBusy,
  manualError,
  onGenerateManualOffer,
  onAcceptManualOffer,
  onApplyManualAnswer,
  onResetAllSignaling,
  onOpenNetworkSettings,
}: ConnectModalProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'nostr' | 'username' | 'manual'>('nostr');
  const [manualRole, setManualRole] = useState<'create' | 'join'>('create');
  const [roomInput, setRoomInput] = useState(() => generateRoomCode());
  const [incomingOfferInput, setIncomingOfferInput] = useState('');
  const [incomingAnswerInput, setIncomingAnswerInput] = useState('');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);

  // @username lookup & direct connection state
  const [usernameInput, setUsernameInput] = useState('');
  const [usernamePhase, setUsernamePhase] = useState<
    'idle' | 'searching' | 'not_found' | 'connecting' | 'error'
  >('idle');
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [foundUser, setFoundUser] = useState<DirectoryUserRecord | null>(null);
  const searchSeqRef = useRef(0);

  const webRtcSupported = isWebRtcSupported();
  const activeQrCode = manualRole === 'create' ? manualOfferCode : manualAnswerCode;

  useEffect(() => {
    if (!open) {
      searchSeqRef.current += 1;
      setUsernamePhase('idle');
      setUsernameError(null);
      setFoundUser(null);
    }
  }, [open]);

  useEffect(() => {
    if (!activeQrCode || !showQr) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(activeQrCode, {
      errorCorrectionLevel: 'L',
      margin: 2,
      width: 220,
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeQrCode, showQr]);

  const resetUsernameSearch = () => {
    searchSeqRef.current += 1;
    setUsernamePhase('idle');
    setUsernameError(null);
    setFoundUser(null);
  };

  const switchMainMode = (nextMode: 'nostr' | 'username' | 'manual') => {
    if (nextMode === mode) return;
    onResetAllSignaling();
    resetUsernameSearch();
    setShowQr(false);
    setIncomingOfferInput('');
    setIncomingAnswerInput('');
    setMode(nextMode);
  };

  const switchManualRole = (nextRole: 'create' | 'join') => {
    if (nextRole === manualRole) return;
    onResetAllSignaling();
    setShowQr(false);
    setIncomingOfferInput('');
    setIncomingAnswerInput('');
    setManualRole(nextRole);
  };

  const handleFindAndConnectUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webRtcSupported || usernamePhase === 'searching') return;

    const clean = normalizeUsernameInput(usernameInput);
    if (!USERNAME_REGEX.test(clean)) {
      setUsernamePhase('error');
      setUsernameError(t('connect.usernameInvalidInput'));
      setFoundUser(null);
      return;
    }

    const seq = ++searchSeqRef.current;
    setUsernamePhase('searching');
    setUsernameError(null);
    setFoundUser(null);

    try {
      const record = await lookupUserByUsername(clean, nostrRelays);
      if (searchSeqRef.current !== seq) return;

      if (!record) {
        setUsernamePhase('not_found');
        return;
      }

      if (ownNostrPubkey && record.pubkey.toLowerCase() === ownNostrPubkey.toLowerCase()) {
        setUsernamePhase('error');
        setUsernameError(t('connect.usernameSelfError'));
        return;
      }

      setFoundUser(record);
      setUsernamePhase('connecting');

      const targetIdentifier = record.npub || record.pubkey;
      await onConnectByPubkey(targetIdentifier, `@${record.username}`);
    } catch (err) {
      if (searchSeqRef.current !== seq) return;
      setUsernamePhase('error');
      setUsernameError(err instanceof Error ? err.message : t('connect.nostrStartError'));
    }
  };

  const handleCancelUsernameConnect = () => {
    resetUsernameSearch();
    onCancelNostrRoom();
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleOfferPasteOrChange = (rawValue: string) => {
    setIncomingOfferInput(rawValue);
    const cleaned = rawValue.trim().replace(/\s+/g, '');
    if (
      !manualBusy &&
      !manualAnswerCode &&
      webRtcSupported &&
      cleaned.length > 80 &&
      (cleaned.startsWith('KRD2:') || cleaned.startsWith('KRD1:') || cleaned.startsWith('KRD0:'))
    ) {
      void onAcceptManualOffer(cleaned);
    }
  };

  const openRelaysCount = relayStatuses.filter((r) => r.state === 'open').length;
  const showLiveIceStrip =
    iceDiagnostics.signalingState !== 'idle' ||
    Boolean(nostrActiveRoom) ||
    Boolean(manualOfferCode) ||
    Boolean(manualAnswerCode);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="connect-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t('connect.title')}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] rounded-2xl overflow-hidden shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-color)]">
              <div className="min-w-0 pr-3">
                <h2 className="text-base font-semibold text-[var(--text-primary)] truncate">
                  {t('connect.title')}
                </h2>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {t('connect.subtitleShort')}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="btn-tactile h-10 w-10 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors shrink-0"
                aria-label={t('connect.closeAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* WebRTC availability diagnostic banner */}
            {!webRtcSupported && (
              <div className="mx-6 mt-5 p-3.5 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 flex items-start gap-2.5 text-xs text-[#EF4444]">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong>{t('connect.webrtcDisabledTitle')}</strong>{' '}
                  {t('connect.webrtcDisabledBody')}
                </div>
              </div>
            )}

            {/* Mode Switcher */}
            <div className="px-6 pt-5">
              <div className="grid grid-cols-3 gap-1 p-1 bg-[var(--bg-primary)] border border-[var(--border-color)] rounded-xl">
                <button
                  type="button"
                  onClick={() => switchMainMode('nostr')}
                  className={`btn-tactile flex items-center justify-center gap-1.5 py-2.5 px-2.5 text-xs font-medium rounded-lg transition-colors min-w-0 ${
                    mode === 'nostr'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={t('connect.nostrMode')}
                >
                  <Radio className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('connect.nostrMode')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchMainMode('username')}
                  className={`btn-tactile flex items-center justify-center gap-1.5 py-2.5 px-2.5 text-xs font-medium rounded-lg transition-colors min-w-0 ${
                    mode === 'username'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={t('connect.usernameMode')}
                >
                  <AtSign className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('connect.usernameMode')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchMainMode('manual')}
                  className={`btn-tactile flex items-center justify-center gap-1.5 py-2.5 px-2.5 text-xs font-medium rounded-lg transition-colors min-w-0 ${
                    mode === 'manual'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={t('connect.manualMode')}
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('connect.manualMode')}</span>
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
              <AnimatePresence mode="wait">
                {mode === 'nostr' ? (
                  <motion.div
                    key="mode-nostr"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-4"
                  >
                    <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                      {t('connect.nostrLongDesc')}
                    </p>

                    {nostrError && (
                      <div className="p-3 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#EF4444]">
                        {nostrError}
                      </div>
                    )}

                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-[var(--text-secondary)]">
                        {t('connect.roomSecretLabel')}
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={roomInput}
                          onChange={(e) => setRoomInput(e.target.value)}
                          disabled={Boolean(nostrActiveRoom)}
                          placeholder={t('connect.roomCodePlaceholder')}
                          className="flex-1 min-w-0 h-11 px-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] disabled:opacity-60"
                        />
                        <button
                          type="button"
                          disabled={Boolean(nostrActiveRoom)}
                          onClick={() => setRoomInput(generateRoomCode())}
                          className="btn-tactile h-11 px-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
                          title={t('connect.generateNewCode')}
                          aria-label={t('connect.generateNewCodeAria')}
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void copyValue('room', roomInput)}
                          className="btn-tactile h-11 px-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          title={t('connect.copyRoomCode')}
                          aria-label={t('connect.copyRoomCode')}
                        >
                          {copiedField === 'room' ? (
                            <Check className="w-4 h-4 text-[#22C55E]" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {nostrActiveRoom ? (
                      <div className="space-y-3 pt-1">
                        <div className="p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-2.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="flex items-center gap-2 text-[var(--text-primary)] font-medium min-w-0">
                              <span className="w-2 h-2 rounded-full bg-[#F59E0B] text-[#F59E0B] status-dot-searching shrink-0" />
                              <span className="truncate">
                                {nostrStatusText || t('connect.searchingPeer')}
                              </span>
                            </span>
                            <span className="font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                              {t('connect.relaysCountShort', {
                                open: openRelaysCount,
                                total: relayStatuses.length,
                              })}
                            </span>
                          </div>
                          <div className="space-y-1.5 pt-1.5 border-t border-[var(--border-color)]">
                            {relayStatuses.map((relay) => (
                              <div
                                key={relay.url}
                                className="flex items-center justify-between gap-2 text-xs font-mono"
                              >
                                <span className="text-[var(--text-secondary)] truncate">
                                  {relay.url}
                                </span>
                                <span
                                  className={`shrink-0 ${
                                    relay.lastError
                                      ? 'text-[#F59E0B]'
                                      : relay.state === 'open'
                                      ? 'text-[#22C55E]'
                                      : relay.state === 'error'
                                      ? 'text-[#EF4444]'
                                      : 'text-[var(--text-muted)]'
                                  }`}
                                >
                                  {relay.state === 'open'
                                    ? relay.lastError
                                      ? t('connect.relayRejected', { err: relay.lastError.slice(0, 18) })
                                      : t('connect.relayOpenOk', { count: relay.acceptedCount || 0 })
                                    : relay.state === 'error'
                                    ? t('connect.relayError')
                                    : relay.state === 'closed'
                                    ? t('connect.relayClosed')
                                    : t('connect.relayConnectingShort')}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={onCancelNostrRoom}
                          className="btn-tactile w-full h-11 px-4 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] hover:opacity-90 text-sm font-medium text-[var(--text-primary)]"
                        >
                          {t('connect.cancelNostrSession')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!roomInput.trim() || !webRtcSupported}
                        onClick={() => onStartNostrRoom(roomInput.trim())}
                        className="btn-tactile w-full h-11 px-4 rounded-xl bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-40 text-sm font-semibold text-[var(--accent-fg)]"
                      >
                        {t('connect.enterRoomConnect')}
                      </button>
                    )}
                  </motion.div>
                ) : mode === 'username' ? (
                  <motion.div
                    key="mode-username"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-4"
                  >
                    <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                      {t('connect.usernameDesc')}
                    </p>

                    {(usernameError || nostrError) && (
                      <div className="p-3 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#EF4444]">
                        {usernameError || nostrError}
                      </div>
                    )}

                    <form onSubmit={(e) => void handleFindAndConnectUsername(e)} className="space-y-3">
                      <div className="space-y-2">
                        <label
                          htmlFor="void-connect-username-input"
                          className="block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          {t('connect.usernameInputLabel')}
                        </label>
                        <div className="relative flex items-center">
                          <span className="absolute left-3.5 text-sm font-mono font-semibold text-[var(--text-muted)] pointer-events-none select-none">
                            @
                          </span>
                          <input
                            id="void-connect-username-input"
                            type="text"
                            value={usernameInput}
                            maxLength={PROFILE_USERNAME_MAX}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            disabled={
                              usernamePhase === 'searching' ||
                              usernamePhase === 'connecting' ||
                              Boolean(nostrActiveRoom)
                            }
                            onChange={(e) => {
                              setUsernameInput(normalizeUsernameInput(e.target.value));
                              if (usernamePhase === 'not_found' || usernamePhase === 'error') {
                                setUsernamePhase('idle');
                                setUsernameError(null);
                              }
                            }}
                            placeholder={t('connect.usernameInputPlaceholder')}
                            className="w-full h-11 pl-8 pr-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] disabled:opacity-60"
                          />
                        </div>
                      </div>

                      {usernamePhase === 'searching' ? (
                        <div className="p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center gap-3 text-xs text-[var(--text-primary)]">
                          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-color)] shrink-0" />
                          <span className="font-medium">{t('connect.usernameSearchingStatus')}</span>
                        </div>
                      ) : usernamePhase === 'not_found' ? (
                        <div className="p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center gap-3 text-xs text-[var(--text-secondary)]">
                          <UserX className="w-4 h-4 text-[#F59E0B] shrink-0" />
                          <span className="font-medium text-[var(--text-primary)]">
                            {t('connect.usernameNotFoundStatus')}
                          </span>
                        </div>
                      ) : null}

                      {usernamePhase === 'connecting' || nostrActiveRoom ? (
                        <div className="space-y-3 pt-1">
                          {foundUser && (
                            <div className="p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center gap-3">
                              <PeerAvatar
                                name={foundUser.nickname}
                                avatarDataUrl={foundUser.avatar}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                                    {foundUser.nickname}
                                  </span>
                                  <span className="text-xs font-mono text-[var(--accent-color)] shrink-0">
                                    @{foundUser.username}
                                  </span>
                                </div>
                                <div className="text-[11px] font-mono text-[var(--text-muted)] truncate mt-0.5">
                                  {foundUser.npub
                                    ? `${foundUser.npub.slice(0, 18)}…${foundUser.npub.slice(-6)}`
                                    : `${foundUser.pubkey.slice(0, 14)}…${foundUser.pubkey.slice(-6)}`}
                                </div>
                              </div>
                            </div>
                          )}

                          <div className="p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-2.5">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="flex items-center gap-2 text-[var(--text-primary)] font-medium min-w-0">
                                <span className="w-2 h-2 rounded-full bg-[#F59E0B] text-[#F59E0B] status-dot-searching shrink-0" />
                                <span className="truncate">
                                  {t('connect.usernameConnectingStatus')}
                                </span>
                              </span>
                              {relayStatuses.length > 0 && (
                                <span className="font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                                  {t('connect.relaysCountShort', {
                                    open: openRelaysCount,
                                    total: relayStatuses.length,
                                  })}
                                </span>
                              )}
                            </div>

                            {nostrStatusText && (
                              <div className="text-[11px] text-[var(--text-secondary)] leading-snug">
                                {nostrStatusText}
                              </div>
                            )}

                            {relayStatuses.length > 0 && (
                              <div className="space-y-1.5 pt-1.5 border-t border-[var(--border-color)]">
                                {relayStatuses.map((relay) => (
                                  <div
                                    key={relay.url}
                                    className="flex items-center justify-between gap-2 text-xs font-mono"
                                  >
                                    <span className="text-[var(--text-secondary)] truncate">
                                      {relay.url}
                                    </span>
                                    <span
                                      className={`shrink-0 ${
                                        relay.lastError
                                          ? 'text-[#F59E0B]'
                                          : relay.state === 'open'
                                          ? 'text-[#22C55E]'
                                          : relay.state === 'error'
                                          ? 'text-[#EF4444]'
                                          : 'text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {relay.state === 'open'
                                        ? relay.lastError
                                          ? t('connect.relayRejected', {
                                              err: relay.lastError.slice(0, 18),
                                            })
                                          : t('connect.relayOpenOk', {
                                              count: relay.acceptedCount || 0,
                                            })
                                        : relay.state === 'error'
                                        ? t('connect.relayError')
                                        : relay.state === 'closed'
                                        ? t('connect.relayClosed')
                                        : t('connect.relayConnectingShort')}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={handleCancelUsernameConnect}
                            className="btn-tactile w-full h-11 px-4 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] hover:opacity-90 text-sm font-medium text-[var(--text-primary)]"
                          >
                            {t('connect.cancelNostrSession')}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="submit"
                          disabled={
                            !usernameInput.trim() ||
                            !webRtcSupported ||
                            usernamePhase === 'searching'
                          }
                          className="btn-tactile w-full h-11 px-4 rounded-xl bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-40 text-sm font-semibold text-[var(--accent-fg)] inline-flex items-center justify-center gap-2"
                        >
                          {usernamePhase === 'searching' ? (
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          ) : (
                            <Search className="w-4 h-4 shrink-0" />
                          )}
                          <span>{t('connect.usernameFindConnectBtn')}</span>
                        </button>
                      )}
                    </form>
                  </motion.div>
                ) : (
                  <motion.div
                    key="mode-manual"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-4"
                  >
                    {/* Two crystal-clear Manual Roles */}
                    <div className="grid grid-cols-2 gap-2 border-b border-[var(--border-color)] pb-3.5">
                      <button
                        type="button"
                        onClick={() => switchManualRole('create')}
                        className={`btn-tactile py-2.5 px-3 text-xs font-medium rounded-xl border text-center min-w-0 truncate ${
                          manualRole === 'create'
                            ? 'bg-[var(--bg-elevated)] border-[var(--border-color)] text-[var(--text-primary)]'
                            : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        title={t('connect.roleCreate')}
                      >
                        {t('connect.roleCreate')}
                      </button>
                      <button
                        type="button"
                        onClick={() => switchManualRole('join')}
                        className={`btn-tactile py-2.5 px-3 text-xs font-medium rounded-xl border text-center min-w-0 truncate ${
                          manualRole === 'join'
                            ? 'bg-[var(--bg-elevated)] border-[var(--border-color)] text-[var(--text-primary)]'
                            : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        title={t('connect.roleJoin')}
                      >
                        {t('connect.roleJoin')}
                      </button>
                    </div>

                    {manualError && (
                      <div className="p-3 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#EF4444]">
                        {manualError}
                      </div>
                    )}

                    {manualRole === 'create' ? (
                      <div className="space-y-4">
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          {t('connect.createHint')}
                        </p>

                        {!manualOfferCode ? (
                          <button
                            type="button"
                            disabled={manualBusy || !webRtcSupported}
                            onClick={() => void onGenerateManualOffer()}
                            className="btn-tactile w-full h-11 px-4 rounded-xl bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-40 text-sm font-semibold text-[var(--accent-fg)]"
                          >
                            {manualBusy
                              ? t('connect.gatheringStun')
                              : t('connect.generateOffer')}
                          </button>
                        ) : (
                          <div className="space-y-4">
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-[var(--text-primary)]">
                                  {t('connect.step1Offer')}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setShowQr((v) => !v)}
                                    className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-elevated)] border border-[var(--border-color)] rounded-lg"
                                  >
                                    <QrCode className="w-3.5 h-3.5" />
                                    <span>{showQr ? t('connect.hideQr') : t('connect.showQr')}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void copyValue('offer', manualOfferCode)}
                                    className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[var(--text-primary)] bg-[var(--bg-elevated)] border border-[var(--border-color)] rounded-lg hover:opacity-90"
                                  >
                                    {copiedField === 'offer' ? (
                                      <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                    <span>
                                      {copiedField === 'offer' ? t('common.copied') : t('common.copy')}
                                    </span>
                                  </button>
                                </div>
                              </div>

                              <AnimatePresence>
                                {showQr && qrDataUrl && (
                                  <motion.div
                                    initial={{ opacity: 0, height: 0 }}
                                    animate={{ opacity: 1, height: 'auto' }}
                                    exit={{ opacity: 0, height: 0 }}
                                    transition={{ duration: 0.18 }}
                                    className="overflow-hidden"
                                  >
                                    <div className="flex flex-col items-center p-4 bg-[var(--bg-primary)] border border-[var(--border-color)] rounded-xl">
                                      <img
                                        src={qrDataUrl}
                                        alt={t('connect.qrOfferAlt')}
                                        className="w-52 h-52 rounded-lg"
                                      />
                                    </div>
                                  </motion.div>
                                )}
                              </AnimatePresence>

                              <textarea
                                readOnly
                                rows={3}
                                value={manualOfferCode}
                                className="w-full p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-secondary)] resize-none break-all"
                              />
                            </div>

                            <div className="space-y-2 pt-2 border-t border-[var(--border-color)]">
                              <label className="block text-xs font-medium text-[var(--text-primary)]">
                                {t('connect.step2Answer')}
                              </label>
                              <textarea
                                rows={3}
                                value={incomingAnswerInput}
                                onChange={(e) => setIncomingAnswerInput(e.target.value)}
                                placeholder={t('connect.pasteAnswerKrdPlaceholder')}
                                className="w-full p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={
                                    manualBusy || !incomingAnswerInput.trim() || !webRtcSupported
                                  }
                                  onClick={() => void onApplyManualAnswer(incomingAnswerInput)}
                                  className="btn-tactile flex-1 h-11 px-4 rounded-xl bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-40 text-sm font-semibold text-[var(--accent-fg)]"
                                >
                                  {manualBusy ? t('connect.applyingAnswer') : t('connect.connectBtn')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIncomingAnswerInput('');
                                    setShowQr(false);
                                    onResetAllSignaling();
                                  }}
                                  className="btn-tactile h-11 px-3.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 text-xs"
                                  title={t('connect.resetSessionTip')}
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>{t('connect.resetBtn')}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          {t('connect.joinHint')}
                        </p>

                        <div className="space-y-2">
                          <label className="block text-xs font-medium text-[var(--text-primary)]">
                            {t('connect.joinStep1Offer')}
                          </label>
                          <textarea
                            rows={3}
                            value={incomingOfferInput}
                            onChange={(e) => handleOfferPasteOrChange(e.target.value)}
                            placeholder={t('connect.pasteOfferKrdPlaceholder')}
                            className="w-full p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={
                                manualBusy || !incomingOfferInput.trim() || !webRtcSupported
                              }
                              onClick={() => void onAcceptManualOffer(incomingOfferInput)}
                              className="btn-tactile flex-1 h-11 px-4 rounded-xl bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-40 text-sm font-semibold text-[var(--accent-fg)]"
                            >
                              {manualBusy
                                ? t('connect.gatheringAnswer')
                                : manualAnswerCode
                                ? t('connect.regenerateAnswer')
                                : t('connect.generateAnswer')}
                            </button>
                            {(manualAnswerCode || incomingOfferInput) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setIncomingOfferInput('');
                                  setShowQr(false);
                                  onResetAllSignaling();
                                }}
                                className="btn-tactile h-11 px-3.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 text-xs"
                                title={t('connect.resetShortTip')}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{t('connect.resetBtn')}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {manualAnswerCode && (
                          <div className="space-y-2 pt-3 border-t border-[var(--border-color)]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-[var(--text-primary)]">
                                {t('connect.joinStep2Answer')}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setShowQr((v) => !v)}
                                  className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-elevated)] border border-[var(--border-color)] rounded-lg"
                                >
                                  <QrCode className="w-3.5 h-3.5" />
                                  <span>{showQr ? t('connect.hideQr') : t('connect.showQr')}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void copyValue('answer', manualAnswerCode)}
                                  className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] bg-[var(--accent-color)] rounded-lg hover:opacity-90"
                                >
                                  {copiedField === 'answer' ? (
                                    <Check className="w-3.5 h-3.5" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                  <span>
                                    {copiedField === 'answer' ? t('common.copied') : t('common.copy')}
                                  </span>
                                </button>
                              </div>
                            </div>

                            <AnimatePresence>
                              {showQr && qrDataUrl && (
                                <motion.div
                                  initial={{ opacity: 0, height: 0 }}
                                  animate={{ opacity: 1, height: 'auto' }}
                                  exit={{ opacity: 0, height: 0 }}
                                  transition={{ duration: 0.18 }}
                                  className="overflow-hidden"
                                >
                                  <div className="flex flex-col items-center p-4 bg-[var(--bg-primary)] border border-[var(--border-color)] rounded-xl">
                                    <img
                                      src={qrDataUrl}
                                      alt={t('connect.qrAnswerAlt')}
                                      className="w-52 h-52 rounded-lg"
                                    />
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>

                            <textarea
                              readOnly
                              rows={3}
                              value={manualAnswerCode}
                              className="w-full p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-secondary)] resize-none break-all"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Live WebRTC ICE / Signaling Diagnostic Strip */}
              {showLiveIceStrip && (
                <div className="pt-3 border-t border-[var(--border-color)] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    <div className="flex items-center gap-2">
                      <span>
                        ICE:{' '}
                        <strong className={formatIceBadgeColor(iceDiagnostics.iceConnectionState)}>
                          {iceDiagnostics.iceConnectionState}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>SDP: {iceDiagnostics.signalingState}</span>
                    </div>
                    <div>
                      host: {iceDiagnostics.hostCandidates} · srflx:{' '}
                      {iceDiagnostics.srflxCandidates} · relay: {iceDiagnostics.relayCandidates}
                    </div>
                  </div>

                  {iceDiagnostics.noExternalCandidatesWarning && (
                    <div className="p-3.5 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 space-y-2 text-xs">
                      <div className="flex items-start gap-2 text-[#F59E0B] font-medium">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{t('security.noExternalCandidatesTitle')}</span>
                      </div>
                      <p className="text-[var(--text-secondary)] leading-relaxed">
                        {t('security.noExternalCandidatesDesc')}
                      </p>
                      {onOpenNetworkSettings && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenNetworkSettings();
                          }}
                          className="btn-tactile h-9 px-3.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] hover:opacity-90 text-xs font-medium text-[var(--text-primary)]"
                        >
                          {t('security.openNetworkSettingsBtn')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
