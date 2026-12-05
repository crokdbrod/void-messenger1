import {
  ArrowLeft,
  BookmarkCheck,
  BookmarkPlus,
  CheckCheck,
  Clock,
  Download,
  FileText,
  Info,
  Lock,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Phone,
  PhoneOff,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Video,
  Volume2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CallOverlay } from './components/CallOverlay';
import { CallStage, GroupCallAudioRack, GroupCallStage } from './components/CallStage';
import { ConnectModal } from './components/ConnectModal';
import { CreateJoinRoomModal } from './components/CreateJoinRoomModal';
import { MediaSettingsModal } from './components/MediaSettingsModal';
import { MiddleColumn } from './components/MiddleColumn';
import { NavRail } from './components/NavRail';
import { PeerAvatar } from './components/PeerAvatar';
import { PeerSecurityDrawer } from './components/PeerSecurityDrawer';
import { ProfileEditorModal } from './components/ProfileEditorModal';
import { RoomChatView } from './components/RoomChatView';
import { SavedMessagesView } from './components/SavedMessagesView';
import { SettingsPanel } from './components/SettingsPanel';
import { UserProfileCard, type ProfilePresenceStatus } from './components/UserProfileCard';
import { generateLocalIdentity } from './core/crypto';
import { getLocale } from './core/localeStore';
import {
  clearPersistentNostrIdentity,
  getOrCreatePersistentNostrIdentity,
} from './core/nostrSignaling';
import { IDLE_ICE_DIAGNOSTICS, p2pManager } from './core/p2pManager';
import { showSystemNotification } from './core/sound';
import {
  clearAllLocalData,
  DEFAULT_NETWORK_SETTINGS,
  deleteContact,
  exportLocalBackup,
  getQueuedMessagesForPeer,
  loadContacts,
  loadIdentity,
  loadMessagesForPeer,
  loadSettings,
  saveContact,
  saveIdentity,
  saveMessage,
  saveSettings,
  updateMessageDelivery,
} from './core/storage';
import { saveFileLocally } from './core/tauriBridge';
import {
  applyThemeToDocument,
  DEFAULT_THEME_STATE,
  deriveElevatedFromSecondary,
  initThemeFromStorage,
  saveThemeState,
  type CustomThemeColors,
  type ThemePreset,
  type ThemeState,
} from './core/themeStore';
import { useCallState } from './hooks/useCallState';
import { useGroupCall } from './hooks/useGroupCall';
import { useRooms } from './hooks/useRooms';
import { useSavedMessages } from './hooks/useSavedMessages';
import { useSidebarLayout } from './hooks/useSidebarLayout';
import { useTranslation } from './hooks/useTranslation';
import { useUserProfile } from './hooks/useUserProfile';
import { formatSystemChatMessage, translate } from './i18n';
import { callSignaling, type CallHistoryEntry } from './services/callSignaling';
import { mediaManager, type MediaPreferences } from './services/mediaManager';
import { soundEffects } from './services/soundEffects';
import type {
  ChatMessage,
  ConnectionStatus,
  FileAttachmentMeta,
  IceDiagnostics,
  LocalIdentity,
  MainNavSection,
  NetworkSettings,
  PeerContact,
  PeerLiveStats,
  RelayStatus,
  RoomEntity,
  SettingsSubSection,
  UserProfile,
} from './types/messenger';
import {
  formatBytes,
  formatConnectionLabel,
  formatDeliveryLabel,
  formatNatRoute,
  formatTime,
} from './utils/format';

export default function App() {
  const { t, locale } = useTranslation();
  const [booting, setBooting] = useState(true);
  const [identity, setIdentity] = useState<LocalIdentity | null>(null);
  const [settings, setSettings] = useState<NetworkSettings>(DEFAULT_NETWORK_SETTINGS);
  const [themeState, setThemeState] = useState<ThemeState>(() => {
    try {
      return initThemeFromStorage();
    } catch {
      return DEFAULT_THEME_STATE;
    }
  });
  const [contacts, setContacts] = useState<PeerContact[]>([]);

  // VOID Navigation State
  const [navSection, setNavSection] = useState<MainNavSection>('chats');
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<SettingsSubSection>('profile');
  const [mobileSettingsDetailOpen, setMobileSettingsDetailOpen] = useState(false);
  const { isSidebarCollapsed, allowSidebarOverflow, toggleSidebar } = useSidebarLayout();

  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [savedOpen, setSavedOpen] = useState(false);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [selectedServerChannelId, setSelectedServerChannelId] = useState<string | null>(null);
  const [createJoinModalOpen, setCreateJoinModalOpen] = useState(false);
  const [forwardedMsgIds, setForwardedMsgIds] = useState<Record<string, boolean>>({});
  const [inspectedRoomProfile, setInspectedRoomProfile] = useState<UserProfile | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [messagesByPeer, setMessagesByPeer] = useState<Record<string, ChatMessage[]>>({});
  const [composerText, setComposerText] = useState('');
  const [draggingFile, setDraggingFile] = useState(false);

  // Active P2P connection state (supports multiple simultaneous background sessions)
  const [connectedPeerId, setConnectedPeerId] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [peerStatuses, setPeerStatuses] = useState<Record<string, ConnectionStatus>>({});
  const [connectionHint, setConnectionHint] = useState<string | null>(null);
  const [iceDiagnostics, setIceDiagnostics] = useState<IceDiagnostics>(IDLE_ICE_DIAGNOSTICS);
  const [liveStats, setLiveStats] = useState<PeerLiveStats | null>(null);

  // Modals & Drawers
  const [connectOpen, setConnectOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const [viewedProfilePeerId, setViewedProfilePeerId] = useState<string | null>(null);

  // Signaling UI state
  const [nostrActiveRoom, setNostrActiveRoom] = useState<string | null>(null);
  const [nostrStatusText, setNostrStatusText] = useState<string | null>(null);
  const [nostrError, setNostrError] = useState<string | null>(null);
  const [relayStatuses, setRelayStatuses] = useState<RelayStatus[]>([]);
  const [manualOfferCode, setManualOfferCode] = useState('');
  const [manualAnswerCode, setManualAnswerCode] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Media streams & audio output routing
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [audioOutputId, setAudioOutputId] = useState<string>(
    () => mediaManager.getPreferences().audioOutputId
  );

  // Lightweight UI refs (actual RTCPeerConnection & Nostr live in p2pManager singleton)
  const activePeerRef = useRef<string | null>(null);
  const selectedPeerIdRef = useRef<string | null>(null);
  const navSectionRef = useRef<MainNavSection>('chats');
  const settingsRef = useRef<NetworkSettings>(DEFAULT_NETWORK_SETTINGS);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const blobStoreRef = useRef<Map<string, Blob>>(new Map());

  useEffect(() => {
    selectedPeerIdRef.current = selectedPeerId;
    p2pManager.setFocusedPeer(selectedPeerId);
  }, [selectedPeerId]);

  useEffect(() => {
    navSectionRef.current = navSection;
  }, [navSection]);

  useEffect(() => {
    settingsRef.current = settings;
    soundEffects.setEnabled(settings.soundEnabled);
  }, [settings]);

  // Unlock WebView2 / Android WebView autoplay & load custom IndexedDB sounds
  useEffect(() => {
    soundEffects.initAutoplayUnlock();
    void soundEffects.hydrate();
  }, []);

  // Keep CallStage audio sink synced with mediaManager preferences
  useEffect(() => {
    return mediaManager.subscribePreferences((prefs) => {
      setAudioOutputId(prefs.audioOutputId);
    });
  }, []);

  // Boot from IndexedDB: immediately restore identity & all saved contacts (even when offline)
  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const nostrId = getOrCreatePersistentNostrIdentity();
        let id = await loadIdentity();
        if (!id) {
          const defaultAlias = navigator.userAgent.toLowerCase().includes('android')
            ? 'VOID Android'
            : translate('common.defaultUser');
          id = {
            ...(await generateLocalIdentity(defaultAlias)),
            nostrPubkey: nostrId.pubkey,
          };
          await saveIdentity(id);
        } else if (!id.nostrPubkey) {
          id = { ...id, nostrPubkey: nostrId.pubkey };
          await saveIdentity(id);
        }
        const [loadedSettings, loadedContacts] = await Promise.all([
          loadSettings(),
          loadContacts(),
        ]);

        if (!active) return;
        setIdentity(id);
        setSettings({
          ...loadedSettings,
          language: getLocale(),
        });
        setContacts(loadedContacts);
      } finally {
        if (active) setBooting(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  // Load persisted messages when switching peer
  useEffect(() => {
    if (!selectedPeerId) return;
    let cancelled = false;
    void loadMessagesForPeer(selectedPeerId).then((msgs) => {
      if (!cancelled) {
        setMessagesByPeer((prev) => ({ ...prev, [selectedPeerId]: msgs }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedPeerId]);

  const activeMessages = useMemo(
    () => (selectedPeerId ? messagesByPeer[selectedPeerId] || [] : []),
    [messagesByPeer, selectedPeerId]
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length]);

  const totalUnread = useMemo(
    () => contacts.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
    [contacts]
  );

  const updateContactMeta = useCallback(
    async (peerId: string, patch: Partial<PeerContact>, incrementUnread = false) => {
      const list = await loadContacts();
      const target = list.find((c) => c.id === peerId);
      if (!target) return;
      const updated: PeerContact = {
        ...target,
        ...patch,
        nostrPubkey: patch.nostrPubkey !== undefined ? patch.nostrPubkey : target.nostrPubkey,
        username: patch.username !== undefined ? patch.username : target.username,
        roomCode: patch.roomCode !== undefined ? patch.roomCode : target.roomCode,
        safetyNumber: patch.safetyNumber !== undefined ? patch.safetyNumber : target.safetyNumber,
        autoReconnect:
          patch.autoReconnect !== undefined ? patch.autoReconnect : target.autoReconnect,
        unreadCount: incrementUnread
          ? (target.unreadCount || 0) + 1
          : patch.unreadCount !== undefined
          ? patch.unreadCount
          : target.unreadCount || 0,
      };
      await saveContact(updated);
      setContacts(await loadContacts());
    },
    []
  );

  const appendMessage = useCallback(async (msg: ChatMessage, persist = true) => {
    if (persist) {
      await saveMessage(msg);
    }
    setMessagesByPeer((prev) => {
      const list = prev[msg.peerId] || [];
      if (list.some((m) => m.id === msg.id)) {
        return {
          ...prev,
          [msg.peerId]: list.map((m) => (m.id === msg.id ? msg : m)),
        };
      }
      return { ...prev, [msg.peerId]: [...list, msg] };
    });
  }, []);

  const flushOutboxForPeer = useCallback(async (peerId: string) => {
    const session = p2pManager.getActiveSession(peerId);
    if (!session || !session.isReadyForE2EE()) return;

    const queued = await getQueuedMessagesForPeer(peerId);
    if (queued.length === 0) return;

    for (const msg of queued) {
      try {
        await session.sendEncryptedText(msg.id, msg.text, msg.timestamp);
        await updateMessageDelivery(msg.id, 'sent');
        setMessagesByPeer((prev) => ({
          ...prev,
          [peerId]: (prev[peerId] || []).map((m) =>
            m.id === msg.id ? { ...m, deliveryState: 'sent' } : m
          ),
        }));
      } catch {
        break;
      }
    }
  }, []);

  const handleCallHistoryEvent = useCallback(
    async (entry: CallHistoryEntry) => {
      const now = Date.now();
      const callMeta = {
        direction: entry.direction,
        callType: entry.callType,
        reason: entry.reason,
        durationSec: entry.durationSec,
      };
      await appendMessage(
        {
          id: `call-${now}-${Math.random().toString(36).slice(2, 7)}`,
          peerId: entry.peerId,
          direction: entry.direction === 'outgoing' ? 'out' : 'in',
          kind: 'system',
          text: entry.text,
          systemEvent: { kind: 'call', meta: callMeta },
          timestamp: now,
          deliveryState: 'delivered',
          e2ee: true,
        },
        true
      );
      await updateContactMeta(entry.peerId, {
        lastMessagePreview: entry.text,
        lastSystemEvent: { kind: 'call', meta: callMeta },
        lastMessageAt: now,
      });
    },
    [appendMessage, updateContactMeta]
  );

  const persistIdentityPatch = useCallback(
    async (patch: {
      alias: string;
      username?: string;
      nostrPubkey?: string;
      bio: string;
      avatarDataUrl: string | null;
    }) => {
      if (!identity) return;
      const updated: LocalIdentity = {
        ...identity,
        alias: patch.alias,
        username: patch.username !== undefined ? patch.username || undefined : identity.username,
        nostrPubkey: patch.nostrPubkey || identity.nostrPubkey,
        bio: patch.bio,
        avatarDataUrl: patch.avatarDataUrl,
      };
      await saveIdentity(updated);
      setIdentity(updated);
      p2pManager.updateLocalIdentity(updated);
    },
    [identity]
  );

  const {
    ownProfile,
    peerProfiles,
    getPeerProfile,
    saveOwnProfile,
    applyIncomingPeerProfile,
    compressAvatar,
    removePeerProfile,
    clearProfiles,
  } = useUserProfile({
    identity,
    contacts,
    nostrRelays: settings.nostrRelays,
    onPersistIdentity: persistIdentityPatch,
  });

  // Start direct Nostr inbox (#p: myPubkey, #t: void-direct-p2p) once local identity is ready
  useEffect(() => {
    if (booting || !identity) return;
    p2pManager.startDirectInbox(identity, settings);
  }, [booting, identity, settings]);

  // Synchronize all saved contacts (autoReconnect !== false) with background Nostr auto-reconnect.
  // PairAutoReconnectEngine strictly waits for at least one Nostr relay WebSocket to open
  // before dispatching initial offers / presence pings.
  useEffect(() => {
    if (booting || !identity) return;
    void p2pManager.syncBackgroundContacts(contacts, identity, settings);
  }, [booting, identity, settings, contacts]);

  useEffect(() => {
    return () => {
      p2pManager.stopBackgroundAutoReconnect();
      p2pManager.stopDirectInbox();
    };
  }, []);

  const savedMessages = useSavedMessages();
  const roomsApi = useRooms({ identity, ownProfile, settings });
  const groupCallApi = useGroupCall(identity, ownProfile);

  const {
    lifecycle: callLifecycle,
    callStageState: callState,
    startOutgoingCall,
    cancelOutgoingCall,
    acceptIncomingCall,
    rejectIncomingCall,
    endActiveCall,
    toggleAudio: handleToggleAudio,
    toggleVideo: handleToggleVideo,
    toggleScreen: handleToggleScreen,
    dismissEndedBanner,
  } = useCallState({
    identity,
    contacts,
    desktopNotifications: settings.desktopNotifications,
    onHistoryEvent: (entry) => {
      void handleCallHistoryEvent(entry);
    },
  });

  // Bind UI callbacks to isolated singleton p2pManager (never tears down RTCPeerConnection on remount)
  useEffect(() => {
    p2pManager.bindListeners({
      onPeerStatusesChange: (statuses) => {
        setPeerStatuses(statuses);
        const connectedIds = Object.entries(statuses)
          .filter(([, st]) => st === 'connected')
          .map(([pid]) => pid);
        const focused = selectedPeerIdRef.current;
        if (focused && statuses[focused] === 'connected') {
          setConnectedPeerId(focused);
          setConnectionStatus('connected');
        } else if (connectedIds.length > 0) {
          setConnectedPeerId(connectedIds[0]);
          setConnectionStatus('connected');
        }
      },
      onStatusChange: (status, detail, cbPeerId) => {
        const focused = selectedPeerIdRef.current;
        if (!cbPeerId || cbPeerId === focused) {
          setConnectionStatus(status);
          if (detail) setConnectionHint(detail);
        }
        if (status === 'disconnected' || status === 'failed') {
          const activeCallPeer = callSignaling.getState().peerId;
          if (!cbPeerId || activeCallPeer === cbPeerId) {
            callSignaling.handleConnectionDropped();
            setLocalStream(null);
            setRemoteStream(null);
          }
          const remainingConnected = p2pManager.getConnectedPeerIds();
          if (remainingConnected.length > 0) {
            const nextConnected =
              focused && remainingConnected.includes(focused)
                ? focused
                : remainingConnected[0];
            setConnectedPeerId(nextConnected);
            setConnectionStatus('connected');
          } else if (!cbPeerId || activePeerRef.current === cbPeerId) {
            setConnectedPeerId(null);
            setConnectionStatus(status);
          }
        }
      },
      onIceDiagnostics: (diag, cbPeerId) => {
        if (!cbPeerId || !selectedPeerIdRef.current || selectedPeerIdRef.current === cbPeerId) {
          setIceDiagnostics(diag);
        }
      },
      onHandshakeComplete: async (info) => {
        const peerId = info.fingerprint;
        const isSilentBg = Boolean(info.isAutoReconnect);

        if (!isSilentBg || !activePeerRef.current || selectedPeerIdRef.current === peerId) {
          activePeerRef.current = peerId;
          setConnectedPeerId(peerId);
        }

        if (!isSilentBg) {
          setSelectedPeerId(peerId);
          setNavSection('chats');
          setConnectionStatus('connected');
          setConnectionHint(null);
          setConnectOpen(false);
          setManualOfferCode('');
          setManualAnswerCode('');
          setManualError(null);
        } else if (!selectedPeerIdRef.current || selectedPeerIdRef.current === peerId) {
          setConnectionStatus('connected');
          setConnectionHint(null);
        }

        const existingList = await loadContacts();
        const prevContact = existingList.find((c) => c.id === peerId);
        const seeded = applyIncomingPeerProfile(
          {
            id: peerId,
            nickname: info.alias,
            username: prevContact?.username,
            nostrPubkey: info.nostrPubkey ?? prevContact?.nostrPubkey,
            bio: info.bio ?? prevContact?.bio ?? '',
            avatar:
              info.avatarDataUrl !== undefined
                ? info.avatarDataUrl
                : prevContact?.avatarDataUrl ?? null,
            updatedAt: 1,
          },
          peerId
        );
        const resolvedPeer = seeded.profile;
        const updatedContact: PeerContact = {
          id: peerId,
          name: resolvedPeer?.nickname || info.alias,
          username: resolvedPeer?.username || prevContact?.username,
          nostrPubkey: info.nostrPubkey || resolvedPeer?.nostrPubkey || prevContact?.nostrPubkey,
          pairSecret: info.pairSecret || prevContact?.pairSecret,
          bio: resolvedPeer?.bio ?? info.bio ?? prevContact?.bio ?? '',
          avatarDataUrl:
            resolvedPeer !== null
              ? resolvedPeer.avatar
              : info.avatarDataUrl !== undefined
              ? info.avatarDataUrl
              : prevContact?.avatarDataUrl ?? null,
          fingerprint: info.fingerprint,
          ecdhPublicJwk: info.ecdhPublicJwk,
          safetyNumber: info.safetyNumber,
          safetyVerified:
            prevContact?.safetyNumber === info.safetyNumber ? prevContact.safetyVerified : false,
          roomCode: info.roomCode || prevContact?.roomCode,
          autoReconnect: true,
          lastMessagePreview: prevContact?.lastMessagePreview,
          lastSystemEvent: prevContact?.lastSystemEvent ?? null,
          lastMessageAt: prevContact?.lastMessageAt,
          unreadCount: prevContact?.unreadCount || 0,
          createdAt: prevContact?.createdAt || Date.now(),
          lastSeen: Date.now(),
        };
        if (!isSilentBg) {
          updatedContact.unreadCount = 0;
        }
        await saveContact(updatedContact);
        setContacts(await loadContacts());

        const history = await loadMessagesForPeer(peerId);
        setMessagesByPeer((prev) => ({ ...prev, [peerId]: history }));

        await appendMessage(
          {
            id: `sys-${Date.now()}`,
            peerId,
            direction: 'in',
            kind: 'system',
            text: translate('chat.e2eeEstablished', { safetyNumber: info.safetyNumber }),
            systemEvent: { kind: 'e2ee_established', safetyNumber: info.safetyNumber },
            timestamp: Date.now(),
            deliveryState: 'delivered',
            e2ee: true,
          },
          false
        );

        await flushOutboxForPeer(peerId);
      },
      onProfileSync: async (profile, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current || profile.id;
        if (!peerId) return;
        const { profile: resolved } = applyIncomingPeerProfile(
          { ...profile, id: peerId },
          peerId
        );
        const effective = resolved || profile;
        const list = await loadContacts();
        const existing = list.find((c) => c.id === peerId);
        if (!existing) return;

        const nextContact: PeerContact = {
          ...existing,
          name: effective.nickname || existing.name,
          username: effective.username ?? profile.username ?? existing.username,
          nostrPubkey: effective.nostrPubkey || profile.nostrPubkey || existing.nostrPubkey,
          bio: effective.bio ?? existing.bio,
          avatarDataUrl:
            effective.avatar !== undefined ? effective.avatar : existing.avatarDataUrl,
          roomCode: existing.roomCode,
          safetyNumber: existing.safetyNumber,
          autoReconnect: true,
          lastSeen: Date.now(),
        };
        await saveContact(nextContact);
        setContacts(await loadContacts());
      },
      onPeerProfileUpdate: async (profile, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        if (!peerId) return;
        const list = await loadContacts();
        const existing = list.find((c) => c.id === peerId);
        const { profile: resolved } = applyIncomingPeerProfile(
          {
            id: peerId,
            nickname: profile.alias || existing?.name || translate('common.peer'),
            username: existing?.username,
            nostrPubkey: existing?.nostrPubkey,
            bio: profile.bio ?? existing?.bio ?? '',
            avatar: profile.avatarDataUrl ?? existing?.avatarDataUrl ?? null,
            updatedAt: Date.now(),
          },
          peerId
        );
        if (existing) {
          const nextContact: PeerContact = {
            ...existing,
            name: resolved?.nickname || profile.alias || existing.name,
            username: resolved?.username || existing.username,
            nostrPubkey: resolved?.nostrPubkey || existing.nostrPubkey,
            bio: resolved?.bio ?? profile.bio ?? existing.bio,
            avatarDataUrl:
              resolved !== null
                ? resolved.avatar
                : profile.avatarDataUrl !== undefined
                ? profile.avatarDataUrl
                : existing.avatarDataUrl,
            roomCode: existing.roomCode,
            safetyNumber: existing.safetyNumber,
            autoReconnect: true,
            lastSeen: Date.now(),
          };
          await saveContact(nextContact);
          setContacts(await loadContacts());
        }
      },
      onChatMessage: async ({ id, text, timestamp }, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        if (!peerId) return;
        await appendMessage({
          id,
          peerId,
          direction: 'in',
          kind: 'text',
          text,
          timestamp,
          deliveryState: 'delivered',
          e2ee: true,
        });

        const isViewingPeer =
          selectedPeerIdRef.current === peerId && navSectionRef.current === 'chats';
        await updateContactMeta(
          peerId,
          {
            lastMessagePreview: text,
            lastSystemEvent: null,
            lastMessageAt: timestamp,
            lastSeen: timestamp,
          },
          !isViewingPeer
        );

        if (settingsRef.current.soundEnabled) {
          void soundEffects.play('message');
        }
        if (settingsRef.current.desktopNotifications) {
          showSystemNotification(translate('calls.newMessageNotify'), text.slice(0, 80));
        }
      },
      onMessageAck: async (messageId, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        await updateMessageDelivery(messageId, 'delivered');
        if (!peerId) return;
        setMessagesByPeer((prev) => ({
          ...prev,
          [peerId]: (prev[peerId] || []).map((m) =>
            m.id === messageId ? { ...m, deliveryState: 'delivered' } : m
          ),
        }));
      },
      onFileIncomingMeta: async (messageId, meta, timestamp, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        if (!peerId) return;
        await appendMessage({
          id: messageId,
          peerId,
          direction: 'in',
          kind: 'file',
          text: meta.name,
          file: meta,
          timestamp,
          deliveryState: 'delivered',
          e2ee: true,
        });

        const isViewingPeer =
          selectedPeerIdRef.current === peerId && navSectionRef.current === 'chats';
        await updateContactMeta(
          peerId,
          {
            lastMessagePreview: translate('common.filePrefix', { name: meta.name }),
            lastSystemEvent: null,
            lastMessageAt: timestamp,
            lastSeen: timestamp,
          },
          !isViewingPeer
        );

        if (settingsRef.current.soundEnabled) {
          void soundEffects.play('message');
        }
      },
      onFileProgress: (fileId, receivedChunks, progress, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        if (!peerId) return;
        setMessagesByPeer((prev) => ({
          ...prev,
          [peerId]: (prev[peerId] || []).map((m) =>
            m.file?.fileId === fileId
              ? {
                  ...m,
                  file: { ...m.file, receivedChunks, progress, status: 'transferring' },
                }
              : m
          ),
        }));
      },
      onFileComplete: (fileId, blob, blobUrl, verified, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        if (!peerId) return;
        // Store Blob directly without fetch(blobUrl) for strict WebView2 CSP compatibility
        blobStoreRef.current.set(fileId, blob);
        setMessagesByPeer((prev) => ({
          ...prev,
          [peerId]: (prev[peerId] || []).map((m) =>
            m.file?.fileId === fileId
              ? {
                  ...m,
                  file: {
                    ...m.file,
                    progress: 100,
                    status: verified ? 'verified' : 'error',
                    blobUrl,
                  },
                }
              : m
          ),
        }));
      },
      onRemoteStream: (stream) => {
        setRemoteStream(stream);
        callSignaling.notifyRemoteStream(stream);
      },
      onLocalStream: (stream) => {
        setLocalStream(stream);
      },
      onCallSignal: (signal, cbPeerId) => {
        const peerId = cbPeerId || activePeerRef.current;
        if (!peerId) return;
        void callSignaling.handleIncomingSignal(signal, peerId);
      },
      onMediaNegotiated: () => {
        callSignaling.notifyMediaNegotiated();
      },
      onCallEndedByPeer: () => {
        setRemoteStream(null);
        setLocalStream(null);
      },
      onStats: (stats, cbPeerId) => {
        if (!cbPeerId || !selectedPeerIdRef.current || selectedPeerIdRef.current === cbPeerId) {
          setLiveStats(stats);
        }
      },
      onNostrUpdate: (update) => {
        setNostrActiveRoom(update.activeRoom);
        if (update.statusText !== null || update.activeRoom === null) {
          setNostrStatusText(update.statusText);
        }
        if (update.error !== null || update.activeRoom === null) {
          setNostrError(update.error);
        }
        setRelayStatuses(update.relays);
      },
    });
  }, [appendMessage, applyIncomingPeerProfile, flushOutboxForPeer, updateContactMeta]);

  const handleResetAllSignaling = useCallback(() => {
    p2pManager.resetPendingSignaling(false);
    setManualOfferCode('');
    setManualAnswerCode('');
    setManualError(null);
    setNostrError(null);
    setManualBusy(false);
  }, []);

  // Manual signaling handlers delegated to singleton p2pManager
  const handleGenerateManualOffer = async () => {
    if (!identity) return;
    setManualError(null);
    setManualOfferCode('');
    setManualAnswerCode('');
    setManualBusy(true);
    try {
      const code = await p2pManager.createManualOffer(identity, settingsRef.current);
      setManualOfferCode(code);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : translate('connect.offerGenError'));
    } finally {
      setManualBusy(false);
    }
  };

  const handleAcceptManualOffer = async (offerCode: string) => {
    if (!identity) return;
    setManualError(null);
    setManualAnswerCode('');
    setManualBusy(true);
    try {
      const answerCode = await p2pManager.acceptManualOffer(
        offerCode,
        identity,
        settingsRef.current
      );
      setManualAnswerCode(answerCode);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : translate('connect.offerParseError'));
    } finally {
      setManualBusy(false);
    }
  };

  const handleApplyManualAnswer = async (answerCode: string) => {
    setManualError(null);
    setManualBusy(true);
    try {
      await p2pManager.applyManualAnswer(answerCode);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : translate('connect.answerApplyError'));
    } finally {
      setManualBusy(false);
    }
  };

  // Nostr room signaling delegated to singleton p2pManager
  const handleStartNostrRoom = (roomCode: string) => {
    if (!identity) return;
    setNostrError(null);
    void p2pManager.startNostrRoom(roomCode, identity, settingsRef.current).catch((err) => {
      setNostrError(err instanceof Error ? err.message : translate('connect.nostrStartError'));
    });
  };

  // Direct pubkey / npub P2P connection (resolved from @username lookup)
  const handleConnectByPubkey = async (pubkeyOrNpub: string, targetLabel?: string) => {
    if (!identity) return;
    setNostrError(null);
    await p2pManager.connectByNostrPubkey(
      pubkeyOrNpub,
      identity,
      settingsRef.current,
      targetLabel
    );
  };

  const handleSelectPeer = useCallback(
    (peerId: string) => {
      setSelectedPeerId(peerId);
      setSavedOpen(false);
      setSelectedRoomId(null);
      setNavSection('chats');
      p2pManager.setFocusedPeer(peerId);
      void updateContactMeta(peerId, { unreadCount: 0 });
    },
    [updateContactMeta]
  );

  const handleSelectSaved = useCallback(() => {
    setSavedOpen(true);
    setSelectedPeerId(null);
    setSelectedRoomId(null);
    setNavSection('chats');
  }, []);

  const handleSelectRoom = useCallback((roomId: string) => {
    setSelectedRoomId(roomId);
    setSelectedPeerId(null);
    setSavedOpen(false);
    setNavSection('chats');
  }, []);

  const handleSelectServer = useCallback(
    (serverId: string) => {
      const srv = roomsApi.servers.find((s) => s.id === serverId) || null;
      const firstText = srv?.channels?.find((c) => c.kind === 'text')?.id || null;
      setSelectedServerId(serverId);
      setSelectedServerChannelId(firstText);
      setSelectedRoomId(serverId);
      setSelectedPeerId(null);
      setSavedOpen(false);
      setNavSection('server');
    },
    [roomsApi.servers]
  );

  const handleOpenRoomFromModal = useCallback((room: RoomEntity) => {
    if (room.type === 'server') {
      const firstText = room.channels?.find((c) => c.kind === 'text')?.id || null;
      setSelectedServerId(room.id);
      setSelectedServerChannelId(firstText);
      setSelectedRoomId(room.id);
      setSelectedPeerId(null);
      setSavedOpen(false);
      setNavSection('server');
      return;
    }
    setSelectedRoomId(room.id);
    setSelectedPeerId(null);
    setSavedOpen(false);
    setNavSection('chats');
  }, []);

  // Send text message (online E2EE or offline Outbox queue)
  const handleSendMessage = async () => {
    const text = composerText.trim();
    if (!text || !selectedPeerId) return;
    setComposerText('');

    const msgId = crypto.randomUUID();
    const timestamp = Date.now();
    const activeSession = p2pManager.getActiveSession(selectedPeerId);
    const isPeerLive =
      (peerStatuses[selectedPeerId] === 'connected' ||
        (connectedPeerId === selectedPeerId && connectionStatus === 'connected')) &&
      activeSession?.isReadyForE2EE();

    if (isPeerLive && activeSession) {
      const msg: ChatMessage = {
        id: msgId,
        peerId: selectedPeerId,
        direction: 'out',
        kind: 'text',
        text,
        timestamp,
        deliveryState: 'sent',
        e2ee: true,
      };
      await appendMessage(msg);
      await updateContactMeta(selectedPeerId, {
        lastMessagePreview: translate('common.youPrefix', { text }),
        lastSystemEvent: null,
        lastMessageAt: timestamp,
      });
      try {
        await activeSession.sendEncryptedText(msgId, text, timestamp);
      } catch {
        await updateMessageDelivery(msgId, 'queued');
        setMessagesByPeer((prev) => ({
          ...prev,
          [selectedPeerId]: (prev[selectedPeerId] || []).map((m) =>
            m.id === msgId ? { ...m, deliveryState: 'queued' } : m
          ),
        }));
      }
    } else {
      const queuedMsg: ChatMessage = {
        id: msgId,
        peerId: selectedPeerId,
        direction: 'out',
        kind: 'text',
        text,
        timestamp,
        deliveryState: 'queued',
        e2ee: true,
      };
      await appendMessage(queuedMsg);
      await updateContactMeta(selectedPeerId, {
        lastMessagePreview: translate('common.queuePrefix', { text }),
        lastSystemEvent: null,
        lastMessageAt: timestamp,
      });
    }
  };

  // Send encrypted file over DataChannel
  const handleSendFile = async (file: File) => {
    if (!selectedPeerId) return;
    const activeSession = p2pManager.getActiveSession(selectedPeerId);
    const isPeerLive =
      (peerStatuses[selectedPeerId] === 'connected' ||
        (connectedPeerId === selectedPeerId && connectionStatus === 'connected')) &&
      activeSession?.isReadyForE2EE();

    if (!isPeerLive || !activeSession) {
      await appendMessage(
        {
          id: `sys-file-${Date.now()}`,
          peerId: selectedPeerId,
          direction: 'out',
          kind: 'system',
          text: translate('chat.directFileRequired'),
          timestamp: Date.now(),
          deliveryState: 'failed',
          e2ee: false,
        },
        false
      );
      return;
    }

    const messageId = crypto.randomUUID();
    const initialMeta: FileAttachmentMeta = {
      fileId: messageId,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      sha256: '',
      totalChunks: Math.max(1, Math.ceil(file.size / 16384)),
      receivedChunks: 0,
      progress: 0,
      status: 'transferring',
    };

    await appendMessage(
      {
        id: messageId,
        peerId: selectedPeerId,
        direction: 'out',
        kind: 'file',
        text: file.name,
        file: initialMeta,
        timestamp: Date.now(),
        deliveryState: 'sent',
        e2ee: true,
      },
      false
    );

    try {
      const doneMeta = await activeSession.sendEncryptedFile(
        messageId,
        file,
        (progress, sentChunks, totalChunks) => {
          setMessagesByPeer((prev) => ({
            ...prev,
            [selectedPeerId]: (prev[selectedPeerId] || []).map((m) =>
              m.id === messageId && m.file
                ? {
                    ...m,
                    file: {
                      ...m.file,
                      progress,
                      receivedChunks: sentChunks,
                      totalChunks,
                      status: 'transferring',
                    },
                  }
                : m
            ),
          }));
        }
      );

      blobStoreRef.current.set(doneMeta.fileId, file);
      const now = Date.now();
      await appendMessage({
        id: messageId,
        peerId: selectedPeerId,
        direction: 'out',
        kind: 'file',
        text: file.name,
        file: doneMeta,
        timestamp: now,
        deliveryState: 'delivered',
        e2ee: true,
      });
      await updateContactMeta(selectedPeerId, {
        lastMessagePreview: translate('common.youFilePrefix', { name: file.name }),
        lastSystemEvent: null,
        lastMessageAt: now,
      });
    } catch (err) {
      setMessagesByPeer((prev) => ({
        ...prev,
        [selectedPeerId]: (prev[selectedPeerId] || []).map((m) =>
          m.id === messageId && m.file
            ? { ...m, deliveryState: 'failed', file: { ...m.file, status: 'error' } }
            : m
        ),
      }));
      await appendMessage(
        {
          id: `sys-err-${Date.now()}`,
          peerId: selectedPeerId,
          direction: 'out',
          kind: 'system',
          text: err instanceof Error ? err.message : translate('chat.fileTransferError'),
          timestamp: Date.now(),
          deliveryState: 'failed',
          e2ee: false,
        },
        false
      );
    }
  };

  const handleEndCall = () => {
    endActiveCall();
    setLocalStream(null);
    setRemoteStream(null);
  };

  // Seamless hot-switching of microphone / camera during active 1-to-1 or group call
  const handleHotSwitchAudio = useCallback(
    async (prefs: MediaPreferences) => {
      if (groupCallApi.groupCall.active) {
        await groupCallApi.hotSwitchGroupAudio();
      }
      const activeSession = p2pManager.getActiveSession(selectedPeerIdRef.current);
      if (!activeSession) return;
      await activeSession.switchAudioInput(prefs);
    },
    [groupCallApi]
  );

  const handleHotSwitchVideo = useCallback(
    async (prefs: MediaPreferences) => {
      if (groupCallApi.groupCall.active) {
        await groupCallApi.hotSwitchGroupVideo();
      }
      const activeSession = p2pManager.getActiveSession(selectedPeerIdRef.current);
      if (!activeSession) return;
      await activeSession.switchVideoInput(prefs);
    },
    [groupCallApi]
  );

  const handleSelectThemePreset = useCallback((preset: ThemePreset) => {
    const next: ThemeState = {
      presetId: preset.id,
      colors: { ...preset.colors },
    };
    setThemeState(next);
    try {
      applyThemeToDocument(next);
      saveThemeState(next);
    } catch {
      // Ignore DOM/storage error
    }
  }, []);

  const handleUpdateCustomColor = useCallback(
    (key: keyof CustomThemeColors, value: string) => {
      setThemeState((prev) => {
        const nextColors: CustomThemeColors = {
          ...prev.colors,
          [key]: value,
        };
        if (key === 'bgSecondary' || key === 'bgPrimary') {
          nextColors.bgElevated = deriveElevatedFromSecondary(
            nextColors.bgSecondary,
            nextColors.bgPrimary
          );
        }
        const next: ThemeState = {
          presetId: 'custom',
          colors: nextColors,
        };
        try {
          applyThemeToDocument(next);
          saveThemeState(next);
        } catch {
          // Ignore DOM/storage error
        }
        return next;
      });
    },
    []
  );

  const handleResetTheme = useCallback(() => {
    const next: ThemeState = {
      presetId: DEFAULT_THEME_STATE.presetId,
      colors: { ...DEFAULT_THEME_STATE.colors },
    };
    setThemeState(next);
    try {
      applyThemeToDocument(next);
      saveThemeState(next);
    } catch {
      // Ignore DOM/storage error
    }
  }, []);

  const handleOpenAppearanceSettings = useCallback(() => {
    setNavSection('settings');
    setActiveSettingsSection('appearance');
    setMobileSettingsDetailOpen(true);
  }, []);

  const handleSaveSettings = async (next: NetworkSettings) => {
    setSettings(next);
    await saveSettings(next);
  };

  const handleUpdateProfile = async (patch: {
    alias: string;
    username?: string;
    bio: string;
    avatarDataUrl: string | null;
  }) => {
    await saveOwnProfile({
      nickname: patch.alias,
      username: patch.username,
      bio: patch.bio,
      avatar: patch.avatarDataUrl,
    });
  };

  const selectedContact = useMemo(
    () => contacts.find((c) => c.id === selectedPeerId) || null,
    [contacts, selectedPeerId]
  );

  const selectedPeerProfile = useMemo(
    () => (selectedContact ? getPeerProfile(selectedContact.id, selectedContact) : null),
    [selectedContact, getPeerProfile]
  );

  const effectiveConnectedPeerId = useMemo(() => {
    if (selectedPeerId && peerStatuses[selectedPeerId] === 'connected') {
      return selectedPeerId;
    }
    const firstConnected = Object.entries(peerStatuses).find(([, st]) => st === 'connected')?.[0];
    return firstConnected || connectedPeerId;
  }, [selectedPeerId, peerStatuses, connectedPeerId]);

  const effectiveConnectionStatus: ConnectionStatus = useMemo(() => {
    if (effectiveConnectedPeerId && peerStatuses[effectiveConnectedPeerId] === 'connected') {
      return 'connected';
    }
    return connectionStatus;
  }, [effectiveConnectedPeerId, peerStatuses, connectionStatus]);

  const activeConnectedContact = useMemo(
    () => contacts.find((c) => c.id === effectiveConnectedPeerId) || null,
    [contacts, effectiveConnectedPeerId]
  );

  const isViewingOwnProfile = viewedProfilePeerId === 'own';

  const viewedProfileContact = useMemo(
    () =>
      viewedProfilePeerId && !isViewingOwnProfile
        ? contacts.find((c) => c.id === viewedProfilePeerId) || null
        : null,
    [contacts, viewedProfilePeerId, isViewingOwnProfile]
  );

  const viewedProfileData = useMemo(
    () =>
      isViewingOwnProfile
        ? ownProfile
        : viewedProfilePeerId
        ? getPeerProfile(viewedProfilePeerId, viewedProfileContact)
        : null,
    [isViewingOwnProfile, ownProfile, viewedProfilePeerId, viewedProfileContact, getPeerProfile]
  );

  const getPresenceForPeer = useCallback(
    (peerId: string | null): ProfilePresenceStatus => {
      if (!peerId) return 'offline';
      const st =
        peerStatuses[peerId] ||
        (connectedPeerId === peerId ? connectionStatus : 'idle');
      if (st === 'connected') return 'e2ee';
      if (st === 'connecting' || st === 'gathering' || st === 'signaling') {
        return 'connecting';
      }
      return 'offline';
    },
    [peerStatuses, connectedPeerId, connectionStatus]
  );

  const ownPresenceStatus: ProfilePresenceStatus =
    effectiveConnectionStatus === 'connected'
      ? 'e2ee'
      : nostrActiveRoom ||
        effectiveConnectionStatus === 'connecting' ||
        effectiveConnectionStatus === 'gathering' ||
        effectiveConnectionStatus === 'signaling'
      ? 'connecting'
      : 'online';

  const selectedPeerStatus: ConnectionStatus = selectedPeerId
    ? peerStatuses[selectedPeerId] ||
      (connectedPeerId === selectedPeerId ? connectionStatus : 'idle')
    : 'idle';

  const selectedRoom = useMemo(
    () => (selectedRoomId ? roomsApi.rooms.find((r) => r.id === selectedRoomId) || null : null),
    [roomsApi.rooms, selectedRoomId]
  );

  const activeServer = useMemo(
    () =>
      selectedServerId ? roomsApi.servers.find((s) => s.id === selectedServerId) || null : null,
    [roomsApi.servers, selectedServerId]
  );

  const lastSavedNote = savedMessages.notes[savedMessages.notes.length - 1];
  const savedLastPreview = lastSavedNote
    ? lastSavedNote.text ||
      (lastSavedNote.attachment
        ? translate('common.attachmentPrefix', { name: lastSavedNote.attachment.name })
        : undefined)
    : undefined;

  const isShowingMobileDetail =
    (navSection !== 'settings' && (Boolean(selectedContact) || savedOpen || Boolean(selectedRoom))) ||
    (navSection === 'settings' && mobileSettingsDetailOpen);

  const isSelectedPeerSearching =
    selectedPeerStatus === 'connecting' ||
    selectedPeerStatus === 'gathering' ||
    selectedPeerStatus === 'signaling';

  if (booting || !identity) {
    return (
      <div className="h-full w-full bg-[var(--bg-primary)] flex flex-col items-center justify-center gap-3">
        <div className="font-display text-xl font-semibold tracking-[0.35em] text-[var(--text-primary)]">
          VOID
        </div>
        <div className="text-xs font-mono text-[var(--text-muted)]">
          {t('chat.booting')}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-hidden">
      {/* Combined Desktop Collapsible Left Area: NavRail + MiddleColumn */}
      <div
        className={`contents md:block md:h-full md:shrink-0 md:transition-[width,opacity] md:duration-200 md:ease-[cubic-bezier(0.16,1,0.3,1)] ${
          isSidebarCollapsed
            ? 'md:w-0 md:opacity-0 md:pointer-events-none md:overflow-hidden'
            : `md:w-[372px] lg:w-[474px] md:opacity-100 ${
                allowSidebarOverflow ? 'md:overflow-visible' : 'md:overflow-hidden'
              }`
        }`}
      >
        <div className="contents md:flex md:h-full md:w-[372px] lg:w-[474px]">
          {/* Column 1: VOID Left Navigation Rail (Desktop) + Adaptive Bottom Bar (Android) */}
          <NavRail
            activeSection={navSection}
            onSelectSection={(sec) => {
              setNavSection(sec);
              if (sec === 'settings') {
                setMobileSettingsDetailOpen(false);
              }
            }}
            totalUnread={totalUnread}
            themeState={themeState}
            onSelectPreset={handleSelectThemePreset}
            onOpenAppearanceSettings={handleOpenAppearanceSettings}
            connectionStatus={effectiveConnectionStatus}
            nostrActive={Boolean(nostrActiveRoom)}
            onOpenConnect={() => setConnectOpen(true)}
            ownProfile={ownProfile}
            onOpenProfileEditor={() => setViewedProfilePeerId('own')}
            servers={roomsApi.servers}
            selectedServerId={selectedServerId}
            activeCallPeersByRoom={roomsApi.activeCallPeersByRoom}
            onSelectServer={handleSelectServer}
            onOpenCreateJoinRoom={() => setCreateJoinModalOpen(true)}
            hideMobileBar={isShowingMobileDetail}
          />

          {/* Column 2: Middle List Column (Chats / Contacts / Server Channels / Settings) */}
          <MiddleColumn
            navSection={navSection}
            onBackFromSettings={() => {
              setNavSection('chats');
              setMobileSettingsDetailOpen(false);
            }}
            contacts={contacts}
            ownProfile={ownProfile}
            peerProfiles={peerProfiles}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            selectedPeerId={selectedPeerId}
            connectedPeerId={effectiveConnectedPeerId}
            connectionStatus={effectiveConnectionStatus}
            peerStatuses={peerStatuses}
            onSelectPeer={handleSelectPeer}
            onOpenOwnProfile={() => setViewedProfilePeerId('own')}
            onOpenPeerProfile={(peerId) => setViewedProfilePeerId(peerId)}
            onOpenConnect={() => setConnectOpen(true)}
            onOpenMediaSettings={() => setMediaModalOpen(true)}
            activeSettingsSection={activeSettingsSection}
            onSelectSettingsSection={(sub) => {
              setActiveSettingsSection(sub);
              setMobileSettingsDetailOpen(true);
            }}
            mobileVisible={!isShowingMobileDetail}
            savedNotesCount={savedMessages.notes.length}
            savedLastPreview={savedLastPreview}
            savedLastAt={lastSavedNote?.createdAt}
            isSavedSelected={savedOpen}
            onSelectSaved={handleSelectSaved}
            groupsAndChannels={roomsApi.groupsAndChannels}
            servers={roomsApi.servers}
            selectedRoomId={selectedRoomId}
            onlinePeersByRoom={roomsApi.onlinePeersByRoom}
            activeCallPeersByRoom={roomsApi.activeCallPeersByRoom}
            onSelectRoom={handleSelectRoom}
            onSelectServer={handleSelectServer}
            onOpenCreateJoinRoom={() => setCreateJoinModalOpen(true)}
            activeServer={activeServer}
            myPeerId={identity.fingerprint}
            selectedServerChannelId={selectedServerChannelId}
            groupCall={groupCallApi.groupCall}
            onSelectServerTextChannel={(channelId) => {
              setSelectedServerChannelId(channelId);
              if (activeServer) {
                setSelectedRoomId(activeServer.id);
                setSelectedPeerId(null);
                setSavedOpen(false);
              }
            }}
            onJoinServerVoiceChannel={(channelId, channelName) => {
              if (!activeServer) return;
              setSelectedRoomId(activeServer.id);
              setSelectedPeerId(null);
              setSavedOpen(false);
              void groupCallApi.joinGroupCall({
                roomId: activeServer.id,
                roomName: activeServer.name,
                channelId,
                channelName,
                audio: true,
                video: false,
              });
            }}
            onLeaveServerVoiceChannel={() => void groupCallApi.leaveGroupCall()}
            onAddServerChannel={roomsApi.addServerChannel}
            onDeleteServerChannel={roomsApi.deleteServerChannel}
            onDeleteServer={async (roomId) => {
              if (groupCallApi.groupCall.roomId === roomId) {
                await groupCallApi.leaveGroupCall();
              }
              await roomsApi.deleteRoom(roomId);
              if (selectedServerId === roomId) setSelectedServerId(null);
              if (selectedRoomId === roomId) setSelectedRoomId(null);
              setNavSection('chats');
            }}
          />
        </div>
      </div>

      {/* Headless per-peer <audio> rack so active group/voice calls never cut off when switching chats */}
      <GroupCallAudioRack groupCall={groupCallApi.groupCall} audioOutputId={audioOutputId} />

      {/* Column 3: Right Main Viewport */}
      <main
        className={`${
          isShowingMobileDetail ? 'flex' : 'hidden md:flex'
        } flex-1 flex-col min-w-0 bg-[var(--bg-primary)] relative`}
        onDragOver={(e) => {
          if (navSection !== 'settings' && selectedContact) {
            e.preventDefault();
            setDraggingFile(true);
          }
        }}
        onDragLeave={() => setDraggingFile(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDraggingFile(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped && navSection !== 'settings') {
            void handleSendFile(dropped);
          }
        }}
      >
        {/* Persistent mini bar when in a group/voice call while browsing another view */}
        {groupCallApi.groupCall.active &&
          (!selectedRoom || selectedRoom.id !== groupCallApi.groupCall.roomId) && (
            <div className="px-4 py-2 border-b border-[#22C55E]/30 bg-[#22C55E]/10 flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const target = roomsApi.rooms.find(
                    (r) => r.id === groupCallApi.groupCall.roomId
                  );
                  if (target) handleOpenRoomFromModal(target);
                }}
                className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
              >
                <span className="w-2 h-2 rounded-full bg-[#22C55E] animate-pulse shrink-0" />
                <Volume2 className="w-4 h-4 text-[#22C55E] shrink-0" />
                <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                  {t('rooms.returnToCallBar', {
                    title: groupCallApi.groupCall.channelName
                      ? `${groupCallApi.groupCall.roomName} · ${groupCallApi.groupCall.channelName}`
                      : groupCallApi.groupCall.roomName,
                    count: groupCallApi.groupCall.participants.length,
                  })}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void groupCallApi.leaveGroupCall()}
                className="px-2.5 py-1 rounded-lg bg-[#DC2626] text-white text-xs font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                {t('rooms.leaveCallBar')}
              </button>
            </div>
          )}

        <AnimatePresence mode="wait">
          {navSection === 'settings' ? (
            <motion.div
              key="viewport-settings"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 flex flex-col min-w-0 overflow-hidden"
            >
              <SettingsPanel
                section={activeSettingsSection}
                onCloseDesktop={() => setNavSection('chats')}
                onBackMobile={() => setMobileSettingsDetailOpen(false)}
                identity={identity}
                activePeer={activeConnectedContact}
                settings={settings}
                themeState={themeState}
                onSelectThemePreset={handleSelectThemePreset}
                onUpdateCustomColor={handleUpdateCustomColor}
                onResetTheme={handleResetTheme}
                onUpdateProfile={handleUpdateProfile}
                onSaveSettings={handleSaveSettings}
                onExportBackup={async () => {
                  const json = await exportLocalBackup();
                  const blob = new Blob([json], { type: 'application/json' });
                  await saveFileLocally(blob, `void-backup-${Date.now()}.json`);
                }}
                onClearAllData={async () => {
                  await groupCallApi.leaveGroupCall();
                  p2pManager.stopBackgroundAutoReconnect();
                  p2pManager.stopDirectInbox();
                  p2pManager.disconnectAll();
                  clearPersistentNostrIdentity();
                  await Promise.all([
                    clearAllLocalData(),
                    savedMessages.clearAllSaved(),
                    roomsApi.clearAllRooms(),
                  ]);
                  clearProfiles();
                  const freshNostr = getOrCreatePersistentNostrIdentity();
                  const fresh: LocalIdentity = {
                    ...(await generateLocalIdentity(translate('common.defaultUser'))),
                    nostrPubkey: freshNostr.pubkey,
                  };
                  await saveIdentity(fresh);
                  setIdentity(fresh);
                  setSettings({
                    ...DEFAULT_NETWORK_SETTINGS,
                    language: getLocale(),
                  });
                  setContacts([]);
                  setMessagesByPeer({});
                  setPeerStatuses({});
                  setSelectedPeerId(null);
                  setSelectedRoomId(null);
                  setSelectedServerId(null);
                  setSavedOpen(false);
                  setConnectedPeerId(null);
                  setConnectionStatus('idle');
                }}
                callState={callState}
                localStream={localStream}
                onHotSwitchAudio={handleHotSwitchAudio}
                onHotSwitchVideo={handleHotSwitchVideo}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={toggleSidebar}
              />
            </motion.div>
          ) : savedOpen ? (
            <motion.div
              key="viewport-saved"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 flex flex-col min-w-0 overflow-hidden"
            >
              <SavedMessagesView
                saved={savedMessages}
                audioOutputId={audioOutputId}
                compactMessages={settings.compactMessages}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={toggleSidebar}
                onBackMobile={() => setSavedOpen(false)}
              />
            </motion.div>
          ) : selectedRoom ? (
            <motion.div
              key={`viewport-room-${selectedRoom.id}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 flex flex-col min-w-0 overflow-hidden"
            >
              <RoomChatView
                room={selectedRoom}
                activeChannelId={selectedServerChannelId}
                myPeerId={identity.fingerprint}
                messages={roomsApi.messagesByRoom[selectedRoom.id] || []}
                onlinePeerIds={roomsApi.onlinePeersByRoom[selectedRoom.id] || []}
                activeCallPeers={roomsApi.activeCallPeersByRoom[selectedRoom.id] || []}
                groupCall={groupCallApi.groupCall}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={toggleSidebar}
                onMobileBack={() => setSelectedRoomId(null)}
                onSendMessage={roomsApi.sendRoomMessage}
                onToggleReaction={roomsApi.toggleReaction}
                onForwardToSaved={savedMessages.forwardToSaved}
                onStartOrJoinCall={(opts) => void groupCallApi.joinGroupCall(opts)}
                onDeleteRoom={async (roomId) => {
                  if (groupCallApi.groupCall.roomId === roomId) {
                    await groupCallApi.leaveGroupCall();
                  }
                  await roomsApi.deleteRoom(roomId);
                  setSelectedRoomId(null);
                }}
                onInspectProfile={(prof) => setInspectedRoomProfile(prof)}
                callStageSlot={
                  groupCallApi.groupCall.active &&
                  groupCallApi.groupCall.roomId === selectedRoom.id ? (
                    <GroupCallStage
                      groupCall={groupCallApi.groupCall}
                      onToggleAudio={() => void groupCallApi.toggleGroupAudio()}
                      onToggleVideo={() => void groupCallApi.toggleGroupVideo()}
                      onToggleScreen={() => void groupCallApi.toggleGroupScreen()}
                      onOpenMediaSettings={() => setMediaModalOpen(true)}
                      onLeaveCall={() => void groupCallApi.leaveGroupCall()}
                      onSetPeerVolume={groupCallApi.setGroupPeerVolume}
                      onTogglePeerLocalMute={groupCallApi.toggleGroupPeerLocalMute}
                      onResetPeerAudio={groupCallApi.resetGroupPeerAudio}
                    />
                  ) : null
                }
              />
            </motion.div>
          ) : !selectedContact ? (
            <motion.div
              key="viewport-empty"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none relative"
            >
              <button
                type="button"
                onClick={toggleSidebar}
                className="btn-tactile hidden md:inline-flex absolute top-4 left-4 h-10 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] items-center gap-2"
                title={
                  isSidebarCollapsed ? t('chat.expandSidebarTip') : t('chat.collapseSidebarTip')
                }
                aria-label={
                  isSidebarCollapsed ? t('chat.expandSidebarAria') : t('chat.collapseSidebarAria')
                }
                aria-expanded={!isSidebarCollapsed}
              >
                {isSidebarCollapsed ? (
                  <>
                    <PanelLeftOpen className="w-4 h-4 shrink-0" />
                    <span>{t('common.menu')}</span>
                  </>
                ) : (
                  <PanelLeftClose className="w-4 h-4 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setMediaModalOpen(true)}
                className="btn-tactile absolute top-4 right-4 h-10 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-2"
                title={t('chat.mediaSettingsTip')}
                aria-label={t('chat.mediaSettingsLabel')}
              >
                <Settings className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">{t('chat.mediaSettingsLabel')}</span>
              </button>

              <div className="space-y-3 max-w-sm">
                <div className="font-display text-3xl font-semibold tracking-[0.35em] text-[var(--text-primary)] pl-[0.35em]">
                  VOID
                </div>
                <p className="text-sm text-[var(--text-muted)]">
                  {t('chat.selectPrompt')}
                </p>
                {contacts.length === 0 && (
                  <div className="pt-4">
                    <button
                      type="button"
                      onClick={() => setConnectOpen(true)}
                      className="btn-tactile h-11 px-5 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4 shrink-0" />
                      <span>{t('chat.newP2PBtn')}</span>
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={`viewport-chat-${selectedContact.id}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 flex flex-col min-w-0 overflow-hidden"
            >
              <header className="h-16 px-4 sm:px-6 flex items-center justify-between gap-4 border-b border-[var(--border-color)] bg-[var(--bg-primary)] shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedPeerId(null)}
                    className="btn-tactile md:hidden h-10 w-10 -ml-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
                    aria-label={t('chat.backToChatsAria')}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    className="btn-tactile hidden md:inline-flex h-10 w-10 -ml-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] items-center justify-center shrink-0"
                    title={
                      isSidebarCollapsed
                        ? t('chat.expandSidebarTip')
                        : t('chat.collapseSidebarTip')
                    }
                    aria-label={
                      isSidebarCollapsed
                        ? t('chat.expandSidebarAria')
                        : t('chat.collapseSidebarAria')
                    }
                    aria-expanded={!isSidebarCollapsed}
                  >
                    {isSidebarCollapsed ? (
                      <PanelLeftOpen className="w-4 h-4" />
                    ) : (
                      <PanelLeftClose className="w-4 h-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewedProfilePeerId(selectedContact.id)}
                    className="flex items-center gap-3 min-w-0 py-1 px-1.5 -ml-1.5 rounded-xl hover:bg-[var(--bg-secondary)] transition-colors text-left cursor-pointer"
                    title={t('chat.openPeerProfileTip')}
                    aria-label={t('middle.openProfileOf', {
                      name: selectedPeerProfile?.nickname || selectedContact.name,
                    })}
                  >
                    <PeerAvatar
                      name={selectedPeerProfile?.nickname || selectedContact.name}
                      avatarDataUrl={
                        selectedPeerProfile
                          ? selectedPeerProfile.avatar
                          : selectedContact.avatarDataUrl
                      }
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                          {selectedPeerProfile?.nickname || selectedContact.name}
                        </h2>
                        {selectedContact.safetyVerified && (
                          <ShieldCheck
                            className="w-3.5 h-3.5 text-[#22C55E] shrink-0"
                            aria-label={t('chat.keyConfirmedAria')}
                          />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] truncate">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            selectedPeerStatus === 'connected'
                              ? 'bg-[#22C55E] text-[#22C55E] status-dot-connected'
                              : isSelectedPeerSearching
                              ? 'bg-[#F59E0B] text-[#F59E0B] status-dot-searching'
                              : selectedPeerStatus === 'failed'
                              ? 'bg-[#EF4444]'
                              : 'bg-[var(--text-muted)]'
                          }`}
                        />
                        <span
                          className={
                            selectedPeerStatus === 'connected'
                              ? 'text-[#22C55E]'
                              : isSelectedPeerSearching
                              ? 'text-[#F59E0B]'
                              : selectedPeerStatus === 'failed'
                              ? 'text-[#EF4444]'
                              : 'text-[var(--text-muted)]'
                          }
                        >
                          {formatConnectionLabel(selectedPeerStatus, locale)}
                        </span>
                        {selectedPeerStatus === 'connected' && liveStats && (
                          <>
                            <span aria-hidden="true" className="opacity-35">
                              ·
                            </span>
                            <span className="truncate">
                              {formatNatRoute(liveStats.routeType, locale)}
                            </span>
                            {liveStats.rttMs !== null && (
                              <>
                                <span aria-hidden="true" className="opacity-35">
                                  ·
                                </span>
                                <span className="font-mono tabular-nums">
                                  {t('common.ms', { value: liveStats.rttMs })}
                                </span>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {selectedPeerStatus !== 'connected' ? (
                    <button
                      type="button"
                      onClick={() => {
                      if (
                        identity &&
                        (selectedContact.nostrPubkey ||
                          selectedContact.roomCode ||
                          selectedContact.pairSecret)
                      ) {
                        void updateContactMeta(selectedContact.id, { autoReconnect: true });
                        void p2pManager.reconnectContactNow(
                          selectedContact,
                          identity,
                          settings,
                          contacts
                        );
                      } else {
                        setConnectOpen(true);
                      }
                    }}
                      className="btn-tactile h-9 px-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
                    >
                      {t('chat.reconnect')}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={
                          callLifecycle.phase !== 'idle' && callLifecycle.phase !== 'ended'
                        }
                        onClick={() =>
                          startOutgoingCall(
                            {
                              id: selectedContact.id,
                              name: selectedContact.name,
                              avatar: selectedContact.avatarDataUrl,
                            },
                            'audio'
                          )
                        }
                        className="btn-tactile h-10 w-10 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center disabled:opacity-35"
                        title={t('chat.audioCall')}
                        aria-label={t('chat.audioCallAria')}
                      >
                        <Phone className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={
                          callLifecycle.phase !== 'idle' && callLifecycle.phase !== 'ended'
                        }
                        onClick={() =>
                          startOutgoingCall(
                            {
                              id: selectedContact.id,
                              name: selectedContact.name,
                              avatar: selectedContact.avatarDataUrl,
                            },
                            'video'
                          )
                        }
                        className="btn-tactile h-10 w-10 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center disabled:opacity-35"
                        title={t('chat.videoCall')}
                        aria-label={t('chat.videoCallAria')}
                      >
                        <Video className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={
                          callLifecycle.phase !== 'idle' && callLifecycle.phase !== 'ended'
                        }
                        onClick={() =>
                          startOutgoingCall(
                            {
                              id: selectedContact.id,
                              name: selectedContact.name,
                              avatar: selectedContact.avatarDataUrl,
                            },
                            'screen'
                          )
                        }
                        className="btn-tactile h-10 w-10 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center disabled:opacity-35"
                        title={t('chat.screenShare')}
                        aria-label={t('chat.screenShareAria')}
                      >
                        <Monitor className="w-4 h-4" />
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setMediaModalOpen(true)}
                    className="btn-tactile h-10 w-10 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center"
                    title={t('chat.mediaSettingsTip')}
                    aria-label={t('chat.mediaSettingsLabel')}
                  >
                    <Settings className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setSecurityOpen(true)}
                    className="btn-tactile h-10 w-10 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center justify-center"
                    title={t('chat.securityDiagnosticsTip')}
                    aria-label={t('chat.securityDiagnosticsAria')}
                  >
                    <Info className="w-4 h-4" />
                  </button>
                </div>
              </header>

              {connectionHint && selectedPeerStatus === 'failed' && (
                <div className="px-6 py-3 bg-[#DC2626]/10 border-b border-[#DC2626]/25 flex items-center justify-between gap-4 text-xs">
                  <span className="text-[#EF4444]">{connectionHint}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setNavSection('settings');
                      setActiveSettingsSection('privacy');
                      setMobileSettingsDetailOpen(true);
                    }}
                    className="text-[var(--text-primary)] font-medium underline shrink-0"
                  >
                    {t('chat.configureTurn')}
                  </button>
                </div>
              )}

              {iceDiagnostics.noExternalCandidatesWarning &&
                selectedPeerStatus !== 'connected' &&
                selectedPeerStatus !== 'failed' && (
                  <div className="px-6 py-3 bg-[#F59E0B]/10 border-b border-[#F59E0B]/30 flex items-center justify-between gap-4 text-xs">
                    <span className="text-[#F59E0B]">{t('security.noExternalCandidatesDesc')}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setNavSection('settings');
                        setActiveSettingsSection('privacy');
                        setMobileSettingsDetailOpen(true);
                      }}
                      className="text-[var(--text-primary)] font-medium underline shrink-0"
                    >
                      {t('chat.configureTurn')}
                    </button>
                  </div>
                )}

              <CallStage
                peerName={callLifecycle.peerName || selectedContact.name}
                peerAvatar={callLifecycle.peerAvatar ?? selectedContact.avatarDataUrl}
                callState={callState}
                localStream={localStream}
                remoteStream={remoteStream}
                audioOutputId={audioOutputId}
                onToggleAudio={handleToggleAudio}
                onToggleVideo={() => void handleToggleVideo()}
                onToggleScreen={() => void handleToggleScreen()}
                onOpenMediaSettings={() => setMediaModalOpen(true)}
                onEndCall={handleEndCall}
              />

              <div
                className={`flex-1 overflow-y-auto px-4 sm:px-6 py-5 ${
                  settings.compactMessages ? 'space-y-2' : 'space-y-3.5'
                }`}
              >
                {activeMessages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center py-12">
                    <Lock className="w-5 h-5 text-[var(--text-muted)] mb-2" />
                    <p className="text-xs text-[var(--text-muted)] max-w-xs leading-relaxed">
                      {t('chat.emptyE2eeNotice')}
                    </p>
                  </div>
                ) : (
                  activeMessages.map((msg, msgIndex) => {
                    if (msg.kind === 'system') {
                      return (
                        <motion.div
                          key={msg.id}
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                          className="py-1.5 text-center"
                        >
                          <span className="text-[11px] font-mono text-[var(--text-muted)]">
                            {formatSystemChatMessage(msg, locale)}
                          </span>
                        </motion.div>
                      );
                    }

                    const isOut = msg.direction === 'out';
                    const prevMsg = msgIndex > 0 ? activeMessages[msgIndex - 1] : null;
                    const showIncomingAuthor =
                      !isOut &&
                      (!prevMsg || prevMsg.direction !== 'in' || prevMsg.kind === 'system');
                    const peerDisplayName = selectedPeerProfile?.nickname || selectedContact.name;
                    const peerDisplayAvatar = selectedPeerProfile
                      ? selectedPeerProfile.avatar
                      : selectedContact.avatarDataUrl;

                    return (
                      <motion.div
                        key={msg.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className={`flex flex-col ${isOut ? 'items-end' : 'items-start'}`}
                      >
                        {showIncomingAuthor && (
                          <button
                            type="button"
                            onClick={() => setViewedProfilePeerId(selectedContact.id)}
                            className="flex items-center gap-2 mb-1 px-0.5 rounded-lg group cursor-pointer"
                            title={t('middle.openProfileOf', { name: peerDisplayName })}
                          >
                            <PeerAvatar
                              name={peerDisplayName}
                              avatarDataUrl={peerDisplayAvatar}
                              size="xs"
                            />
                            <span className="text-xs font-semibold text-[var(--text-primary)] group-hover:underline">
                              {peerDisplayName}
                            </span>
                          </button>
                        )}
                        <div
                          className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-4 ${
                            settings.compactMessages ? 'py-2' : 'py-2.5'
                          } border ${
                            isOut
                              ? 'bg-[var(--accent-color)] border-transparent text-[var(--accent-fg)]'
                              : 'bg-[var(--bg-secondary)] border-[var(--border-color)] text-[var(--text-primary)]'
                          }`}
                        >
                          {msg.kind === 'file' && msg.file ? (
                            <div className="space-y-2.5 min-w-[220px]">
                              <div className="flex items-start gap-2.5">
                                <FileText className="w-4 h-4 opacity-70 mt-0.5 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <div className="text-sm font-medium truncate">
                                    {msg.file.name}
                                  </div>
                                  <div className="text-[11px] font-mono tabular-nums opacity-75 mt-0.5">
                                    {formatBytes(msg.file.size, locale)} ·{' '}
                                    {msg.file.status === 'verified'
                                      ? t('chat.sha256Verified')
                                      : msg.file.status === 'error'
                                      ? t('chat.integrityError')
                                      : `${msg.file.progress}%`}
                                  </div>
                                </div>
                              </div>

                              {msg.file.status === 'transferring' && (
                                <div className="h-1.5 w-full rounded-full bg-black/25 overflow-hidden">
                                  <div
                                    className="h-full bg-[#22C55E] transition-all duration-150"
                                    style={{ width: `${msg.file.progress}%` }}
                                  />
                                </div>
                              )}

                              {msg.file.status === 'verified' &&
                                blobStoreRef.current.has(msg.file.fileId) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const blob = blobStoreRef.current.get(msg.file!.fileId);
                                      if (blob) {
                                        void saveFileLocally(blob, msg.file!.name);
                                      }
                                    }}
                                    className="btn-tactile h-8 px-3 rounded-lg border border-current/20 bg-current/10 hover:bg-current/20 text-xs font-medium inline-flex items-center gap-1.5"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                    <span>{t('chat.saveFile')}</span>
                                  </button>
                                )}
                            </div>
                          ) : (
                            <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                              {msg.text}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 mt-1 px-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          <span>{formatTime(msg.timestamp, locale)}</span>
                          {isOut && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1">
                                {msg.deliveryState === 'queued' && (
                                  <Clock className="w-3 h-3 text-[#F59E0B]" />
                                )}
                                {msg.deliveryState === 'delivered' && (
                                  <CheckCheck className="w-3 h-3 text-[#22C55E]" />
                                )}
                                <span>{formatDeliveryLabel(msg.deliveryState, locale)}</span>
                              </span>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const fileBlob =
                                msg.kind === 'file' && msg.file
                                  ? blobStoreRef.current.get(msg.file.fileId) || null
                                  : null;
                              void savedMessages
                                .forwardToSaved({
                                  text: msg.text,
                                  sourceLabel: isOut
                                    ? t('chat.fromYouPrefix', { name: peerDisplayName })
                                    : peerDisplayName,
                                  fileBlob: fileBlob ?? undefined,
                                  fileName: fileBlob && msg.file ? msg.file.name : undefined,
                                  fileMime: fileBlob && msg.file ? msg.file.mime : undefined,
                                })
                                .then(() => {
                                  setForwardedMsgIds((prev) => ({ ...prev, [msg.id]: true }));
                                  window.setTimeout(() => {
                                    setForwardedMsgIds((prev) => {
                                      const next = { ...prev };
                                      delete next[msg.id];
                                      return next;
                                    });
                                  }, 1800);
                                });
                            }}
                            className="ml-1 opacity-65 hover:opacity-100 text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center cursor-pointer"
                            title={t('chat.forwardToSaved')}
                            aria-label={t('chat.forwardToSaved')}
                          >
                            {forwardedMsgIds[msg.id] ? (
                              <BookmarkCheck className="w-3.5 h-3.5 text-[#22C55E]" />
                            ) : (
                              <BookmarkPlus className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </motion.div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {draggingFile && (
                <div className="absolute inset-0 z-20 bg-[var(--bg-primary)]/90 border-2 border-dashed border-[var(--accent-color)] m-3 rounded-2xl flex items-center justify-center pointer-events-none">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    {t('chat.dropFileOverlay')}
                  </div>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendMessage();
                }}
                className="px-4 sm:px-6 py-3.5 border-t border-[var(--border-color)] bg-[var(--bg-primary)] shrink-0"
              >
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleSendFile(file);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="btn-tactile h-11 w-11 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
                    title={t('chat.attachFileTip')}
                    aria-label={t('chat.attachFileAria')}
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>

                  <input
                    type="text"
                    value={composerText}
                    onChange={(e) => setComposerText(e.target.value)}
                    placeholder={
                      selectedPeerStatus === 'connected'
                        ? t('chat.inputOnlinePlaceholder')
                        : t('chat.inputOfflinePlaceholder')
                    }
                    className="flex-1 min-w-0 h-11 px-4 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />

                  <button
                    type="submit"
                    disabled={!composerText.trim()}
                    className="btn-tactile h-11 px-4 rounded-full bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-30 text-[var(--accent-fg)] font-semibold text-xs inline-flex items-center gap-2 shrink-0 whitespace-nowrap"
                    aria-label={t('chat.sendAria')}
                  >
                    <Send className="w-4 h-4 shrink-0" />
                    <span className="hidden sm:inline">{t('chat.sendBtn')}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <ConnectModal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        iceDiagnostics={iceDiagnostics}
        nostrActiveRoom={nostrActiveRoom}
        nostrStatusText={nostrStatusText}
        nostrError={nostrError}
        relayStatuses={relayStatuses}
        nostrRelays={settings.nostrRelays}
        ownNostrPubkey={ownProfile?.nostrPubkey}
        onStartNostrRoom={handleStartNostrRoom}
        onConnectByPubkey={handleConnectByPubkey}
        onCancelNostrRoom={handleResetAllSignaling}
        manualOfferCode={manualOfferCode}
        manualAnswerCode={manualAnswerCode}
        manualBusy={manualBusy}
        manualError={manualError}
        onGenerateManualOffer={handleGenerateManualOffer}
        onAcceptManualOffer={handleAcceptManualOffer}
        onApplyManualAnswer={handleApplyManualAnswer}
        onResetAllSignaling={handleResetAllSignaling}
        onOpenNetworkSettings={() => {
          setNavSection('settings');
          setActiveSettingsSection('privacy');
          setMobileSettingsDetailOpen(true);
        }}
      />

      <PeerSecurityDrawer
        open={securityOpen}
        onClose={() => setSecurityOpen(false)}
        contact={selectedContact}
        status={selectedPeerStatus}
        stats={selectedPeerStatus === 'connected' ? liveStats : null}
        iceDiagnostics={iceDiagnostics}
        onOpenNetworkSettings={() => {
          setNavSection('settings');
          setActiveSettingsSection('privacy');
          setMobileSettingsDetailOpen(true);
        }}
        onToggleVerified={async (contactId, verified) => {
          await updateContactMeta(contactId, { safetyVerified: verified });
        }}
        onDisconnect={async (contactId) => {
          const targetContact = contacts.find((c) => c.id === contactId);
          await updateContactMeta(contactId, { autoReconnect: false });
          p2pManager.disableAutoReconnectForPeer(contactId, targetContact?.nostrPubkey);
          if (callSignaling.getState().peerId === contactId) {
            callSignaling.handleConnectionDropped();
            setLocalStream(null);
            setRemoteStream(null);
          }
          p2pManager.disconnectPeer(contactId);
          if (connectedPeerId === contactId) {
            const remainingConnected = p2pManager.getConnectedPeerIds();
            if (remainingConnected.length > 0) {
              setConnectedPeerId(remainingConnected[0]);
              setConnectionStatus('connected');
            } else {
              setConnectedPeerId(null);
              setConnectionStatus('disconnected');
            }
          }
        }}
        onDeleteContact={async (contactId) => {
          const targetContact = contacts.find((c) => c.id === contactId);
          p2pManager.removePeerFromAutoReconnect(contactId, targetContact?.nostrPubkey);
          if (callSignaling.getState().peerId === contactId) {
            callSignaling.handleConnectionDropped();
            setLocalStream(null);
            setRemoteStream(null);
          }
          p2pManager.disconnectPeer(contactId);
          if (connectedPeerId === contactId) {
            const remainingConnected = p2pManager.getConnectedPeerIds();
            if (remainingConnected.length > 0) {
              setConnectedPeerId(remainingConnected[0]);
              setConnectionStatus('connected');
            } else {
              setConnectedPeerId(null);
              setConnectionStatus('idle');
            }
          }
          await deleteContact(contactId);
          removePeerProfile(contactId);
          if (viewedProfilePeerId === contactId) {
            setViewedProfilePeerId(null);
          }
          const remaining = await loadContacts();
          setContacts(remaining);
          setSelectedPeerId(remaining[0]?.id || null);
        }}
      />

      <CallOverlay
        lifecycle={callLifecycle}
        onAcceptIncoming={() => {
          if (callLifecycle.peerId) {
            setSelectedPeerId(callLifecycle.peerId);
            setNavSection('chats');
          }
          void acceptIncomingCall();
        }}
        onRejectIncoming={rejectIncomingCall}
        onCancelOutgoing={cancelOutgoingCall}
        onDismissEnded={dismissEndedBanner}
      />

      <MediaSettingsModal
        open={mediaModalOpen}
        onClose={() => setMediaModalOpen(false)}
        callActive={callState.active || groupCallApi.groupCall.active}
        callAudioEnabled={
          groupCallApi.groupCall.active
            ? groupCallApi.groupCall.audioEnabled
            : callState.audioEnabled
        }
        callScreenSharing={
          groupCallApi.groupCall.active
            ? groupCallApi.groupCall.screenSharing
            : callState.screenSharing
        }
        activeCallLocalStream={
          groupCallApi.groupCall.active ? groupCallApi.groupCall.localStream : localStream
        }
        onHotSwitchAudio={handleHotSwitchAudio}
        onHotSwitchVideo={handleHotSwitchVideo}
      />

      <CreateJoinRoomModal
        open={createJoinModalOpen}
        onClose={() => setCreateJoinModalOpen(false)}
        onCreateRoom={roomsApi.createRoom}
        onJoinByInvite={roomsApi.joinRoomByInvite}
        onOpenRoom={handleOpenRoomFromModal}
      />

      <ProfileEditorModal
        open={profileEditorOpen}
        profile={ownProfile}
        status={ownPresenceStatus}
        onClose={() => setProfileEditorOpen(false)}
        onCompressAvatar={compressAvatar}
        onSave={async (patch) => {
          await saveOwnProfile(patch);
        }}
      />

      <UserProfileCard
        open={Boolean((viewedProfilePeerId && viewedProfileData) || inspectedRoomProfile)}
        profile={viewedProfilePeerId ? viewedProfileData : inspectedRoomProfile}
        status={
          isViewingOwnProfile
            ? ownPresenceStatus
            : viewedProfilePeerId
            ? getPresenceForPeer(viewedProfilePeerId)
            : 'online'
        }
        isOwnProfile={
          isViewingOwnProfile ||
          Boolean(inspectedRoomProfile && ownProfile && inspectedRoomProfile.id === ownProfile.id)
        }
        safetyVerified={
          isViewingOwnProfile ||
          Boolean(viewedProfilePeerId && viewedProfileContact?.safetyVerified)
        }
        canCall={
          Boolean(viewedProfilePeerId) &&
          !isViewingOwnProfile &&
          (peerStatuses[viewedProfilePeerId] === 'connected' ||
            (connectedPeerId === viewedProfilePeerId && connectionStatus === 'connected')) &&
          (callLifecycle.phase === 'idle' || callLifecycle.phase === 'ended')
        }
        onClose={() => {
          setViewedProfilePeerId(null);
          setInspectedRoomProfile(null);
        }}
        onEditOwnProfile={() => {
          setViewedProfilePeerId(null);
          setInspectedRoomProfile(null);
          setProfileEditorOpen(true);
        }}
        onMessage={() => {
          if (viewedProfilePeerId && !isViewingOwnProfile) {
            handleSelectPeer(viewedProfilePeerId);
            setNavSection('chats');
          }
        }}
        onAudioCall={() => {
          if (!viewedProfilePeerId || isViewingOwnProfile || !viewedProfileData) return;
          handleSelectPeer(viewedProfilePeerId);
          setNavSection('chats');
          startOutgoingCall(
            {
              id: viewedProfilePeerId,
              name: viewedProfileData.nickname,
              avatar: viewedProfileData.avatar,
            },
            'audio'
          );
        }}
        onVideoCall={() => {
          if (!viewedProfilePeerId || isViewingOwnProfile || !viewedProfileData) return;
          handleSelectPeer(viewedProfilePeerId);
          setNavSection('chats');
          startOutgoingCall(
            {
              id: viewedProfilePeerId,
              name: viewedProfileData.nickname,
              avatar: viewedProfileData.avatar,
            },
            'video'
          );
        }}
      />
    </div>
  );
}