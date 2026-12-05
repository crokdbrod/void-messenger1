import {
  Check,
  Copy,
  MessageSquare,
  Pencil,
  Phone,
  ShieldCheck,
  Video,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { useTranslation } from '../hooks/useTranslation';
import type { UserProfile } from '../types/messenger';

export type ProfilePresenceStatus = 'e2ee' | 'online' | 'connecting' | 'offline';

interface UserProfileCardProps {
  open: boolean;
  profile: UserProfile | null;
  status: ProfilePresenceStatus;
  safetyVerified?: boolean;
  isOwnProfile?: boolean;
  isPreview?: boolean;
  canCall?: boolean;
  onClose: () => void;
  onMessage?: () => void;
  onAudioCall?: () => void;
  onVideoCall?: () => void;
  onEditOwnProfile?: () => void;
}

export function UserProfileCard({
  open,
  profile,
  status,
  safetyVerified = false,
  isOwnProfile = false,
  isPreview = false,
  canCall = false,
  onClose,
  onMessage,
  onAudioCall,
  onVideoCall,
  onEditOwnProfile,
}: UserProfileCardProps) {
  const { t } = useTranslation();
  const [copiedId, setCopiedId] = useState(false);
  const [copiedUsername, setCopiedUsername] = useState(false);

  const STATUS_META: Record<
    ProfilePresenceStatus,
    { label: string; dotClass: string; textClass: string }
  > = {
    e2ee: {
      label: t('status.e2eeDirect'),
      dotClass: 'bg-[#22C55E]',
      textClass: 'text-[#22C55E]',
    },
    online: {
      label: t('common.online'),
      dotClass: 'bg-[#22C55E]',
      textClass: 'text-[#22C55E]',
    },
    connecting: {
      label: t('status.connecting'),
      dotClass: 'bg-[#F59E0B]',
      textClass: 'text-[#F59E0B]',
    },
    offline: {
      label: t('common.offline'),
      dotClass: 'bg-[var(--text-muted)]',
      textClass: 'text-[var(--text-muted)]',
    },
  };

  useEffect(() => {
    if (!open) {
      setCopiedId(false);
      setCopiedUsername(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleCopyId = async () => {
    if (!profile?.id) return;
    try {
      await navigator.clipboard.writeText(profile.id);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1600);
    } catch {
      // Ignore clipboard API restriction
    }
  };

  const handleCopyUsername = async () => {
    if (!profile?.username) return;
    try {
      await navigator.clipboard.writeText(`@${profile.username}`);
      setCopiedUsername(true);
      window.setTimeout(() => setCopiedUsername(false), 1600);
    } catch {
      // Ignore clipboard API restriction
    }
  };

  const presence = STATUS_META[status];
  const displayName = profile?.nickname.trim() || t('profile.defaultUser');
  const initial = (displayName.charAt(0) || 'V').toUpperCase();
  const bioText = profile?.bio.trim() || '';
  const realUsername = profile?.username?.trim() || '';

  return (
    <AnimatePresence>
      {open && profile && (
        <motion.div
          key="user-profile-card-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/65"
          role="dialog"
          aria-modal="true"
          aria-label={t('profile.cardAria', { name: displayName })}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[368px] rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-color)] shadow-2xl overflow-hidden"
          >
            {/* Top Accent Banner */}
            <div
              className="h-24 relative select-none"
              style={{
                backgroundColor: 'var(--accent-color)',
                backgroundImage:
                  'linear-gradient(135deg, rgba(255,255,255,0.16) 0%, rgba(0,0,0,0.28) 100%)',
              }}
            >
              {isPreview && (
                <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-black/45 text-white text-[11px] font-medium">
                  {t('profile.previewBadge')}
                </div>
              )}

              <button
                type="button"
                onClick={onClose}
                className="btn-tactile absolute top-3 right-3 h-8 w-8 rounded-full bg-black/35 hover:bg-black/55 text-white inline-flex items-center justify-center transition-colors"
                aria-label={t('profile.closeCardAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Avatar + Identity Body */}
            <div className="px-5 pb-5">
              {/* Overlapping Large Avatar with Status Dot */}
              <div className="relative -mt-11 mb-3 w-fit">
                <div className="w-[88px] h-[88px] rounded-full overflow-hidden flex items-center justify-center font-display text-2xl font-semibold select-none bg-[var(--bg-secondary)] text-[var(--text-primary)] ring-[5px] ring-[var(--bg-elevated)] border border-[var(--border-color)]">
                  {profile.avatar ? (
                    <img
                      src={profile.avatar}
                      alt={displayName}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span>{initial}</span>
                  )}
                </div>
                <span
                  className={`w-5 h-5 rounded-full border-[3.5px] border-[var(--bg-elevated)] absolute bottom-0.5 right-0.5 ${presence.dotClass}`}
                  title={presence.label}
                />
              </div>

              {/* Nickname + @username + Presence Line */}
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <h2 className="font-display text-lg font-semibold text-[var(--text-primary)] truncate">
                    {displayName}
                  </h2>
                  {safetyVerified && (
                    <ShieldCheck
                      className="w-4 h-4 text-[#22C55E] shrink-0"
                      aria-label={t('profile.keyConfirmedAria')}
                    />
                  )}
                </div>

                {realUsername ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyUsername()}
                    className="inline-flex items-center gap-1.5 text-xs font-mono text-[var(--accent-color)] hover:underline max-w-full cursor-pointer"
                    title={t('profile.copyUsernameTip')}
                  >
                    <span className="truncate">@{realUsername}</span>
                    {copiedUsername ? (
                      <Check className="w-3 h-3 text-[#22C55E] shrink-0" />
                    ) : (
                      <Copy className="w-3 h-3 opacity-60 shrink-0" />
                    )}
                  </button>
                ) : isOwnProfile ? (
                  <div className="text-xs font-mono text-[var(--text-muted)] truncate">
                    {t('profile.usernameNotSet')}
                  </div>
                ) : null}

                <div className="flex items-center flex-wrap gap-1.5 text-xs pt-0.5">
                  <span className={`font-medium ${presence.textClass}`}>{presence.label}</span>
                  {safetyVerified && (
                    <>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">
                        ·
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {t('profile.keyVerified')}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Copyable P2P ID / Fingerprint */}
              <div className="mt-3.5">
                <button
                  type="button"
                  onClick={() => void handleCopyId()}
                  className="btn-tactile w-full px-3 py-2 rounded-xl bg-[var(--bg-secondary)] hover:bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center justify-between gap-2.5 text-left transition-colors"
                  title={t('profile.copyIdTip')}
                >
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--text-muted)] leading-none mb-1">
                      {t('profile.p2pIdLabel')}
                    </div>
                    <div className="font-mono text-xs text-[var(--text-primary)] tracking-wider truncate">
                      {profile.id}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] shrink-0 whitespace-nowrap">
                    {copiedId ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                        <span className="text-[#22C55E]">{t('common.copied')}</span>
                      </>
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </span>
                </button>
              </div>

              {/* About / Bio Section */}
              <div className="mt-4 pt-4 border-t border-[var(--border-color)] space-y-1.5">
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  {t('profile.aboutLabel')}
                </div>
                {bioText ? (
                  <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                    {bioText}
                  </p>
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">
                    {t('profile.emptyBio')}
                  </p>
                )}
              </div>

              {/* Quick Actions Footer */}
              <div className="mt-5 pt-4 border-t border-[var(--border-color)]">
                {isOwnProfile && !isPreview ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onEditOwnProfile?.();
                    }}
                    className="btn-tactile w-full h-10 px-4 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 inline-flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('profile.editProfileBtn')}</span>
                  </button>
                ) : (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={isPreview}
                        onClick={() => {
                          onClose();
                          onMessage?.();
                        }}
                        className="btn-tactile h-10 px-2.5 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 disabled:opacity-55 inline-flex items-center justify-center gap-1.5 min-w-0"
                        title={t('profile.messageBtn')}
                      >
                        <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{t('profile.messageBtn')}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isPreview || !canCall}
                        onClick={() => {
                          onClose();
                          onAudioCall?.();
                        }}
                        title={
                          isPreview
                            ? t('profile.callOnlineTip')
                            : canCall
                            ? t('profile.startAudioCall')
                            : t('profile.peerOfflineOrBusy')
                        }
                        className="btn-tactile h-10 px-2.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 inline-flex items-center justify-center gap-1.5 min-w-0"
                      >
                        <Phone className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{t('profile.audioBtn')}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isPreview || !canCall}
                        onClick={() => {
                          onClose();
                          onVideoCall?.();
                        }}
                        title={
                          isPreview
                            ? t('profile.callOnlineTip')
                            : canCall
                            ? t('profile.startVideoCall')
                            : t('profile.peerOfflineOrBusy')
                        }
                        className="btn-tactile h-10 px-2.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 inline-flex items-center justify-center gap-1.5 min-w-0"
                      >
                        <Video className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{t('profile.videoBtn')}</span>
                      </button>
                    </div>

                    {isPreview && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {t('profile.previewNotice')}
                        </span>
                        <button
                          type="button"
                          onClick={onClose}
                          className="text-xs font-medium text-[var(--accent-color)] hover:underline whitespace-nowrap shrink-0"
                        >
                          {t('profile.backToEditor')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
