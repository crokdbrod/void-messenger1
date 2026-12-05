export interface LocalIdentity {
  id: 'primary';
  alias: string;
  username?: string;
  nostrPubkey?: string;
  bio: string;
  avatarDataUrl: string | null;
  fingerprint: string;
  shortSafetyCode: string;
  ecdhPublicJwk: JsonWebKey;
  ecdhPrivateJwk: JsonWebKey;
  createdAt: number;
}

export interface UserProfile {
  id: string;
  nickname: string;
  username?: string;
  nostrPubkey?: string;
  bio: string;
  avatar: string | null;
  updatedAt: number;
}

export interface DirectoryUserRecord {
  pubkey: string;
  npub?: string;
  fingerprint?: string;
  username: string;
  nickname: string;
  bio: string;
  avatar: string | null;
  updatedAt: number;
  firstClaimedAt: number;
}

export type ContactRequestStatus = 'pending' | 'accepted' | 'declined';

export interface ContactRequestRecord {
  id: string;
  direction: 'incoming' | 'outgoing';
  status: ContactRequestStatus;
  peerPubkey: string;
  peerFingerprint?: string;
  peerUsername?: string;
  peerNickname: string;
  peerBio?: string;
  peerAvatar: string | null;
  pairSecret: string;
  timestamp: number;
  updatedAt: number;
}

export interface PeerContact {
  id: string;
  name: string;
  username?: string;
  nostrPubkey?: string;
  pairSecret?: string;
  bio?: string;
  avatarDataUrl?: string | null;
  fingerprint: string;
  ecdhPublicJwk: JsonWebKey | null;
  safetyNumber: string | null;
  safetyVerified: boolean;
  roomCode?: string;
  autoReconnect?: boolean;
  lastMessagePreview?: string;
  lastSystemEvent?: { kind: 'call'; meta: CallHistoryMeta } | null;
  lastMessageAt?: number;
  unreadCount: number;
  createdAt: number;
  lastSeen: number;
}

export type ConnectionStatus =
  | 'idle'
  | 'gathering'
  | 'signaling'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed';

export type NatRouteType = 'unknown' | 'host' | 'srflx' | 'prflx' | 'relay';

export type MainNavSection = 'chats' | 'contacts' | 'server' | 'settings';

export type SettingsSubSection =
  | 'profile'
  | 'media'
  | 'privacy'
  | 'notifications'
  | 'storage'
  | 'appearance'
  | 'language'
  | 'help'
  | 'about';

export type AppTheme = 'dark' | 'light';

export type AppLocale = 'ru' | 'en' | 'es' | 'uk';

export interface FileAttachmentMeta {
  fileId: string;
  name: string;
  size: number;
  mime: string;
  sha256: string;
  totalChunks: number;
  receivedChunks: number;
  progress: number;
  status: 'pending' | 'transferring' | 'verified' | 'error';
  blobUrl?: string;
}

export type DeliveryState = 'queued' | 'sent' | 'delivered' | 'failed';

export interface CallHistoryMeta {
  direction: 'outgoing' | 'incoming';
  callType: CallMediaType;
  reason: CallEndReason;
  durationSec: number;
}

export type SystemChatEvent =
  | { kind: 'call'; meta: CallHistoryMeta }
  | { kind: 'e2ee_established'; safetyNumber: string };

export interface ChatMessage {
  id: string;
  peerId: string;
  direction: 'in' | 'out';
  kind: 'text' | 'file' | 'system';
  text: string;
  systemEvent?: SystemChatEvent;
  file?: FileAttachmentMeta;
  timestamp: number;
  deliveryState: DeliveryState;
  e2ee: boolean;
}

export interface TurnServerConfig {
  enabled: boolean;
  urls: string;
  username: string;
  credential: string;
}

export interface NetworkSettings {
  id: 'network';
  stunServers: string[];
  turnServer: TurnServerConfig;
  nostrRelays: string[];
  preferIpv6: boolean;
  theme: AppTheme;
  soundEnabled: boolean;
  desktopNotifications: boolean;
  compactMessages: boolean;
  language: AppLocale;
}

export interface StorageSummary {
  contactsCount: number;
  messagesCount: number;
  queuedCount: number;
  estimatedBytes: number;
}

export interface PeerLiveStats {
  routeType: NatRouteType;
  localCandidateType: string;
  remoteCandidateType: string;
  rttMs: number | null;
  bytesSent: number;
  bytesReceived: number;
  likelySymmetricNat: boolean;
  updatedAt: number;
}

export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'active' | 'ended';

export type CallMediaType = 'audio' | 'video' | 'screen';

export type CallEndReason =
  | 'completed'
  | 'rejected'
  | 'canceled'
  | 'busy'
  | 'timeout'
  | 'error';

export interface CallState {
  active: boolean;
  peerId: string | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  remoteHasVideo: boolean;
  remoteAudioEnabled?: boolean;
  startedAt: number | null;
  error: string | null;
}

export type CallSignalPacket =
  | {
      type: 'call-invite';
      callId: string;
      callType: CallMediaType;
      callerAlias?: string;
    }
  | {
      type: 'call-accept';
      callId: string;
    }
  | {
      type: 'call-reject';
      callId: string;
      reason?: string;
    }
  | {
      type: 'call-cancel';
      callId: string;
    }
  | {
      type: 'call-busy';
      callId: string;
    }
  | {
      type: 'call-media-state';
      callId?: string;
      audioEnabled: boolean;
      videoEnabled?: boolean;
    }
  | {
      type: 'call-end';
      callId?: string;
    };

export interface ManualInvitePayload {
  v: 1;
  t: 'offer' | 'answer';
  n: string;
  f: string;
  k: JsonWebKey;
  sdp: string;
}

export interface RelayStatus {
  url: string;
  state: 'connecting' | 'open' | 'error' | 'closed';
  acceptedCount?: number;
  lastError?: string;
}

export interface IceDiagnostics {
  signalingState: RTCSignalingState | 'idle';
  iceGatheringState: RTCIceGatheringState | 'new';
  iceConnectionState: RTCIceConnectionState | 'new';
  connectionState: RTCPeerConnectionState | 'new';
  hostCandidates: number;
  srflxCandidates: number;
  relayCandidates: number;
  noExternalCandidatesWarning: boolean;
  iceRestartAttempts?: number;
}

export type WireMessage =
  | {
      type: 'hello';
      alias: string;
      bio?: string;
      avatarDataUrl?: string | null;
      fingerprint: string;
      ecdhPublicJwk: JsonWebKey;
    }
  | {
      type: 'profile-update';
      iv: string;
      ciphertext: string;
    }
  | {
      type: 'profile-sync';
      iv: string;
      ciphertext: string;
    }
  | {
      type: 'profile-request';
    }
  | {
      type: 'chat';
      id: string;
      iv: string;
      ciphertext: string;
      timestamp: number;
    }
  | {
      type: 'ack';
      messageId: string;
    }
  | {
      type: 'file-meta';
      messageId: string;
      iv: string;
      ciphertext: string;
      timestamp: number;
    }
  | {
      type: 'file-chunk';
      fileId: string;
      index: number;
      iv: string;
      ciphertext: string;
    }
  | {
      type: 'file-complete';
      fileId: string;
      sha256: string;
    }
  | {
      type: 'renegotiate-offer';
      sdp: string;
    }
  | {
      type: 'renegotiate-answer';
      sdp: string;
    }
  | {
      type: 'ice-candidate';
      candidate: RTCIceCandidateInit;
    }
  | CallSignalPacket;

// ==================== ROOMS, SERVERS, CHANNELS & GROUP CALLS ====================

export type RoomType = 'group' | 'server' | 'channel';

export type ServerChannelKind = 'text' | 'voice';

export interface ServerChannel {
  id: string;
  name: string;
  kind: ServerChannelKind;
  createdAt: number;
}

export interface RoomMember {
  id: string;
  name: string;
  avatar?: string | null;
  role: 'owner' | 'member';
  online?: boolean;
  lastSeen: number;
}

export interface RoomEntity {
  id: string;
  type: RoomType;
  name: string;
  description?: string;
  avatar: string | null;
  ownerId: string;
  roomSecret: string;
  inviteLink: string;
  members: RoomMember[];
  channels?: ServerChannel[];
  signingPublicJwk?: JsonWebKey;
  signingPrivateJwk?: JsonWebKey;
  createdAt: number;
  lastMessagePreview?: string;
  lastMessageAt?: number;
  unreadCount: number;
}

export interface RoomMessage {
  id: string;
  roomId: string;
  channelId?: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string | null;
  text: string;
  timestamp: number;
  signature?: string;
  verified?: boolean;
  reactions: Record<string, string[]>;
}

export interface RoomInviteData {
  id: string;
  type: RoomType;
  name: string;
  roomSecret: string;
  ownerId: string;
  signingPublicJwk?: JsonWebKey;
  channels?: Array<{ id: string; name: string; kind: ServerChannelKind }>;
}

export interface GroupCallMediaFlags {
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  channelId?: string | null;
}

export interface GroupCallPeerState extends GroupCallMediaFlags {
  peerId: string;
  name: string;
  avatar?: string | null;
  joinedAt: number;
}

export type GroupCallSignalFrame =
  | {
      type: 'group-call-start';
      roomId: string;
      channelId?: string | null;
      peerId: string;
      name: string;
      avatar?: string | null;
      audioEnabled: boolean;
      videoEnabled: boolean;
      screenSharing: boolean;
      ts: number;
    }
  | {
      type: 'group-call-join';
      roomId: string;
      channelId?: string | null;
      peerId: string;
      name: string;
      avatar?: string | null;
      audioEnabled: boolean;
      videoEnabled: boolean;
      screenSharing: boolean;
      ts: number;
    }
  | {
      type: 'group-call-leave';
      roomId: string;
      channelId?: string | null;
      peerId: string;
      ts: number;
    }
  | {
      type: 'group-call-state';
      roomId: string;
      channelId?: string | null;
      peerId: string;
      name: string;
      avatar?: string | null;
      audioEnabled: boolean;
      videoEnabled: boolean;
      screenSharing: boolean;
      ts: number;
    };