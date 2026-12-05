import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Hash,
  Link2,
  Megaphone,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  Video,
  Volume2,
} from 'lucide-react';
import { CHANNEL_DEFAULT_REACTIONS } from '../core/roomManager';
import { useTranslation } from '../hooks/useTranslation';
import type { GroupCallSnapshot } from '../services/groupCallEngine';
import type {
  GroupCallPeerState,
  RoomEntity,
  RoomMessage,
  UserProfile,
} from '../types/messenger';
import { formatTime } from '../utils/format';
import { PeerAvatar } from './PeerAvatar';

interface RoomChatViewProps {
  room: RoomEntity;
  activeChannelId?: string | null;
  myPeerId: string;
  messages: RoomMessage[];
  onlinePeerIds: string[];
  activeCallPeers: GroupCallPeerState[];
  groupCall: GroupCallSnapshot;
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onMobileBack: () => void;
  onSendMessage: (roomId: string, text: string, channelId?: string) => Promise<unknown>;
  onToggleReaction: (roomId: string, msgId: string, emoji: string) => Promise<void>;
  onForwardToSaved: (payload: {
    text: string;
    sourceLabel: string;
  }) => Promise<unknown>;
  onStartOrJoinCall: (options: {
    roomId: string;
    roomName: string;
    channelId?: string | null;
    channelName?: string | null;
    audio?: boolean;
    video?: boolean;
  }) => void;
  onDeleteRoom: (roomId: string) => Promise<void>;
  onInspectProfile?: (profile: UserProfile) => void;
  callStageSlot?: React.ReactNode;
}

export function RoomChatView({
  room,
  activeChannelId,
  myPeerId,
  messages,
  onlinePeerIds,
  activeCallPeers,
  groupCall,
  isSidebarCollapsed,
  onToggleSidebar,
  onMobileBack,
  onSendMessage,
  onToggleReaction,
  onForwardToSaved,
  onStartOrJoinCall,
  onDeleteRoom,
  onInspectProfile,
  callStageSlot,
}: RoomChatViewProps) {
  const { t, locale } = useTranslation();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [savedMsgIds, setSavedMsgIds] = useState<Record<string, boolean>>({});
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const isOwner = room.ownerId === myPeerId;
  const activeChannel = useMemo(() => {
    if (room.type !== 'server') return null;
    const textChannels = (room.channels || []).filter((c) => c.kind === 'text');
    return textChannels.find((c) => c.id === activeChannelId) || textChannels[0] || null;
  }, [room, activeChannelId]);

  const visibleMessages = useMemo(() => {
    if (room.type !== 'server' || !activeChannel) return messages;
    return messages.filter((m) => !m.channelId || m.channelId === activeChannel.id);
  }, [messages, room.type, activeChannel]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [visibleMessages.length, room.id, activeChannel?.id]);

  // Determine if there is an active group call we can opt-in join
  const groupCallPeersForBanner = useMemo(() => {
    if (room.type === 'channel') return [];
    if (room.type === 'group') {
      return activeCallPeers.filter((p) => !p.channelId);
    }
    return activeCallPeers;
  }, [room.type, activeCallPeers]);

  const isLocalInThisRoomCall = groupCall.active && groupCall.roomId === room.id;
  const showJoinCallBanner =
    room.type !== 'channel' && !isLocalInThisRoomCall && groupCallPeersForBanner.length > 0;

  const canWrite = room.type !== 'channel' || isOwner;

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(room.inviteLink);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // Ignore
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending || !canWrite) return;
    setSending(true);
    setSendError(null);
    try {
      await onSendMessage(room.id, text, activeChannel?.id);
      setDraft('');
    } catch (err) {
      setSendError(err instanceof Error ? err.message : t('rooms.sendMsgError'));
    } finally {
      setSending(false);
    }
  };

  const handleSaveNote = async (msg: RoomMessage) => {
    const sourcePrefix =
      room.type === 'server' && activeChannel
        ? `${room.name} · #${activeChannel.name}`
        : room.name;
    await onForwardToSaved({
      text: msg.text,
      sourceLabel: `${msg.senderName} (${sourcePrefix})`,
    });
    setSavedMsgIds((prev) => ({ ...prev, [msg.id]: true }));
    window.setTimeout(() => {
      setSavedMsgIds((prev) => {
        const next = { ...prev };
        delete next[msg.id];
        return next;
      });
    }, 1800);
  };

  const handleJoinBannerClick = () => {
    if (room.type === 'server') {
      const firstVoice = (room.channels || []).find((c) => c.kind === 'voice');
      const targetChannelId =
        groupCallPeersForBanner[0]?.channelId || firstVoice?.id || null;
      const targetChannelName =
        (room.channels || []).find((c) => c.id === targetChannelId)?.name ||
        firstVoice?.name ||
        t('rooms.voiceRoomFallback');
      onStartOrJoinCall({
        roomId: room.id,
        roomName: room.name,
        channelId: targetChannelId,
        channelName: targetChannelName,
        audio: true,
        video: false,
      });
      return;
    }

    onStartOrJoinCall({
      roomId: room.id,
      roomName: room.name,
      audio: true,
      video: false,
    });
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-[var(--bg-primary)]">
      {/* Header */}
      <header className="h-14 px-3 sm:px-4 border-b border-[var(--border-color)] bg-[var(--bg-secondary)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {/* Mobile Back */}
          <button
            type="button"
            onClick={onMobileBack}
            className="md:hidden w-9 h-9 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer"
            aria-label={t('common.back')}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          {/* Desktop Sidebar Collapse */}
          <button
            type="button"
            onClick={onToggleSidebar}
            className="hidden md:flex w-8 h-8 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] items-center justify-center shrink-0 cursor-pointer"
            title={
              isSidebarCollapsed
                ? t('chat.expandSidebarTip')
                : t('chat.collapseSidebarTip')
            }
          >
            {isSidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>

          {room.type === 'server' && activeChannel ? (
            <div className="w-9 h-9 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] flex items-center justify-center shrink-0">
              <Hash className="w-4 h-4 text-[var(--text-primary)]" />
            </div>
          ) : (
            <PeerAvatar name={room.name} avatarDataUrl={room.avatar} size="sm" />
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm font-display font-semibold text-[var(--text-primary)] truncate">
                {room.type === 'server' && activeChannel ? `#${activeChannel.name}` : room.name}
              </h2>
              {room.type === 'channel' && (
                <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[var(--text-secondary)] shrink-0">
                  <ShieldCheck className="w-3 h-3 text-[#22C55E]" />
                  {t('rooms.channelBadge')}
                </span>
              )}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate flex items-center gap-1.5">
              {room.type === 'group' && (
                <>
                  <Users className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {t('rooms.groupMeta', { count: onlinePeerIds.length + 1 })}
                  </span>
                </>
              )}
              {room.type === 'server' && (
                <span className="truncate">
                  {t('rooms.serverMeta', {
                    name: room.name,
                    count: onlinePeerIds.length + 1,
                  })}
                </span>
              )}
              {room.type === 'channel' && (
                <>
                  <Megaphone className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {t('rooms.channelMeta', {
                      role: isOwner ? t('rooms.authorLabel') : t('rooms.readOnlyLabel'),
                      count: onlinePeerIds.length + 1,
                    })}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          {room.type === 'group' && (
            <>
              <button
                type="button"
                onClick={() =>
                  onStartOrJoinCall({
                    roomId: room.id,
                    roomName: room.name,
                    audio: true,
                    video: false,
                  })
                }
                className="w-9 h-9 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-primary)] flex items-center justify-center cursor-pointer"
                title={t('rooms.groupAudioCallTip')}
              >
                <Phone className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  onStartOrJoinCall({
                    roomId: room.id,
                    roomName: room.name,
                    audio: true,
                    video: true,
                  })
                }
                className="w-9 h-9 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-primary)] flex items-center justify-center cursor-pointer"
                title={t('rooms.groupVideoCallTip')}
              >
                <Video className="w-4 h-4" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleCopyInvite}
            className="h-9 px-2.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-xs text-[var(--text-primary)] hover:bg-[var(--bg-primary)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            title={t('rooms.copyRoomInviteTip')}
          >
            {copiedInvite ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                <span className="hidden sm:inline">{t('common.copied')}</span>
              </>
            ) : (
              <>
                <Link2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t('rooms.inviteBtn')}</span>
              </>
            )}
          </button>

          {room.type !== 'server' &&
            (confirmLeave ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmLeave(false);
                  void onDeleteRoom(room.id);
                }}
                className="h-9 px-2.5 rounded-xl bg-red-500/20 border border-red-500/40 text-xs font-medium text-red-400 cursor-pointer whitespace-nowrap"
              >
                {t('rooms.deleteConfirmBtn')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLeave(true)}
                className="w-9 h-9 rounded-xl border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-red-400 flex items-center justify-center cursor-pointer"
                title={isOwner ? t('rooms.deleteRoomTip') : t('rooms.leaveRoomTip')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            ))}
        </div>
      </header>

      {/* Active Group/Voice Call Opt-In Banner */}
      {showJoinCallBanner && (
        <div className="px-4 py-2.5 border-b border-[#22C55E]/30 bg-[#22C55E]/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E] animate-pulse shrink-0" />
            <Volume2 className="w-4 h-4 text-[#22C55E] shrink-0" />
            <span className="text-xs font-medium text-[var(--text-primary)] truncate">
              {t('rooms.activeCallBanner', {
                count: groupCallPeersForBanner.length,
                names: groupCallPeersForBanner
                  .slice(0, 3)
                  .map((p) => p.name)
                  .join(', '),
              })}
            </span>
          </div>
          <button
            type="button"
            onClick={handleJoinBannerClick}
            className="px-3 py-1.5 rounded-lg bg-[#22C55E] text-black text-xs font-semibold hover:opacity-90 shrink-0 cursor-pointer whitespace-nowrap"
          >
            {t('rooms.joinBannerBtn')}
          </button>
        </div>
      )}

      {/* Embedded Call Stage Slot (when active for this room) */}
      {callStageSlot}

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 space-y-3">
        {visibleMessages.length === 0 ? (
          <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center px-6">
            <div className="w-12 h-12 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)] flex items-center justify-center mb-3">
              {room.type === 'channel' ? (
                <Megaphone className="w-5 h-5 text-[var(--text-secondary)]" />
              ) : room.type === 'server' ? (
                <Hash className="w-5 h-5 text-[var(--text-secondary)]" />
              ) : (
                <Users className="w-5 h-5 text-[var(--text-secondary)]" />
              )}
            </div>
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {room.type === 'channel'
                ? t('rooms.emptyChannelTitle')
                : t('rooms.emptyChatTitle')}
            </p>
            <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm">
              {room.type === 'channel'
                ? isOwner
                  ? t('rooms.emptyChannelOwnerDesc')
                  : t('rooms.emptyChannelReaderDesc')
                : t('rooms.emptyChatDesc')}
            </p>
          </div>
        ) : (
          visibleMessages.map((msg) => {
            const isMine = msg.senderId === myPeerId;
            const isSaved = Boolean(savedMsgIds[msg.id]);

            if (room.type === 'channel') {
              const reactionsMap = msg.reactions || {};
              const reactionKeys = Array.from(
                new Set([...CHANNEL_DEFAULT_REACTIONS, ...Object.keys(reactionsMap)])
              );

              return (
                <article
                  key={msg.id}
                  className="max-w-2xl mx-auto rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onInspectProfile?.({
                          id: msg.senderId,
                          nickname: msg.senderName,
                          bio: '',
                          avatar: msg.senderAvatar ?? null,
                          updatedAt: msg.timestamp,
                        })
                      }
                      className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                    >
                      <PeerAvatar
                        name={msg.senderName}
                        avatarDataUrl={msg.senderAvatar}
                        size="xs"
                      />
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {msg.senderName}
                      </span>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      {msg.verified && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] text-[#22C55E]"
                          title={t('rooms.channelEcdsaTooltip')}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{t('rooms.signatureVerified')}</span>
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {formatTime(msg.timestamp, locale)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleSaveNote(msg)}
                        className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                        title={t('rooms.forwardSavedTip')}
                      >
                        {isSaved ? (
                          <BookmarkCheck className="w-3.5 h-3.5 text-[#22C55E]" />
                        ) : (
                          <BookmarkPlus className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="text-sm text-[var(--text-primary)] whitespace-pre-wrap break-words leading-relaxed">
                    {msg.text}
                  </div>

                  {/* Reactions Bar */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {reactionKeys.map((emoji) => {
                      const peers = reactionsMap[emoji] || [];
                      const reacted = peers.includes(myPeerId);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => void onToggleReaction(room.id, msg.id, emoji)}
                          className={`px-2 py-1 rounded-lg border text-xs flex items-center gap-1 transition-colors cursor-pointer ${
                            reacted
                              ? 'border-[var(--accent-color)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                              : 'border-[var(--border-color)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]'
                          }`}
                        >
                          <span>{emoji}</span>
                          {peers.length > 0 && (
                            <span className="text-[11px] font-mono">{peers.length}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </article>
              );
            }

            return (
              <div
                key={msg.id}
                className={`group flex items-end gap-2 ${isMine ? 'justify-end' : 'justify-start'}`}
              >
                {!isMine && (
                  <button
                    type="button"
                    onClick={() =>
                      onInspectProfile?.({
                        id: msg.senderId,
                        nickname: msg.senderName,
                        bio: '',
                        avatar: msg.senderAvatar ?? null,
                        updatedAt: msg.timestamp,
                      })
                    }
                    className="shrink-0 cursor-pointer"
                  >
                    <PeerAvatar
                      name={msg.senderName}
                      avatarDataUrl={msg.senderAvatar}
                      size="xs"
                    />
                  </button>
                )}

                <div
                  className={`max-w-[82%] sm:max-w-[70%] rounded-2xl px-3.5 py-2.5 border ${
                    isMine
                      ? 'bg-[var(--accent-color)] text-[var(--accent-fg)] border-transparent'
                      : 'bg-[var(--bg-secondary)] text-[var(--text-primary)] border-[var(--border-color)]'
                  }`}
                >
                  {!isMine && (
                    <div className="text-[11px] font-semibold opacity-80 mb-0.5">
                      {msg.senderName}
                    </div>
                  )}
                  <div className="text-sm whitespace-pre-wrap break-words leading-relaxed">
                    {msg.text}
                  </div>
                  <div className="mt-1 flex items-center justify-end gap-2 text-[10px] opacity-70">
                    <span>{formatTime(msg.timestamp, locale)}</span>
                    <button
                      type="button"
                      onClick={() => void handleSaveNote(msg)}
                      className="opacity-70 hover:opacity-100 cursor-pointer"
                      title={t('rooms.forwardSavedTip')}
                    >
                      {isSaved ? (
                        <BookmarkCheck className="w-3.5 h-3.5" />
                      ) : (
                        <BookmarkPlus className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Error banner */}
      {sendError && (
        <div className="mx-4 mb-2 px-3 py-1.5 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-400">
          {sendError}
        </div>
      )}

      {/* Composer */}
      {canWrite ? (
        <form
          onSubmit={handleSend}
          className="px-3 sm:px-4 py-3 border-t border-[var(--border-color)] bg-[var(--bg-secondary)] flex items-center gap-2 shrink-0"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              room.type === 'channel'
                ? t('rooms.postChannelPlaceholder')
                : room.type === 'server' && activeChannel
                  ? t('rooms.writeChannelPlaceholder', { name: activeChannel.name })
                  : t('rooms.writeGroupPlaceholder')
            }
            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-color)]"
          />
          <button
            type="submit"
            disabled={!draft.trim() || sending}
            className="w-10 h-10 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 disabled:opacity-40 cursor-pointer"
            aria-label={t('rooms.sendAria')}
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      ) : (
        <div className="px-4 py-3 border-t border-[var(--border-color)] bg-[var(--bg-secondary)] text-center text-xs text-[var(--text-secondary)] shrink-0">
          {t('rooms.channelReadOnlyFooter')}
        </div>
      )}
    </div>
  );
}
