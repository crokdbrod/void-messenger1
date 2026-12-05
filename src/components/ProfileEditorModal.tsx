import { AtSign, Camera, Check, Copy, Eye, Loader2, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import {
  normalizeUsernameInput,
  PROFILE_BIO_MAX,
  PROFILE_NICKNAME_MAX,
  PROFILE_USERNAME_MAX,
} from '../core/profileManager';
import { useTranslation } from '../hooks/useTranslation';
import type { UserProfile } from '../types/messenger';
import { PeerAvatar } from './PeerAvatar';
import { UserProfileCard, type ProfilePresenceStatus } from './UserProfileCard';

interface ProfileEditorModalProps {
  open: boolean;
  profile: UserProfile | null;
  status: ProfilePresenceStatus;
  onClose: () => void;
  onCompressAvatar: (file: File) => Promise<string>;
  onSave: (patch: {
    nickname: string;
    username?: string;
    bio: string;
    avatar: string | null;
  }) => Promise<void>;
}

export function ProfileEditorModal({
  open,
  profile,
  status,
  onClose,
  onCompressAvatar,
  onSave,
}: ProfileEditorModalProps) {
  const { t } = useTranslation();
  const [nickname, setNickname] = useState('');
  const [username, setUsername] = useState('');
  const [bio, setBio] = useState('');
  const [avatar, setAvatar] = useState<string | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !profile) return;
    setNickname(profile.nickname);
    setUsername(profile.username || '');
    setBio(profile.bio);
    setAvatar(profile.avatar);
    setError(null);
    setPreviewOpen(false);
    setCopiedId(false);
  }, [open, profile]);

  useEffect(() => {
    if (!open || previewOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, previewOpen, onClose]);

  const handleSelectFile = async (file: File) => {
    setError(null);
    setCompressing(true);
    try {
      const compressed = await onCompressAvatar(file);
      setAvatar(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('profile.avatarError'));
    } finally {
      setCompressing(false);
    }
  };

  const handleCopyId = async () => {
    if (!profile?.id) return;
    try {
      await navigator.clipboard.writeText(profile.id);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1600);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || saving || compressing) return;
    setError(null);
    setSaving(true);
    try {
      const cleanUsername = normalizeUsernameInput(username);
      await onSave({
        nickname: nickname.trim() || profile.nickname || t('profile.defaultUser'),
        username: cleanUsername,
        bio: bio.slice(0, PROFILE_BIO_MAX),
        avatar,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('profile.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const remainingBio = PROFILE_BIO_MAX - bio.length;
  const avatarKb = avatar ? (avatar.length / 1024).toFixed(1) : null;
  const normalizedDraftUsername = normalizeUsernameInput(username);

  const draftProfile: UserProfile | null = profile
    ? {
        id: profile.id,
        nickname: nickname.trim() || profile.nickname || t('profile.defaultUser'),
        username: normalizedDraftUsername || undefined,
        nostrPubkey: profile.nostrPubkey,
        bio: bio.slice(0, PROFILE_BIO_MAX),
        avatar,
        updatedAt: Date.now(),
      }
    : null;

  return (
    <>
      <AnimatePresence>
        {open && profile && (
          <motion.div
            key="profile-editor-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
            role="dialog"
            aria-modal="true"
            aria-label={t('profile.editorAria')}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            >
              {/* Header */}
              <div className="h-14 px-5 flex items-center justify-between border-b border-[var(--border-color)] shrink-0">
                <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                  {t('profile.editorTitle')}
                </h2>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-tactile h-8 w-8 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center"
                  aria-label={t('profile.closeEditorAria')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Form Body */}
              <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto">
                <div className="p-5 space-y-5">
                  {/* Avatar Picker */}
                  <div className="flex items-center gap-4">
                    <div className="relative shrink-0">
                      <PeerAvatar
                        name={nickname || profile.nickname}
                        avatarDataUrl={avatar}
                        size="xl"
                      />
                      <button
                        type="button"
                        disabled={compressing}
                        onClick={() => fileInputRef.current?.click()}
                        className="btn-tactile w-8 h-8 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] border-2 border-[var(--bg-primary)] flex items-center justify-center absolute bottom-0 right-0 hover:opacity-90 disabled:opacity-50"
                        aria-label={t('profile.uploadAvatarAria')}
                        title={t('profile.uploadPhotoTitle')}
                      >
                        <Camera className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleSelectFile(file);
                        e.target.value = '';
                      }}
                    />

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={compressing}
                          onClick={() => fileInputRef.current?.click()}
                          className="btn-tactile h-9 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] whitespace-nowrap disabled:opacity-50"
                        >
                          {compressing
                            ? t('profile.compressing')
                            : avatar
                            ? t('profile.changePhoto')
                            : t('profile.uploadPhoto')}
                        </button>

                        {avatar && (
                          <button
                            type="button"
                            disabled={compressing}
                            onClick={() => setAvatar(null)}
                            className="btn-tactile h-9 px-2.5 rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 hover:bg-[#DC2626]/20 text-xs font-medium text-[#EF4444] inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{t('common.delete')}</span>
                          </button>
                        )}
                      </div>

                      <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                        {avatarKb
                          ? t('profile.compressedInfo', { kb: avatarKb })
                          : t('profile.compressionHint')}
                      </p>
                    </div>
                  </div>

                  {error && (
                    <div className="px-3 py-2 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#EF4444]">
                      {error}
                    </div>
                  )}

                  {/* Nickname Field */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="void-profile-nickname"
                        className="text-xs font-medium text-[var(--text-secondary)]"
                      >
                        {t('profile.nicknameLabel')}
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                        {nickname.length}/{PROFILE_NICKNAME_MAX}
                      </span>
                    </div>
                    <input
                      id="void-profile-nickname"
                      type="text"
                      value={nickname}
                      maxLength={PROFILE_NICKNAME_MAX}
                      onChange={(e) => setNickname(e.target.value.slice(0, PROFILE_NICKNAME_MAX))}
                      placeholder={t('profile.nicknamePlaceholder')}
                      className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                    />
                  </div>

                  {/* Unique @username Field */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="void-profile-username"
                        className="text-xs font-medium text-[var(--text-secondary)]"
                      >
                        {t('profile.usernameLabel')}
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                        {username.length}/{PROFILE_USERNAME_MAX}
                      </span>
                    </div>
                    <div className="relative">
                      <AtSign className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="void-profile-username"
                        type="text"
                        value={username}
                        maxLength={PROFILE_USERNAME_MAX}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        disabled={saving}
                        onChange={(e) => {
                          setError(null);
                          setUsername(normalizeUsernameInput(e.target.value));
                        }}
                        placeholder={t('profile.usernamePlaceholder')}
                        className="w-full h-11 pl-9 pr-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] disabled:opacity-60"
                      />
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                      {t('profile.usernameHint')}
                    </p>
                  </div>

                  {/* Bio Field */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="void-profile-bio"
                        className="text-xs font-medium text-[var(--text-secondary)]"
                      >
                        {t('profile.bioLabel')}
                      </label>
                      <span
                        className={`text-[11px] font-mono tabular-nums ${
                          remainingBio <= 20 ? 'text-[#F59E0B]' : 'text-[var(--text-muted)]'
                        }`}
                      >
                        {t('profile.remainingChars', { count: remainingBio })}
                      </span>
                    </div>
                    <textarea
                      id="void-profile-bio"
                      rows={4}
                      maxLength={PROFILE_BIO_MAX}
                      value={bio}
                      onChange={(e) => setBio(e.target.value.slice(0, PROFILE_BIO_MAX))}
                      placeholder={t('profile.bioPlaceholder')}
                      className="w-full p-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none leading-relaxed"
                    />
                  </div>

                  {/* Read-only Copyable P2P ID */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[var(--text-secondary)]">
                        {t('profile.yourP2pIdLabel')}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyId()}
                        className="btn-tactile inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        {copiedId ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                            <span className="text-[#22C55E]">{t('common.copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>{t('common.copy')}</span>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="h-10 px-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] flex items-center">
                      <span className="font-mono text-xs text-[var(--text-secondary)] tracking-wider truncate">
                        {profile.id}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="px-5 py-4 border-t border-[var(--border-color)] bg-[var(--bg-secondary)]/50 flex items-center justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => setPreviewOpen(true)}
                    className="btn-tactile h-10 px-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Eye className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('profile.previewBtn')}</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="btn-tactile h-10 px-3.5 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] whitespace-nowrap shrink-0"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={saving || compressing}
                      className="btn-tactile h-10 px-4 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {saving && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                      <span>
                        {saving
                          ? normalizedDraftUsername
                            ? t('profile.usernameChecking')
                            : t('common.saving')
                          : t('common.save')}
                      </span>
                    </button>
                  </div>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Live Preview Card with Unsaved Form Draft */}
      <UserProfileCard
        open={open && previewOpen}
        profile={draftProfile}
        status={status}
        isPreview
        onClose={() => setPreviewOpen(false)}
      />
    </>
  );
}
