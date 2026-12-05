import {
  ArrowLeft,
  Bell,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Database,
  Globe,
  HelpCircle,
  Info,
  Lock,
  Megaphone,
  Palette,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sliders,
  SquarePen,
  User,
  Users,
  Volume2,
} from 'lucide-react';
import { LOCALE_META } from '../core/localeStore';
import { useTranslation } from '../hooks/useTranslation';
import { formatCallHistoryText } from '../i18n';
import type { GroupCallSnapshot } from '../services/groupCallEngine';
import type {
  ConnectionStatus,
  GroupCallPeerState,
  MainNavSection,
  PeerContact,
  RoomEntity,
  ServerChannelKind,
  SettingsSubSection,
  UserProfile,
} from '../types/messenger';
import { formatTime } from '../utils/format';
import { PeerAvatar } from './PeerAvatar';
import { ServerChannelTree } from './ServerChannelTree';

interface MiddleColumnProps {
  navSection: MainNavSection;
  onBackFromSettings: () => void;
  contacts: PeerContact[];
  ownProfile: UserProfile | null;
  peerProfiles: Record<string, UserProfile>;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  selectedPeerId: string | null;
  connectedPeerId: string | null;
  connectionStatus: ConnectionStatus;
  peerStatuses?: Record<string, ConnectionStatus>;
  onSelectPeer: (peerId: string) => void;
  onOpenOwnProfile: () => void;
  onOpenPeerProfile: (peerId: string) => void;
  onOpenConnect: () => void;
  onOpenMediaSettings: () => void;
  activeSettingsSection: SettingsSubSection;
  onSelectSettingsSection: (sub: SettingsSubSection) => void;
  mobileVisible: boolean;
  // Saved Messages (pinned at top of Chats)
  savedNotesCount: number;
  savedLastPreview?: string;
  savedLastAt?: number;
  isSavedSelected: boolean;
  onSelectSaved: () => void;
  // Rooms: Groups, Channels & Servers
  groupsAndChannels: RoomEntity[];
  servers: RoomEntity[];
  selectedRoomId: string | null;
  onlinePeersByRoom: Record<string, string[]>;
  activeCallPeersByRoom: Record<string, GroupCallPeerState[]>;
  onSelectRoom: (roomId: string) => void;
  onSelectServer: (serverId: string) => void;
  onOpenCreateJoinRoom: () => void;
  // Server Channel Tree props when navSection === 'server'
  activeServer: RoomEntity | null;
  myPeerId: string;
  selectedServerChannelId: string | null;
  groupCall: GroupCallSnapshot;
  onSelectServerTextChannel: (channelId: string) => void;
  onJoinServerVoiceChannel: (channelId: string, channelName: string) => void;
  onLeaveServerVoiceChannel: () => void;
  onAddServerChannel: (roomId: string, name: string, kind: ServerChannelKind) => Promise<unknown>;
  onDeleteServerChannel: (roomId: string, channelId: string) => Promise<void>;
  onDeleteServer: (roomId: string) => Promise<void>;
}

export function MiddleColumn({
  navSection,
  onBackFromSettings,
  contacts,
  ownProfile,
  peerProfiles,
  searchQuery,
  onSearchChange,
  selectedPeerId,
  connectedPeerId,
  connectionStatus,
  peerStatuses,
  onSelectPeer,
  onOpenOwnProfile,
  onOpenPeerProfile,
  onOpenConnect,
  onOpenMediaSettings,
  activeSettingsSection,
  onSelectSettingsSection,
  mobileVisible,
  savedNotesCount,
  savedLastPreview,
  savedLastAt,
  isSavedSelected,
  onSelectSaved,
  groupsAndChannels,
  servers,
  selectedRoomId,
  onlinePeersByRoom,
  activeCallPeersByRoom,
  onSelectRoom,
  onSelectServer,
  onOpenCreateJoinRoom,
  activeServer,
  myPeerId,
  selectedServerChannelId,
  groupCall,
  onSelectServerTextChannel,
  onJoinServerVoiceChannel,
  onLeaveServerVoiceChannel,
  onAddServerChannel,
  onDeleteServerChannel,
  onDeleteServer,
}: MiddleColumnProps) {
  const { t, locale } = useTranslation();

  const nodeStatus =
    connectionStatus === 'connected'
      ? {
          label: t('status.e2eeDirect'),
          dotClass: 'bg-[#22C55E] status-dot-connected',
          textClass: 'text-[#22C55E]',
        }
      : connectionStatus === 'connecting' ||
          connectionStatus === 'gathering' ||
          connectionStatus === 'signaling'
        ? {
            label: t('nav.connectingShort'),
            dotClass: 'bg-[#F59E0B] status-dot-pulse',
            textClass: 'text-[#F59E0B]',
          }
        : {
            label: t('common.offline'),
            dotClass: 'bg-[var(--text-muted)]',
            textClass: 'text-[var(--text-muted)]',
          };

  const PRIMARY_SETTINGS_ITEMS: Array<{
    id: SettingsSubSection;
    label: string;
    icon: typeof User;
    trailingText?: string;
  }> = [
    { id: 'profile', label: t('settings.nav.profile'), icon: User },
    { id: 'media', label: t('settings.nav.media'), icon: Sliders },
    { id: 'notifications', label: t('settings.nav.notifications'), icon: Bell },
    { id: 'privacy', label: t('settings.nav.privacy'), icon: Lock },
    { id: 'storage', label: t('settings.nav.storageMiddle'), icon: Database },
    { id: 'appearance', label: t('settings.nav.appearanceMiddle'), icon: Palette },
    {
      id: 'language',
      label: t('settings.nav.language'),
      icon: Globe,
      trailingText: LOCALE_META[locale].nativeName,
    },
  ];

  const SECONDARY_SETTINGS_ITEMS: Array<{
    id: SettingsSubSection;
    label: string;
    icon: typeof HelpCircle;
  }> = [
    { id: 'help', label: t('settings.nav.help'), icon: HelpCircle },
    { id: 'about', label: t('settings.nav.aboutMiddle'), icon: Info },
  ];

  const q = searchQuery.trim().toLowerCase();

  const filteredContacts = contacts.filter((c) => {
    if (!q) return true;
    const cleanQ = q.startsWith('@') ? q.slice(1) : q;
    const cached = peerProfiles[c.id];
    const displayName = cached?.nickname || c.name;
    const username = cached?.username || c.username || '';
    const bio = cached?.bio || c.bio || '';
    return (
      displayName.toLowerCase().includes(q) ||
      (username && username.toLowerCase().includes(cleanQ)) ||
      bio.toLowerCase().includes(q) ||
      c.fingerprint.toLowerCase().includes(q) ||
      (c.lastMessagePreview || '').toLowerCase().includes(q)
    );
  });

  const filteredRooms = groupsAndChannels.filter((r) => {
    if (!q) return true;
    return (
      r.name.toLowerCase().includes(q) ||
      (r.description || '').toLowerCase().includes(q) ||
      (r.lastMessagePreview || '').toLowerCase().includes(q)
    );
  });

  return (
    <aside
      className={`${
        mobileVisible ? 'flex' : 'hidden md:flex'
      } w-full md:w-[296px] lg:w-[316px] shrink-0 flex-col bg-[var(--bg-primary)] border-r border-[var(--border-color)] pb-14 md:pb-0`}
    >
      {navSection === 'server' && activeServer ? (
        <ServerChannelTree
          server={activeServer}
          myPeerId={myPeerId}
          selectedChannelId={selectedServerChannelId}
          onlinePeerIds={onlinePeersByRoom[activeServer.id] || []}
          activeCallPeers={activeCallPeersByRoom[activeServer.id] || []}
          groupCall={groupCall}
          onSelectTextChannel={onSelectServerTextChannel}
          onJoinVoiceChannel={onJoinServerVoiceChannel}
          onLeaveVoiceChannel={onLeaveServerVoiceChannel}
          onAddChannel={onAddServerChannel}
          onDeleteChannel={onDeleteServerChannel}
          onDeleteServer={onDeleteServer}
          onBackToChats={onBackFromSettings}
        />
      ) : navSection === 'settings' ? (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="h-16 px-4 flex items-center gap-3 border-b border-[var(--border-color)] shrink-0">
            <button
              type="button"
              onClick={onBackFromSettings}
              className="btn-tactile h-9 w-9 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center shrink-0"
              aria-label={t('middle.backToChats')}
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <h2 className="font-display text-base font-semibold text-[var(--text-primary)] truncate">
              {t('settings.title')}
            </h2>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-1">
            {PRIMARY_SETTINGS_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeSettingsSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSettingsSection(item.id)}
                  className={`btn-tactile w-full h-11 px-3 rounded-xl flex items-center gap-3 text-sm font-medium ${
                    isActive
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" />
                  <span className="truncate">{item.label}</span>
                  {item.trailingText && (
                    <span className="ml-auto flex items-center gap-1 text-xs text-[var(--text-muted)]">
                      <span>{item.trailingText}</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  )}
                </button>
              );
            })}

            <div className="my-2.5 border-t border-[var(--border-color)]" />

            {SECONDARY_SETTINGS_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeSettingsSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSettingsSection(item.id)}
                  className={`btn-tactile w-full h-11 px-3 rounded-xl flex items-center gap-3 text-sm font-medium ${
                    isActive
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="md:hidden h-14 px-4 flex items-center justify-between border-b border-[var(--border-color)] shrink-0">
            <div className="flex items-center gap-2.5">
              <span className="font-display font-semibold text-sm tracking-[0.28em] text-[var(--text-primary)]">
                VOID
              </span>
              <span aria-hidden="true" className="text-[var(--text-muted)] text-xs">
                ·
              </span>
              <span className="text-xs text-[var(--text-secondary)]">
                {navSection === 'chats' ? t('nav.chats') : t('nav.contacts')}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {ownProfile && (
                <button
                  type="button"
                  onClick={onOpenOwnProfile}
                  className="btn-tactile h-11 w-11 rounded-xl inline-flex items-center justify-center shrink-0"
                  aria-label={t('nav.myProfile')}
                  title={t('nav.editProfileTooltip', { name: ownProfile.nickname })}
                >
                  <PeerAvatar
                    name={ownProfile.nickname}
                    avatarDataUrl={ownProfile.avatar}
                    size="sm"
                  />
                </button>
              )}
              <button
                type="button"
                onClick={onOpenMediaSettings}
                className="btn-tactile h-11 w-11 -mr-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
                aria-label={t('middle.audioVideoSettings')}
                title={t('middle.audioVideoSettings')}
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Mobile Server Quick-Switcher Strip */}
          {navSection === 'chats' && servers.length > 0 && (
            <div className="md:hidden px-3 py-2 border-b border-[var(--border-color)] flex items-center gap-2 overflow-x-auto shrink-0">
              {servers.map((srv) => {
                const liveVoice = (activeCallPeersByRoom[srv.id] || []).length;
                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => onSelectServer(srv.id)}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] shrink-0 text-xs text-[var(--text-primary)]"
                  >
                    <PeerAvatar name={srv.name} avatarDataUrl={srv.avatar} size="xs" />
                    <span className="max-w-[96px] truncate">{srv.name}</span>
                    {liveVoice > 0 && (
                      <span className="w-2 h-2 rounded-full bg-[#22C55E] shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Search + Actions */}
          <div className="p-3.5 flex items-center gap-1.5 border-b border-[var(--border-color)] shrink-0">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t('middle.searchPlaceholder')}
                className="w-full h-10 pl-10 pr-3.5 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>
            <button
              type="button"
              onClick={onOpenCreateJoinRoom}
              className="btn-tactile h-10 w-10 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
              title={t('nav.createRoom')}
              aria-label={t('nav.createRoomAria')}
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onOpenConnect}
              className="btn-tactile h-10 w-10 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
              title={t('middle.newP2PTitle')}
              aria-label={t('nav.newP2P')}
            >
              <SquarePen className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
            {/* Pinned Saved Messages at the very top of Chats */}
            {navSection === 'chats' && (!q || t('middle.savedSearchKeywords').includes(q)) && (
              <button
                type="button"
                onClick={onSelectSaved}
                className={`btn-tactile w-full text-left px-3 py-2.5 rounded-xl flex items-center gap-3 min-h-[64px] cursor-pointer mb-1 ${
                  isSavedSelected
                    ? 'bg-[var(--bg-elevated)]'
                    : 'hover:bg-[var(--bg-secondary)]'
                }`}
              >
                <div className="w-11 h-11 rounded-full shrink-0 border border-[var(--border-color)] bg-[var(--accent-color)] text-[var(--accent-fg)] flex items-center justify-center">
                  <Bookmark className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                      {t('middle.savedTitle')}
                    </span>
                    {savedLastAt ? (
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                        {formatTime(savedLastAt, locale)}
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0">
                        {t('common.local')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <span className="text-xs text-[var(--text-secondary)] truncate">
                      {savedLastPreview || t('middle.savedSubtitle')}
                    </span>
                    {savedNotesCount > 0 && (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-secondary)] text-[10px] font-mono flex items-center justify-center shrink-0">
                        {savedNotesCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            )}

            {/* Groups & Broadcast Channels in Chats list */}
            {navSection === 'chats' &&
              filteredRooms.map((room) => {
                const isSelected = selectedRoomId === room.id;
                const onlineCount = (onlinePeersByRoom[room.id] || []).length;
                const activeCallCount = (activeCallPeersByRoom[room.id] || []).length;

                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => onSelectRoom(room.id)}
                    className={`btn-tactile w-full text-left px-3 py-2.5 rounded-xl flex items-center gap-3 min-h-[64px] cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--bg-elevated)]'
                        : 'hover:bg-[var(--bg-secondary)]'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <PeerAvatar name={room.name} avatarDataUrl={room.avatar} size="md" />
                      <span className="w-5 h-5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center justify-center absolute -bottom-0.5 -right-0.5">
                        {room.type === 'channel' ? (
                          <Megaphone className="w-2.5 h-2.5 text-[var(--text-secondary)]" />
                        ) : (
                          <Users className="w-2.5 h-2.5 text-[var(--text-secondary)]" />
                        )}
                      </span>
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-[var(--text-primary)] truncate">
                          {room.name}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                          {formatTime(room.lastMessageAt || room.createdAt, locale)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <span className="text-xs text-[var(--text-secondary)] truncate">
                          {room.lastMessagePreview ||
                            (room.type === 'channel'
                              ? t('middle.channelSubtitle')
                              : onlineCount > 0
                                ? t('middle.groupOnline', { count: onlineCount + 1 })
                                : t('middle.groupSync'))}
                        </span>
                        {activeCallCount > 0 && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#22C55E]/15 text-[#22C55E] text-[10px] font-mono font-semibold shrink-0">
                            <Volume2 className="w-3 h-3" />
                            {activeCallCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}

            {/* 1-to-1 P2P Contacts */}
            {filteredContacts.length === 0 && (navSection !== 'chats' || filteredRooms.length === 0) ? (
              <div className="px-4 py-10 text-center space-y-3">
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  {contacts.length === 0
                    ? navSection === 'chats'
                      ? t('middle.emptyChats')
                      : t('middle.emptyContacts')
                    : t('middle.emptySearch')}
                </p>
                {contacts.length === 0 && (
                  <div className="flex items-center justify-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={onOpenConnect}
                      className="btn-tactile h-9 px-3.5 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 whitespace-nowrap"
                    >
                      {t('middle.btnP2P')}
                    </button>
                    <button
                      type="button"
                      onClick={onOpenCreateJoinRoom}
                      className="btn-tactile h-9 px-3.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--bg-elevated)] whitespace-nowrap"
                    >
                      {t('middle.btnGroupServer')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              filteredContacts.map((contact) => {
                const isSelected = contact.id === selectedPeerId;
                const isOnline =
                  peerStatuses?.[contact.id] === 'connected' ||
                  (connectedPeerId === contact.id && connectionStatus === 'connected');
                const displayTime = contact.lastMessageAt || contact.lastSeen;
                const cached = peerProfiles[contact.id];
                const displayName = cached?.nickname || contact.name;
                const displayAvatar = cached ? cached.avatar : contact.avatarDataUrl;
                const displayBio = cached?.bio ?? contact.bio ?? '';

                return (
                  <div
                    key={contact.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectPeer(contact.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectPeer(contact.id);
                      }
                    }}
                    className={`btn-tactile w-full text-left px-3 py-2.5 rounded-xl flex items-center gap-3 min-h-[64px] cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--bg-elevated)]'
                        : 'hover:bg-[var(--bg-secondary)]'
                    }`}
                  >
                      <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenPeerProfile(contact.id);
                      }}
                      className="relative shrink-0 rounded-full hover:ring-2 hover:ring-[var(--accent-color)]/60 transition-shadow cursor-pointer"
                      title={t('middle.openProfileOf', { name: displayName })}
                      aria-label={t('middle.openProfileOf', { name: displayName })}
                    >
                      <PeerAvatar
                        name={displayName}
                        avatarDataUrl={displayAvatar}
                        size="md"
                      />
                      {isOnline && (
                        <span
                          className="w-2.5 h-2.5 rounded-full bg-[#22C55E] status-dot-connected ring-2 ring-[var(--bg-primary)] absolute bottom-0 right-0"
                          title={t('middle.directE2eeTooltip')}
                        />
                      )}
                    </button>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {navSection === 'contacts' ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenPeerProfile(contact.id);
                              }}
                              className="text-sm font-medium text-[var(--text-primary)] hover:underline truncate text-left cursor-pointer"
                              title={t('middle.openProfileOf', { name: displayName })}
                            >
                              {displayName}
                            </button>
                          ) : (
                            <span className="text-sm font-medium text-[var(--text-primary)] truncate">
                              {displayName}
                            </span>
                          )}
                          {contact.safetyVerified && (
                            <ShieldCheck
                              className="w-3.5 h-3.5 text-[#22C55E] shrink-0"
                              aria-label={t('middle.keyVerified')}
                            />
                          )}
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                          {formatTime(displayTime, locale)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        {navSection === 'contacts' ? (
                          <span className="text-xs text-[var(--text-muted)] truncate">
                            {displayBio ? (
                              displayBio
                            ) : (
                              <span className="font-mono">{contact.fingerprint}</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-xs text-[var(--text-secondary)] truncate">
                            {(contact.lastSystemEvent
                              ? formatCallHistoryText(contact.lastSystemEvent.meta, locale)
                              : contact.lastMessagePreview) ||
                              (isOnline
                                ? t('middle.directE2eeShort')
                                : t('middle.offlineClickToChat'))}
                          </span>
                        )}

                        {navSection === 'chats' && contact.unreadCount > 0 && (
                          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] text-[11px] font-semibold font-mono tabular-nums flex items-center justify-center shrink-0">
                            {contact.unreadCount > 99 ? '99+' : contact.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Tablet Own Profile + Status Footer (visible when NavRail is icon-only on md) */}
          {ownProfile && (
            <div className="hidden md:flex lg:hidden p-2.5 border-t border-[var(--border-color)] items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenOwnProfile}
                className="btn-tactile flex-1 min-w-0 p-1.5 rounded-xl hover:bg-[var(--bg-secondary)] flex items-center gap-2.5 text-left transition-colors"
                title={t('nav.editProfileTooltip', { name: ownProfile.nickname })}
                aria-label={t('nav.myProfile')}
              >
                <div className="relative shrink-0">
                  <PeerAvatar
                    name={ownProfile.nickname}
                    avatarDataUrl={ownProfile.avatar}
                    size="sm"
                  />
                  <span
                    className={`w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-primary)] absolute -bottom-0.5 -right-0.5 ${nodeStatus.dotClass}`}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--text-primary)] truncate leading-tight">
                    {ownProfile.nickname}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5 leading-tight font-mono">
                    {ownProfile.username
                      ? `@${ownProfile.username}`
                      : ownProfile.bio.trim() || t('nav.myProfile')}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={onOpenConnect}
                className="btn-tactile h-9 px-2.5 rounded-xl hover:bg-[var(--bg-secondary)] flex items-center gap-1.5 shrink-0"
                title={t('nav.nodeStatusTooltip', { status: nodeStatus.label })}
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${nodeStatus.dotClass}`} />
                <span className={`text-xs font-medium truncate max-w-[92px] ${nodeStatus.textClass}`}>
                  {nodeStatus.label}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              </button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
