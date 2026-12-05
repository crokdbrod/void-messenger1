import { AlertTriangle, Check, ShieldCheck, Trash2, Unplug, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from '../hooks/useTranslation';
import type {
  ConnectionStatus,
  IceDiagnostics,
  PeerContact,
  PeerLiveStats,
} from '../types/messenger';
import { formatBytes, formatConnectionLabel, formatNatRoute } from '../utils/format';
import { PeerAvatar } from './PeerAvatar';

interface PeerSecurityDrawerProps {
  open: boolean;
  onClose: () => void;
  contact: PeerContact | null;
  status: ConnectionStatus;
  stats: PeerLiveStats | null;
  iceDiagnostics?: IceDiagnostics;
  onOpenNetworkSettings?: () => void;
  onToggleVerified: (contactId: string, verified: boolean) => void;
  onDisconnect: (contactId: string) => void;
  onDeleteContact: (contactId: string) => void;
}

export function PeerSecurityDrawer({
  open,
  onClose,
  contact,
  status,
  stats,
  iceDiagnostics,
  onOpenNetworkSettings,
  onToggleVerified,
  onDisconnect,
  onDeleteContact,
}: PeerSecurityDrawerProps) {
  const { t, locale } = useTranslation();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const handleClose = () => {
    setConfirmDelete(false);
    onClose();
  };

  const isSearching =
    status === 'connecting' || status === 'gathering' || status === 'signaling';

  return (
    <AnimatePresence>
      {open && contact && (
        <motion.div
          key="security-drawer-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={t('security.drawerAria')}
        >
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-sm h-full bg-[var(--bg-secondary)] border-l border-[var(--border-color)] flex flex-col shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-color)]">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate pr-2">
                {t('security.headerTitle')}
              </h2>
              <button
                type="button"
                onClick={handleClose}
                className="btn-tactile h-9 w-9 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] shrink-0"
                aria-label={t('security.closeAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* Peer identity */}
              <div className="flex items-center gap-3.5">
                <PeerAvatar name={contact.name} avatarDataUrl={contact.avatarDataUrl} size="lg" />
                <div className="min-w-0">
                  <div className="text-base font-semibold text-[var(--text-primary)] truncate">
                    {contact.name}
                  </div>
                  <div className="text-xs font-mono text-[var(--text-muted)] truncate">
                    {contact.fingerprint}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] mt-0.5">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        status === 'connected'
                          ? 'bg-[#22C55E] text-[#22C55E] status-dot-connected'
                          : isSearching
                          ? 'bg-[#F59E0B] text-[#F59E0B] status-dot-searching'
                          : 'bg-[var(--text-muted)]'
                      }`}
                    />
                    <span>{formatConnectionLabel(status, locale)}</span>
                  </div>
                </div>
              </div>

              {contact.bio && (
                <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {contact.bio}
                </div>
              )}

              {/* Safety Number Verification */}
              <div className="space-y-3 pt-4 border-t border-[var(--border-color)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    {t('security.safetyTitle')}
                  </span>
                  {contact.safetyVerified && (
                    <span className="text-xs text-[#22C55E] inline-flex items-center gap-1 shrink-0">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {t('security.verifiedShort')}
                    </span>
                  )}
                </div>

                {contact.safetyNumber ? (
                  <>
                    <div className="p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-center">
                      <div className="text-lg font-mono font-semibold tracking-widest tabular-nums text-[var(--text-primary)]">
                        {contact.safetyNumber}
                      </div>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {t('security.safetyDesc')}
                    </p>
                    <button
                      type="button"
                      onClick={() => onToggleVerified(contact.id, !contact.safetyVerified)}
                      className={`btn-tactile w-full h-10 px-4 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-2 ${
                        contact.safetyVerified
                          ? 'bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          : 'bg-[var(--accent-color)] text-[var(--accent-fg)] font-semibold hover:opacity-90'
                      }`}
                    >
                      <Check className="w-4 h-4 shrink-0" />
                      <span className="truncate">
                        {contact.safetyVerified
                          ? t('security.markUnverified')
                          : t('security.markKeyVerified')}
                      </span>
                    </button>
                  </>
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">
                    {t('security.safetyPending')}
                  </p>
                )}
              </div>

              {/* Live WebRTC getStats() & ICE Diagnostics */}
              <div className="space-y-3 pt-4 border-t border-[var(--border-color)]">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  {t('security.routeTitle')}
                </div>
                {stats && status === 'connected' ? (
                  <dl className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--text-muted)]">{t('security.routeTypeLabel')}</dt>
                      <dd className="text-[var(--text-primary)] font-medium text-right">
                        {formatNatRoute(stats.routeType, locale)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--text-muted)]">{t('security.iceCandidatesLabel')}</dt>
                      <dd className="font-mono text-[var(--text-primary)]">
                        {stats.localCandidateType} → {stats.remoteCandidateType}
                      </dd>
                    </div>
                    {iceDiagnostics && iceDiagnostics.signalingState !== 'idle' && (
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[var(--text-muted)]">
                          {t('security.gatheredCandidatesLabel')}
                        </dt>
                        <dd className="font-mono tabular-nums text-[var(--text-secondary)]">
                          host: {iceDiagnostics.hostCandidates} · srflx:{' '}
                          {iceDiagnostics.srflxCandidates} · relay: {iceDiagnostics.relayCandidates}
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--text-muted)]">{t('security.rttLabel')}</dt>
                      <dd className="font-mono tabular-nums text-[var(--text-primary)]">
                        {stats.rttMs !== null ? t('common.ms', { value: stats.rttMs }) : '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--text-muted)]">{t('security.trafficIoLabel')}</dt>
                      <dd className="font-mono tabular-nums text-[var(--text-primary)]">
                        {formatBytes(stats.bytesSent, locale)} /{' '}
                        {formatBytes(stats.bytesReceived, locale)}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <div className="space-y-3">
                    {iceDiagnostics && iceDiagnostics.signalingState !== 'idle' && (
                      <dl className="space-y-2 text-xs p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-[var(--text-muted)]">{t('security.iceStateLabel')}</dt>
                          <dd className="font-mono text-[var(--text-primary)]">
                            {iceDiagnostics.iceConnectionState}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-[var(--text-muted)]">
                            {t('security.gatheredCandidatesLabel')}
                          </dt>
                          <dd className="font-mono tabular-nums text-[var(--text-primary)]">
                            host: {iceDiagnostics.hostCandidates} · srflx:{' '}
                            {iceDiagnostics.srflxCandidates} · relay:{' '}
                            {iceDiagnostics.relayCandidates}
                          </dd>
                        </div>
                      </dl>
                    )}

                    {iceDiagnostics?.noExternalCandidatesWarning && (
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
                              handleClose();
                              onOpenNetworkSettings();
                            }}
                            className="btn-tactile w-full h-9 px-3 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] hover:opacity-90 text-xs font-medium text-[var(--text-primary)]"
                          >
                            {t('security.openNetworkSettingsBtn')}
                          </button>
                        )}
                      </div>
                    )}

                    <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                      {t('security.statsInactiveDesc')}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Footer actions */}
            <div className="p-5 border-t border-[var(--border-color)] space-y-2.5">
              {status === 'connected' && (
                <button
                  type="button"
                  onClick={() => onDisconnect(contact.id)}
                  className="btn-tactile w-full h-10 px-4 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] hover:opacity-90 text-xs font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-2"
                >
                  <Unplug className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('security.disconnectCurrent')}</span>
                </button>
              )}

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="btn-tactile w-full h-10 px-4 rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 hover:bg-[#DC2626]/20 text-xs font-medium text-[#EF4444] inline-flex items-center justify-center gap-2"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('security.deleteContact')}</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteContact(contact.id);
                      setConfirmDelete(false);
                      onClose();
                    }}
                    className="btn-tactile flex-1 h-10 px-3 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-xs font-semibold text-white truncate"
                  >
                    {t('security.confirmDeleteBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="btn-tactile h-10 px-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] text-xs text-[var(--text-secondary)]"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
