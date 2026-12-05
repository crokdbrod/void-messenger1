import { useState } from 'react';
import {
  ArrowLeft,
  Check,
  Hash,
  Link2,
  MicOff,
  PhoneOff,
  Plus,
  Trash2,
  Video,
  Volume2,
} from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import type { GroupCallSnapshot } from '../services/groupCallEngine';
import type { GroupCallPeerState, RoomEntity, ServerChannelKind } from '../types/messenger';
import { PeerAvatar } from './PeerAvatar';

interface ServerChannelTreeProps {
  server: RoomEntity;
  myPeerId: string;
  selectedChannelId: string | null;
  onlinePeerIds: string[];
  activeCallPeers: GroupCallPeerState[];
  groupCall: GroupCallSnapshot;
  onSelectTextChannel: (channelId: string) => void;
  onJoinVoiceChannel: (channelId: string, channelName: string) => void;
  onLeaveVoiceChannel: () => void;
  onAddChannel: (roomId: string, name: string, kind: ServerChannelKind) => Promise<unknown>;
  onDeleteChannel: (roomId: string, channelId: string) => Promise<void>;
  onDeleteServer: (roomId: string) => Promise<void>;
  onBackToChats: () => void;
}

export function ServerChannelTree({
  server,
  myPeerId,
  selectedChannelId,
  onlinePeerIds,
  activeCallPeers,
  groupCall,
  onSelectTextChannel,
  onJoinVoiceChannel,
  onLeaveVoiceChannel,
  onAddChannel,
  onDeleteChannel,
  onDeleteServer,
  onBackToChats,
}: ServerChannelTreeProps) {
  const { t } = useTranslation();
  const [creatingKind, setCreatingKind] = useState<ServerChannelKind | null>(null);
  const [newChannelName, setNewChannelName] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isOwner = server.ownerId === myPeerId;
  const channels = server.channels || [];
  const textChannels = channels.filter((c) => c.kind === 'text');
  const voiceChannels = channels.filter((c) => c.kind === 'voice');

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(server.inviteLink);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // Ignore clipboard fallback
    }
  };

  const handleCreateChannelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingKind || !newChannelName.trim()) return;
    try {
      await onAddChannel(server.id, newChannelName.trim(), creatingKind);
      setNewChannelName('');
      setCreatingKind(null);
    } catch {
      // Ignore validation error
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-secondary)]">
      {/* Server Header */}
      <div className="px-3.5 py-3 border-b border-[var(--border-color)] flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={onBackToChats}
          className="w-8 h-8 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer"
          title={t('rooms.backToChatsTip')}
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <PeerAvatar name={server.name} avatarDataUrl={server.avatar} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-display font-semibold text-[var(--text-primary)] truncate">
            {server.name}
          </div>
          <div
            className="text-[11px] text-[var(--text-secondary)] truncate"
            title={t('rooms.serverOnline', {
              count: onlinePeerIds.length + 1,
              role: isOwner ? t('rooms.roleOwner') : t('rooms.roleMember'),
            })}
          >
            {t('rooms.serverOnline', {
              count: onlinePeerIds.length + 1,
              role: isOwner ? t('rooms.roleOwner') : t('rooms.roleMember'),
            })}
          </div>
        </div>
        <button
          type="button"
          onClick={handleCopyInvite}
          className="w-8 h-8 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer"
          title={t('rooms.copyInviteTip')}
        >
          {copiedInvite ? (
            <Check className="w-3.5 h-3.5 text-[#22C55E]" />
          ) : (
            <Link2 className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Channels Tree */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
        {/* TEXT CHANNELS */}
        <div className="space-y-1">
          <div className="px-2 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] truncate">
              {t('rooms.textChannelsHeader')}
            </span>
            {isOwner && (
              <button
                type="button"
                onClick={() => {
                  setCreatingKind(creatingKind === 'text' ? null : 'text');
                  setNewChannelName('');
                }}
                className="w-5 h-5 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0"
                title={t('rooms.createTextChannelTip')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {creatingKind === 'text' && (
            <form onSubmit={handleCreateChannelSubmit} className="px-1 py-1 flex gap-1.5">
              <input
                type="text"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value.slice(0, 32))}
                placeholder={t('rooms.channelNameInputPlaceholder')}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-color)]"
                autoFocus
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer shrink-0"
              >
                {t('common.ok')}
              </button>
            </form>
          )}

          {textChannels.map((ch) => {
            const active = selectedChannelId === ch.id;
            return (
              <div
                key={ch.id}
                className={`group flex items-center gap-1 rounded-xl transition-colors ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTextChannel(ch.id)}
                  className="flex-1 min-w-0 px-2.5 py-2 flex items-center gap-2 text-left cursor-pointer"
                >
                  <Hash className="w-4 h-4 shrink-0 text-[var(--text-muted)]" />
                  <span className="text-xs font-medium truncate">{ch.name}</span>
                </button>
                {isOwner && textChannels.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void onDeleteChannel(server.id, ch.id)}
                    className="opacity-0 group-hover:opacity-100 p-1.5 mr-1 rounded-lg text-[var(--text-muted)] hover:text-red-400 transition-opacity cursor-pointer"
                    title={t('rooms.deleteChannelTip')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* VOICE CHANNELS */}
        <div className="space-y-1.5">
          <div className="px-2 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] truncate">
              {t('rooms.voiceChannelsHeader')}
            </span>
            {isOwner && (
              <button
                type="button"
                onClick={() => {
                  setCreatingKind(creatingKind === 'voice' ? null : 'voice');
                  setNewChannelName('');
                }}
                className="w-5 h-5 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0"
                title={t('rooms.createVoiceChannelTip')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {creatingKind === 'voice' && (
            <form onSubmit={handleCreateChannelSubmit} className="px-1 py-1 flex gap-1.5">
              <input
                type="text"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value.slice(0, 32))}
                placeholder={t('rooms.voiceChannelInputPlaceholder')}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-color)]"
                autoFocus
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer shrink-0"
              >
                {t('common.ok')}
              </button>
            </form>
          )}

          {voiceChannels.map((vc) => {
            const isJoinedHere =
              groupCall.active &&
              groupCall.roomId === server.id &&
              groupCall.channelId === vc.id;
            const seatedPeers = activeCallPeers.filter((p) => p.channelId === vc.id);

            return (
              <div key={vc.id} className="space-y-1">
                <div
                  className={`group flex items-center gap-1 rounded-xl border transition-colors ${
                    isJoinedHere
                      ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[var(--text-primary)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/70 hover:text-[var(--text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onJoinVoiceChannel(vc.id, vc.name)}
                    className="flex-1 min-w-0 px-2.5 py-2 flex items-center gap-2 text-left cursor-pointer"
                  >
                    <Volume2
                      className={`w-4 h-4 shrink-0 ${
                        isJoinedHere ? 'text-[#22C55E]' : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <span className="text-xs font-medium truncate">{vc.name}</span>
                    {seatedPeers.length > 0 && (
                      <span className="ml-auto text-[10px] font-mono text-[var(--text-muted)]">
                        {seatedPeers.length}
                      </span>
                    )}
                  </button>

                  {isJoinedHere && (
                    <button
                      type="button"
                      onClick={onLeaveVoiceChannel}
                      className="p-1.5 mr-1 rounded-lg text-red-400 hover:bg-red-500/15 cursor-pointer"
                      title={t('rooms.leaveVoiceTip')}
                    >
                      <PhoneOff className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {isOwner && !isJoinedHere && (
                    <button
                      type="button"
                      onClick={() => void onDeleteChannel(server.id, vc.id)}
                      className="opacity-0 group-hover:opacity-100 p-1.5 mr-1 rounded-lg text-[var(--text-muted)] hover:text-red-400 transition-opacity cursor-pointer"
                      title={t('rooms.deleteVoiceTip')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Live Seated Participants */}
                {seatedPeers.length > 0 && (
                  <div className="pl-6 pr-1 space-y-1">
                    {seatedPeers.map((peer) => {
                      const liveParticipant = isJoinedHere
                        ? groupCall.participants.find((gp) => gp.peerId === peer.peerId)
                        : null;
                      const isSpeaking = Boolean(liveParticipant?.speaking);
                      return (
                        <div
                          key={peer.peerId}
                          className="flex items-center gap-2 px-2 py-1 rounded-lg bg-[var(--bg-primary)]/60"
                        >
                          <div
                            className={`rounded-full p-[1px] ${
                              isSpeaking ? 'ring-2 ring-[#22C55E]' : ''
                            }`}
                          >
                            <PeerAvatar
                              name={peer.name}
                              avatarDataUrl={peer.avatar}
                              size="xs"
                            />
                          </div>
                          <span className="text-[11px] text-[var(--text-primary)] truncate flex-1">
                            {peer.name}
                            {peer.peerId === myPeerId ? t('common.youSuffix') : ''}
                          </span>
                          <div className="flex items-center gap-1 text-[var(--text-muted)]">
                            {!peer.audioEnabled && <MicOff className="w-3 h-3 text-red-400" />}
                            {peer.videoEnabled && <Video className="w-3 h-3 text-[#22C55E]" />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer: Leave / Delete Server */}
      <div className="p-2.5 border-t border-[var(--border-color)] shrink-0">
        {confirmDelete ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setConfirmDelete(false);
                void onDeleteServer(server.id);
              }}
              className="flex-1 min-w-0 py-1.5 px-2 rounded-lg bg-red-500/20 border border-red-500/40 text-xs font-medium text-red-400 cursor-pointer truncate"
              title={t('rooms.confirmLeaveBtn')}
            >
              {t('rooms.confirmLeaveBtn')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-color)] text-xs text-[var(--text-secondary)] cursor-pointer shrink-0"
            >
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="w-full py-1.5 px-2.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] text-xs text-[var(--text-secondary)] hover:text-red-400 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {isOwner ? t('rooms.deleteServerBtn') : t('rooms.leaveServerBtn')}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
