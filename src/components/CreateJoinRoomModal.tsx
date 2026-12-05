import { useRef, useState } from 'react';
import {
  Check,
  Copy,
  ImagePlus,
  Link2,
  Megaphone,
  Server,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { compressProfileAvatar } from '../core/profileManager';
import { useTranslation } from '../hooks/useTranslation';
import type { RoomEntity, RoomType } from '../types/messenger';
import { PeerAvatar } from './PeerAvatar';

interface CreateJoinRoomModalProps {
  open: boolean;
  initialTab?: 'create' | 'join';
  onClose: () => void;
  onCreateRoom: (options: {
    type: RoomType;
    name: string;
    description?: string;
    avatar?: string | null;
  }) => Promise<RoomEntity>;
  onJoinByInvite: (link: string) => Promise<RoomEntity>;
  onOpenRoom: (room: RoomEntity) => void;
}

export function CreateJoinRoomModal({
  open,
  initialTab = 'create',
  onClose,
  onCreateRoom,
  onJoinByInvite,
  onOpenRoom,
}: CreateJoinRoomModalProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'create' | 'join'>(initialTab);
  const [roomType, setRoomType] = useState<RoomType>('group');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [avatar, setAvatar] = useState<string | null>(null);
  const [inviteInput, setInviteInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdRoom, setCreatedRoom] = useState<RoomEntity | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const resetAndClose = () => {
    setName('');
    setDescription('');
    setAvatar(null);
    setInviteInput('');
    setError(null);
    setCreatedRoom(null);
    setCopiedLink(false);
    setBusy(false);
    onClose();
  };

  const handleAvatarPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressProfileAvatar(file);
      setAvatar(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('profile.avatarError'));
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const room = await onCreateRoom({
        type: roomType,
        name: name.trim(),
        description: description.trim(),
        avatar,
      });
      setCreatedRoom(room);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('rooms.createError'));
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteInput.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const room = await onJoinByInvite(inviteInput.trim());
      onOpenRoom(room);
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('rooms.joinError'));
    } finally {
      setBusy(false);
    }
  };

  const roomTypeOptions: Array<{
    type: RoomType;
    label: string;
    hint: string;
    icon: typeof Users;
  }> = [
    {
      type: 'group',
      label: t('rooms.typeGroup'),
      hint: t('rooms.typeGroupHint'),
      icon: Users,
    },
    {
      type: 'server',
      label: t('rooms.typeServer'),
      hint: t('rooms.typeServerHint'),
      icon: Server,
    },
    {
      type: 'channel',
      label: t('rooms.typeChannel'),
      hint: t('rooms.typeChannelHint'),
      icon: Megaphone,
    },
  ];

  const handleCopyCreatedInvite = async () => {
    if (!createdRoom) return;
    try {
      await navigator.clipboard.writeText(createdRoom.inviteLink);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={resetAndClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-color)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display font-semibold text-base text-[var(--text-primary)] truncate">
              {createdRoom ? t('rooms.modalCreatedTitle') : t('rooms.modalTitle')}
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {createdRoom ? t('rooms.modalCreatedSubtitle') : t('rooms.modalSubtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            className="w-8 h-8 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0"
            aria-label={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {createdRoom ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 p-3.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)]">
                <PeerAvatar name={createdRoom.name} avatarDataUrl={createdRoom.avatar} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                    {createdRoom.name}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {createdRoom.type === 'group' && t('rooms.groupSummary')}
                    {createdRoom.type === 'server' && t('rooms.serverSummary')}
                    {createdRoom.type === 'channel' && t('rooms.channelSummary')}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5" />
                  {t('rooms.inviteLabel')}
                </label>
                <div className="p-2.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs font-mono text-[var(--text-primary)] break-all select-all max-h-28 overflow-y-auto">
                  {createdRoom.inviteLink}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopyCreatedInvite}
                  className="px-3.5 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-primary)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {copiedLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                      {t('common.copied')}
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      {t('rooms.copyLink')}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenRoom(createdRoom);
                    resetAndClose();
                  }}
                  className="px-4 py-2 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  {t('common.open')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Mode switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)]">
                <button
                  type="button"
                  onClick={() => {
                    setTab('create');
                    setError(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer truncate ${
                    tab === 'create'
                      ? 'bg-[var(--accent-color)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={t('rooms.createNewTab')}
                >
                  {t('rooms.createNewTab')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('join');
                    setError(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer truncate ${
                    tab === 'join'
                      ? 'bg-[var(--accent-color)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={t('rooms.joinByLinkTab')}
                >
                  {t('rooms.joinByLinkTab')}
                </button>
              </div>

              {tab === 'create' ? (
                <form onSubmit={handleCreateSubmit} className="space-y-4">
                  {/* Type selector */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {roomTypeOptions.map((opt) => {
                      const Icon = opt.icon;
                      const active = roomType === opt.type;
                      return (
                        <button
                          key={opt.type}
                          type="button"
                          onClick={() => setRoomType(opt.type)}
                          className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-[var(--accent-color)] bg-[var(--bg-elevated)]'
                              : 'border-[var(--border-color)] bg-[var(--bg-primary)] hover:bg-[var(--bg-elevated)]'
                          }`}
                        >
                          <div className="flex items-center gap-2 mb-1 min-w-0">
                            <Icon className="w-4 h-4 text-[var(--text-primary)] shrink-0" />
                            <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {opt.label}
                            </span>
                          </div>
                          <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                            {opt.hint}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Avatar + Name */}
                  <div className="flex items-center gap-3.5">
                    <div className="relative shrink-0">
                      <PeerAvatar name={name || 'VOID'} avatarDataUrl={avatar} size="lg" />
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleAvatarPick}
                      />
                    </div>
                    <div className="flex-1 space-y-2 min-w-0">
                      <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value.slice(0, 48))}
                        placeholder={
                          roomType === 'group'
                            ? t('rooms.groupNamePlaceholder')
                            : roomType === 'server'
                              ? t('rooms.serverNamePlaceholder')
                              : t('rooms.channelNamePlaceholder')
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-color)]"
                        autoFocus
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-primary)] flex items-center gap-1.5 cursor-pointer"
                        >
                          <ImagePlus className="w-3.5 h-3.5" />
                          {t('rooms.avatarBtn')}
                        </button>
                        {avatar && (
                          <button
                            type="button"
                            onClick={() => setAvatar(null)}
                            className="px-2 py-1.5 rounded-lg border border-[var(--border-color)] text-[11px] text-[var(--text-secondary)] hover:text-red-400 flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            {t('common.delete')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Description */}
                  <div className="space-y-1">
                    <label className="text-xs text-[var(--text-secondary)]">
                      {t('rooms.descriptionOptional')}
                    </label>
                    <textarea
                      rows={2}
                      value={description}
                      onChange={(e) => setDescription(e.target.value.slice(0, 180))}
                      placeholder={t('rooms.descriptionPlaceholder')}
                      className="w-full px-3.5 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-color)] resize-none"
                    />
                  </div>

                  {error && (
                    <div className="px-3 py-2 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-400">
                      {error}
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className="px-3.5 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={!name.trim() || busy}
                      className="px-4 py-2 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      {busy ? t('rooms.creatingBtn') : t('rooms.createBtn')}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleJoinSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5" />
                      {t('rooms.joinLabel')}
                    </label>
                    <textarea
                      rows={3}
                      value={inviteInput}
                      onChange={(e) => setInviteInput(e.target.value)}
                      placeholder={t('rooms.joinPlaceholder')}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-color)] resize-none"
                      autoFocus
                    />
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {t('rooms.joinHint')}
                    </p>
                  </div>

                  {error && (
                    <div className="px-3 py-2 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-400">
                      {error}
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className="px-3.5 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={!inviteInput.trim() || busy}
                      className="px-4 py-2 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      {busy ? t('rooms.joiningBtn') : t('rooms.joinBtn')}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
