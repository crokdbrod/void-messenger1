import { translate } from '../i18n';
import type {
  CallSignalPacket,
  ConnectionStatus,
  FileAttachmentMeta,
  IceDiagnostics,
  LocalIdentity,
  NetworkSettings,
  PeerContact,
  PeerLiveStats,
  RelayStatus,
  UserProfile,
} from '../types/messenger';
import {
  buildDirectPubkeyRoomSecret,
  DIRECT_SIGNAL_TAG,
  DirectNostrInboxListener,
  getOrCreatePersistentNostrIdentity,
  normalizeNostrPubkey,
  NostrRoomSignaler,
  type NostrSignalEnvelope,
} from './nostrSignaling';
import { PairAutoReconnectEngine, type PairWatchTarget } from './pairAutoReconnect';
import { P2PSession } from './webrtcSession';

export const IDLE_ICE_DIAGNOSTICS: IceDiagnostics = {
  signalingState: 'idle',
  iceGatheringState: 'new',
  iceConnectionState: 'new',
  connectionState: 'new',
  hostCandidates: 0,
  srflxCandidates: 0,
  relayCandidates: 0,
  noExternalCandidatesWarning: false,
  iceRestartAttempts: 0,
};

// Exponential backoff intervals (ms) to prevent Nostr relay "rate-limited: slow"
const RETRY_BACKOFF_MS = [6000, 9000, 14000, 21000, 30000];
const MIN_PUBLISH_COOLDOWN_MS = 5500;
const MAX_ANSWER_RETRIES = 2;
const STALE_BACKGROUND_OFFER_MS = 55_000;

export interface P2PManagerCallbacks {
  onStatusChange: (status: ConnectionStatus, detail?: string, peerId?: string) => void;
  onPeerStatusesChange?: (statuses: Record<string, ConnectionStatus>) => void;
  onIceDiagnostics: (diag: IceDiagnostics, peerId?: string) => void;
  onHandshakeComplete: (info: {
    alias: string;
    bio?: string;
    avatarDataUrl?: string | null;
    fingerprint: string;
    ecdhPublicJwk: JsonWebKey;
    safetyNumber: string;
    nostrPubkey?: string;
    roomCode?: string;
    pairSecret?: string;
    isAutoReconnect?: boolean;
  }) => void;
  onPeerProfileUpdate: (
    profile: {
      alias: string;
      bio?: string;
      avatarDataUrl?: string | null;
    },
    peerId?: string
  ) => void;
  onProfileSync?: (profile: UserProfile, peerId?: string) => void;
  onChatMessage: (msg: { id: string; text: string; timestamp: number }, peerId?: string) => void;
  onMessageAck: (messageId: string, peerId?: string) => void;
  onFileIncomingMeta: (
    messageId: string,
    meta: FileAttachmentMeta,
    timestamp: number,
    peerId?: string
  ) => void;
  onFileProgress: (
    fileId: string,
    receivedChunks: number,
    progress: number,
    peerId?: string
  ) => void;
  onFileComplete: (
    fileId: string,
    blob: Blob,
    blobUrl: string,
    verified: boolean,
    peerId?: string
  ) => void;
  onRemoteStream: (stream: MediaStream, peerId?: string) => void;
  onLocalStream: (stream: MediaStream | null, peerId?: string) => void;
  onCallEndedByPeer: (peerId?: string) => void;
  onCallSignal?: (signal: CallSignalPacket, peerId?: string) => void;
  onMediaNegotiated?: (peerId?: string) => void;
  onStats: (stats: PeerLiveStats, peerId?: string) => void;
  onNostrUpdate: (update: {
    activeRoom: string | null;
    statusText: string | null;
    error: string | null;
    relays: RelayStatus[];
  }) => void;
}

interface PairHandshakeSlot {
  pairSecret: string;
  peerId: string;
  peerPubkey?: string;
  roomCode?: string;
  transport: 'pair' | 'direct' | 'room';
  silent: boolean;
  createdAt: number;
  session: P2PSession;
  offerCreating: boolean;
  offerTargetPubkey: string | null;
  cachedOfferSdp: string | null;
  offerAcceptedFromPubkey: string | null;
  lastAcceptedOfferSdp: string | null;
  cachedAnswerSdp: string | null;
  answerApplied: boolean;
  outboundIceQueue: RTCIceCandidateInit[];
  outboundIceTimer: number | null;
  lastPublishAt: Record<'presence' | 'offer' | 'answer', number>;
}

/**
 * Isolated module-level singleton managing multiple concurrent RTCPeerConnection
 * sessions, background auto-reconnect (direct pubkey / room / pairSecret), and
 * manual/room Nostr signaling outside the React component lifecycle.
 */
class P2PManagerSingleton {
  private sessionsByPeerId = new Map<string, P2PSession>();
  private peerStatusById = new Map<string, ConnectionStatus>();
  private peerDiagnosticsById = new Map<string, IceDiagnostics>();
  private peerStatsById = new Map<string, PeerLiveStats>();
  private peerIdByPairSecret = new Map<string, string>();
  private pairSlots = new Map<string, PairHandshakeSlot>();
  private handledSignalNonces = new Set<string>();
  private disabledAutoReconnectPeerIds = new Set<string>();
  private disabledAutoReconnectPubkeys = new Set<string>();

  private focusedPeerId: string | null = null;
  private activeSession: P2PSession | null = null;
  private activeSessionPeerId: string | null = null;
  private pendingSession: P2PSession | null = null;
  private pendingTargetPubkey: string | null = null;

  private localIdentity: LocalIdentity | null = null;
  private localSettings: NetworkSettings | null = null;
  private localProfile: UserProfile | null = null;
  private signaler: NostrRoomSignaler | null = null;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private listeners: P2PManagerCallbacks | null = null;

  // Manual / room Nostr handshake state machine locks
  private currentRoomCode: string | null = null;
  private relayStatuses: RelayStatus[] = [];
  private offerCreating = false;
  private offerTargetPubkey: string | null = null;
  private cachedOfferSdp: string | null = null;
  private offerAcceptedFromPubkey: string | null = null;
  private lastAcceptedOfferSdp: string | null = null;
  private cachedAnswerSdp: string | null = null;
  private answerApplied = false;
  private nostrIceRestartsSent = 0;
  private outboundIceQueue: RTCIceCandidateInit[] = [];
  private outboundIceTimer: number | null = null;
  private lastPublishAt: Record<'presence' | 'offer' | 'answer', number> = {
    presence: 0,
    offer: 0,
    answer: 0,
  };

  private autoReconnect: PairAutoReconnectEngine;
  private directInbox: DirectNostrInboxListener;

  constructor() {
    this.autoReconnect = new PairAutoReconnectEngine({
      isPairConnected: (pairSecret, peerId) => this.isTargetConnected(pairSecret, peerId),
      onSignal: (target, envelope) => {
        void this.handleBackgroundPairSignal(
          target.pairSecret,
          target.peerId,
          envelope,
          target.mode,
          {
            peerPubkey: target.peerPubkey,
            roomCode: target.roomCode,
            silent: true,
          }
        );
      },
      onReconnectTick: (target) => {
        void this.handleBackgroundReconnectTick(target, false);
      },
      onPeerNostrActivity: (target) => {
        void this.handleBackgroundReconnectTick(target, true);
      },
    });

    this.directInbox = new DirectNostrInboxListener({
      onSignal: (directRoomSecret, senderPubkey, envelope) => {
        void this.handleIncomingDirectSignal(directRoomSecret, senderPubkey, envelope);
      },
    });
  }

  private isTargetConnected(pairSecret: string, peerId: string): boolean {
    const mappedPeer = this.peerIdByPairSecret.get(pairSecret) || peerId;
    if (mappedPeer) {
      const live = this.sessionsByPeerId.get(mappedPeer);
      if (live && live.isConnected()) return true;
    }
    return false;
  }

  private markNonceHandled(pairSecret: string, nonce: string): boolean {
    const dedupKey = `${pairSecret}:${nonce}`;
    if (this.handledSignalNonces.has(dedupKey)) return false;
    this.handledSignalNonces.add(dedupKey);
    if (this.handledSignalNonces.size > 500) {
      const oldest = this.handledSignalNonces.values().next().value;
      if (oldest) this.handledSignalNonces.delete(oldest);
    }
    return true;
  }

  public bindListeners(callbacks: P2PManagerCallbacks | null): void {
    this.listeners = callbacks;
    if (callbacks) {
      this.emitPeerStatuses();
    }
  }

  public setFocusedPeer(peerId: string | null): void {
    this.focusedPeerId = peerId;
    if (peerId) {
      const sess = this.sessionsByPeerId.get(peerId) || null;
      if (sess) {
        this.activeSession = sess;
        this.activeSessionPeerId = peerId;
      }
      const diag = this.peerDiagnosticsById.get(peerId);
      if (diag) {
        this.listeners?.onIceDiagnostics(diag, peerId);
      }
      const stats = this.peerStatsById.get(peerId);
      if (stats) {
        this.listeners?.onStats(stats, peerId);
      }
    }
  }

  public getSessionForPeer(peerId: string | null | undefined): P2PSession | null {
    if (!peerId) return null;
    const pooled = this.sessionsByPeerId.get(peerId);
    if (pooled && pooled.isConnected()) return pooled;
    if (this.activeSessionPeerId === peerId && this.activeSession) {
      return this.activeSession;
    }
    return pooled || null;
  }

  public getActiveSession(preferredPeerId?: string | null): P2PSession | null {
    if (preferredPeerId) {
      const targeted = this.getSessionForPeer(preferredPeerId);
      if (targeted) return targeted;
    }
    if (this.focusedPeerId) {
      const focused = this.getSessionForPeer(this.focusedPeerId);
      if (focused) return focused;
    }
    if (this.activeSession && this.activeSession.isConnected()) {
      return this.activeSession;
    }
    for (const sess of this.sessionsByPeerId.values()) {
      if (sess.isConnected()) return sess;
    }
    return this.activeSession;
  }

  public getConnectedPeerIds(): string[] {
    const connected: string[] = [];
    for (const [peerId, sess] of this.sessionsByPeerId.entries()) {
      if (sess.isConnected() && this.peerStatusById.get(peerId) === 'connected') {
        connected.push(peerId);
      }
    }
    return connected;
  }

  public getPeerStatuses(): Record<string, ConnectionStatus> {
    const out: Record<string, ConnectionStatus> = {};
    for (const [peerId, status] of this.peerStatusById.entries()) {
      out[peerId] = status;
    }
    return out;
  }

  public getPendingSession(): P2PSession | null {
    return this.pendingSession;
  }

  private emitPeerStatuses(): void {
    this.listeners?.onPeerStatusesChange?.(this.getPeerStatuses());
  }

  public updateLocalIdentity(identity: LocalIdentity): void {
    this.localIdentity = identity;
    this.activeSession?.updateLocalIdentity(identity);
    this.pendingSession?.updateLocalIdentity(identity);
    for (const sess of this.sessionsByPeerId.values()) {
      sess.updateLocalIdentity(identity);
    }
    for (const slot of this.pairSlots.values()) {
      slot.session.updateLocalIdentity(identity);
    }
  }

  public updateLocalProfile(profile: UserProfile): void {
    this.localProfile = profile;
    this.activeSession?.updateLocalProfile(profile);
    this.pendingSession?.updateLocalProfile(profile);
    for (const sess of this.sessionsByPeerId.values()) {
      sess.updateLocalProfile(profile);
    }
    for (const slot of this.pairSlots.values()) {
      slot.session.updateLocalProfile(profile);
    }
  }

  public async broadcastProfileSync(profile: UserProfile): Promise<void> {
    this.updateLocalProfile(profile);
    const uniqueSessions = new Set<P2PSession>();
    if (this.activeSession) uniqueSessions.add(this.activeSession);
    if (this.pendingSession) uniqueSessions.add(this.pendingSession);
    for (const sess of this.sessionsByPeerId.values()) {
      uniqueSessions.add(sess);
    }
    await Promise.all(
      Array.from(uniqueSessions).map(async (session) => {
        if (session.isReadyForE2EE()) {
          await session.sendProfileSync(profile);
        }
      })
    );
  }

  public requestActivePeerProfile(peerId?: string | null): void {
    const target = this.getActiveSession(peerId);
    if (target?.isReadyForE2EE()) {
      target.sendProfileRequest();
    }
  }

  // ==================== BACKGROUND MULTI-SESSION AUTO-RECONNECT ====================

  /**
   * Synchronizes all saved contacts with autoReconnect !== false into the multiplexed
   * Nostr auto-reconnect engine.
   * Priority per contact:
   * 1) nostrPubkey -> direct Nostr signaling (void-direct-p2p)
   * 2) roomCode    -> room signaling
   * 3) pairSecret  -> pair signaling
   */
  public async syncBackgroundContacts(
    contacts: PeerContact[],
    identity: LocalIdentity,
    settings: NetworkSettings
  ): Promise<void> {
    this.localIdentity = identity;
    this.localSettings = settings;

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey.toLowerCase();
    const watchTargets: PairWatchTarget[] = [];
    const activeSecrets = new Set<string>();

    this.disabledAutoReconnectPeerIds.clear();
    this.disabledAutoReconnectPubkeys.clear();

    for (const contact of contacts) {
      const normalizedPeerPubkey = contact.nostrPubkey
        ? normalizeNostrPubkey(contact.nostrPubkey)
        : null;

      if (contact.autoReconnect === false) {
        this.disabledAutoReconnectPeerIds.add(contact.id);
        if (normalizedPeerPubkey) {
          this.disabledAutoReconnectPubkeys.add(normalizedPeerPubkey);
        }
        continue;
      }

      if (normalizedPeerPubkey && normalizedPeerPubkey !== myPubkey) {
        const directSecret = buildDirectPubkeyRoomSecret(myPubkey, normalizedPeerPubkey);
        watchTargets.push({
          peerId: contact.id,
          mode: 'direct',
          pairSecret: directSecret,
          peerPubkey: normalizedPeerPubkey,
          roomCode: contact.roomCode,
        });
        activeSecrets.add(directSecret);
        this.peerIdByPairSecret.set(directSecret, contact.id);
        continue;
      }

      const trimmedRoom = contact.roomCode?.trim();
      if (trimmedRoom) {
        watchTargets.push({
          peerId: contact.id,
          mode: 'room',
          pairSecret: trimmedRoom,
          roomCode: trimmedRoom,
        });
        activeSecrets.add(trimmedRoom);
        this.peerIdByPairSecret.set(trimmedRoom, contact.id);
        continue;
      }

      const trimmedPairSecret = contact.pairSecret?.trim();
      if (trimmedPairSecret && trimmedPairSecret.length >= 8) {
        watchTargets.push({
          peerId: contact.id,
          mode: 'pair',
          pairSecret: trimmedPairSecret,
        });
        activeSecrets.add(trimmedPairSecret);
        this.peerIdByPairSecret.set(trimmedPairSecret, contact.id);
      }
    }

    // Tear down any pending background handshake slots for contacts removed or disabled
    for (const [secret, slot] of Array.from(this.pairSlots.entries())) {
      if (
        slot.silent &&
        (!activeSecrets.has(secret) || this.disabledAutoReconnectPeerIds.has(slot.peerId))
      ) {
        this.destroyPairSlot(secret, true);
      }
    }

    await this.autoReconnect.syncTargets(watchTargets, identity, settings.nostrRelays);
  }

  public disableAutoReconnectForPeer(peerId: string, peerPubkey?: string): void {
    this.disabledAutoReconnectPeerIds.add(peerId);
    const normalized = peerPubkey ? normalizeNostrPubkey(peerPubkey) : null;
    if (normalized) {
      this.disabledAutoReconnectPubkeys.add(normalized);
    }
    this.autoReconnect.removePeer(peerId);
    for (const [secret, slot] of Array.from(this.pairSlots.entries())) {
      if (slot.peerId === peerId || (normalized && slot.peerPubkey === normalized)) {
        this.destroyPairSlot(secret, true);
      }
    }
  }

  public removePeerFromAutoReconnect(peerId: string, peerPubkey?: string): void {
    this.disabledAutoReconnectPeerIds.delete(peerId);
    const normalized = peerPubkey ? normalizeNostrPubkey(peerPubkey) : null;
    if (normalized) {
      this.disabledAutoReconnectPubkeys.delete(normalized);
    }
    this.autoReconnect.removePeer(peerId);
    for (const [secret, mappedPeer] of Array.from(this.peerIdByPairSecret.entries())) {
      if (mappedPeer === peerId) {
        this.peerIdByPairSecret.delete(secret);
      }
    }
    for (const [secret, slot] of Array.from(this.pairSlots.entries())) {
      if (slot.peerId === peerId || (normalized && slot.peerPubkey === normalized)) {
        this.destroyPairSlot(secret, true);
      }
    }
    this.peerStatusById.delete(peerId);
    this.peerDiagnosticsById.delete(peerId);
    this.peerStatsById.delete(peerId);
    this.emitPeerStatuses();
  }

  public async reconnectContactNow(
    contact: PeerContact,
    identity: LocalIdentity,
    settings: NetworkSettings,
    allContacts: PeerContact[]
  ): Promise<void> {
    this.disabledAutoReconnectPeerIds.delete(contact.id);
    const normalizedPubkey = contact.nostrPubkey
      ? normalizeNostrPubkey(contact.nostrPubkey)
      : null;
    if (normalizedPubkey) {
      this.disabledAutoReconnectPubkeys.delete(normalizedPubkey);
    }

    for (const [secret, slot] of Array.from(this.pairSlots.entries())) {
      if (slot.peerId === contact.id || (normalizedPubkey && slot.peerPubkey === normalizedPubkey)) {
        this.destroyPairSlot(secret, true);
      }
    }

    const updatedContacts = allContacts.map((c) =>
      c.id === contact.id ? { ...c, autoReconnect: true } : c
    );
    await this.syncBackgroundContacts(updatedContacts, identity, settings);

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey.toLowerCase();
    if (normalizedPubkey && normalizedPubkey !== myPubkey) {
      const directSecret = buildDirectPubkeyRoomSecret(myPubkey, normalizedPubkey);
      await this.autoReconnect.pingPairNow(directSecret);
      return;
    }

    if (contact.roomCode?.trim()) {
      await this.autoReconnect.pingPairNow(contact.roomCode.trim());
      return;
    }

    if (contact.pairSecret?.trim()) {
      await this.autoReconnect.pingPairNow(contact.pairSecret.trim());
    }
  }

  public async connectPairNow(
    pairSecret: string,
    peerId: string,
    peerPubkey: string | undefined,
    identity: LocalIdentity,
    settings: NetworkSettings,
    allContacts: PeerContact[]
  ): Promise<void> {
    this.disabledAutoReconnectPeerIds.delete(peerId);
    const normalized = peerPubkey ? normalizeNostrPubkey(peerPubkey) : null;
    if (normalized) {
      this.disabledAutoReconnectPubkeys.delete(normalized);
    }
    this.peerIdByPairSecret.set(pairSecret, peerId);
    const existingList = allContacts.some((c) => c.pairSecret === pairSecret || c.id === peerId)
      ? allContacts
      : [
          ...allContacts,
          {
            id: peerId,
            name: peerId,
            pairSecret,
            nostrPubkey: normalized || peerPubkey,
            autoReconnect: true,
            fingerprint: peerId,
            ecdhPublicJwk: null,
            safetyNumber: null,
            safetyVerified: false,
            unreadCount: 0,
            createdAt: Date.now(),
            lastSeen: Date.now(),
          },
        ];
    await this.syncBackgroundContacts(existingList, identity, settings);
    await this.autoReconnect.pingPairNow(pairSecret);
  }

  public stopBackgroundAutoReconnect(): void {
    this.autoReconnect.stop();
    this.disabledAutoReconnectPeerIds.clear();
    this.disabledAutoReconnectPubkeys.clear();
    for (const secret of Array.from(this.pairSlots.keys())) {
      this.destroyPairSlot(secret, true);
    }
  }

  public startDirectInbox(identity: LocalIdentity, settings: NetworkSettings): void {
    this.localIdentity = identity;
    this.localSettings = settings;
    this.directInbox.start(settings.nostrRelays);
  }

  public stopDirectInbox(): void {
    this.directInbox.stop();
    for (const [secret, slot] of Array.from(this.pairSlots.entries())) {
      if (slot.transport === 'direct') {
        this.destroyPairSlot(secret, true);
      }
    }
  }

  private async publishSlotSignal(
    slot: PairHandshakeSlot,
    kind: NostrSignalEnvelope['kind'],
    options?: { sdp?: string; targetPubkey?: string; candidates?: RTCIceCandidateInit[] }
  ): Promise<void> {
    if (this.autoReconnect.hasTopic(slot.pairSecret)) {
      const sent = await this.autoReconnect.publish(slot.pairSecret, kind, options);
      if (sent || slot.transport !== 'direct') {
        return;
      }
    }

    if (slot.transport === 'direct' && this.localIdentity) {
      const targetPubkey = options?.targetPubkey || slot.peerPubkey;
      if (!targetPubkey) return;
      await this.directInbox.publishDirect(
        slot.pairSecret,
        targetPubkey,
        kind,
        this.localIdentity,
        { sdp: options?.sdp, candidates: options?.candidates }
      );
    }
  }

  private async handleBackgroundReconnectTick(
    target: PairWatchTarget,
    immediateFromActivity: boolean
  ): Promise<void> {
    if (!this.localIdentity || !this.localSettings) return;
    if (this.disabledAutoReconnectPeerIds.has(target.peerId)) return;
    if (target.peerPubkey && this.disabledAutoReconnectPubkeys.has(target.peerPubkey)) return;
    if (this.isTargetConnected(target.pairSecret, target.peerId)) return;

    // Skip if foreground ConnectModal signaling is already actively targeting this room/peer
    if (this.signaler && this.currentRoomCode === target.pairSecret) return;

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey.toLowerCase();
    const now = Date.now();

    if (target.mode === 'direct' && target.peerPubkey) {
      const peerPubkey = target.peerPubkey.toLowerCase();
      // Deterministic initiator rule: lexicographically greater nostrPubkey sends Offer;
      // smaller nostrPubkey waits in startDirectInbox and sends only lightweight presence pings.
      const iAmInitiator = myPubkey > peerPubkey;

      if (iAmInitiator) {
        let slot = this.pairSlots.get(target.pairSecret);

        // Recycle stale or stalled handshake slot so ICE/TURN candidates remain fresh
        if (
          slot &&
          !slot.offerCreating &&
          !slot.session.isConnected() &&
          now - slot.createdAt >= 20_000
        ) {
          this.destroyPairSlot(target.pairSecret, true);
          slot = undefined;
        }

        if (!slot) {
          slot =
            this.ensurePairSlot(target.pairSecret, target.peerId, 'direct', {
              peerPubkey,
              roomCode: target.roomCode,
              silent: true,
            }) ?? undefined;
        }
        if (!slot) return;

        if (slot.answerApplied || slot.offerAcceptedFromPubkey) {
          return;
        }

        if (slot.cachedOfferSdp) {
          if (
            immediateFromActivity ||
            now - slot.lastPublishAt.offer >= MIN_PUBLISH_COOLDOWN_MS
          ) {
            slot.lastPublishAt.offer = now;
            await this.publishSlotSignal(slot, 'offer', {
              sdp: slot.cachedOfferSdp,
              targetPubkey: peerPubkey,
            });
          }
          return;
        }

        if (slot.offerCreating) return;
        slot.offerCreating = true;
        slot.offerTargetPubkey = peerPubkey;
        try {
          const offerSdp = await slot.session.createOfferSdp();
          if (this.pairSlots.get(target.pairSecret) !== slot) return;
          slot.cachedOfferSdp = offerSdp;
          slot.lastPublishAt.offer = Date.now();
          await this.publishSlotSignal(slot, 'offer', {
            sdp: offerSdp,
            targetPubkey: peerPubkey,
          });
          this.schedulePairIceFlush(slot, 150);
        } catch {
          // Silent failure while peer is offline — next background tick retries cleanly
          this.destroyPairSlot(target.pairSecret, true);
        } finally {
          slot.offerCreating = false;
        }
        return;
      }

      // Responder (myPubkey < peerPubkey): wait passively for incoming Offer in startDirectInbox /
      // PairAutoReconnectEngine and emit a lightweight presence ping so an already-online
      // initiator wakes up immediately and sends an Offer.
      await this.autoReconnect.publish(target.pairSecret, 'presence', {
        targetPubkey: peerPubkey,
      });
      return;
    }

    // Room or pairSecret fallback: broadcast encrypted presence beacon on the room topic
    await this.autoReconnect.publish(target.pairSecret, 'presence');
  }

  private async handleIncomingDirectSignal(
    directRoomSecret: string,
    senderPubkey: string,
    envelope: NostrSignalEnvelope
  ): Promise<void> {
    const lowerSender = senderPubkey.toLowerCase();
    // Ignore foreground duplicates handled by active ConnectModal signaler
    if (this.signaler && this.currentRoomCode === directRoomSecret) {
      return;
    }
    // Respect manual "Disconnect" (autoReconnect: false) so peer's background retries don't force-reconnect
    if (
      this.disabledAutoReconnectPubkeys.has(lowerSender) ||
      (envelope.senderFingerprint &&
        this.disabledAutoReconnectPeerIds.has(envelope.senderFingerprint))
    ) {
      return;
    }

    const watched = this.autoReconnect.getTopicBySecret(directRoomSecret);
    await this.handleBackgroundPairSignal(
      directRoomSecret,
      watched?.peerId || envelope.senderFingerprint || lowerSender,
      envelope,
      'direct',
      {
        peerPubkey: lowerSender,
        roomCode: watched?.roomCode,
        silent: Boolean(watched),
      }
    );
  }

  private destroyPairSlot(pairSecret: string, destroySession: boolean): void {
    const slot = this.pairSlots.get(pairSecret);
    if (!slot) return;
    if (slot.outboundIceTimer !== null) {
      window.clearTimeout(slot.outboundIceTimer);
      slot.outboundIceTimer = null;
    }
    this.pairSlots.delete(pairSecret);
    if (destroySession) {
      const mappedPeer = this.peerIdByPairSecret.get(pairSecret) || slot.peerId;
      if (this.sessionsByPeerId.get(mappedPeer) !== slot.session) {
        slot.session.destroy();
      }
    }
  }

  private schedulePairIceFlush(slot: PairHandshakeSlot, delayMs = 200): void {
    if (slot.outboundIceTimer !== null || slot.outboundIceQueue.length === 0) return;
    const target = slot.offerTargetPubkey || slot.offerAcceptedFromPubkey || slot.peerPubkey;
    if (!target) return;

    slot.outboundIceTimer = window.setTimeout(() => {
      slot.outboundIceTimer = null;
      if (this.pairSlots.get(slot.pairSecret) !== slot) return;
      const currentTarget =
        slot.offerTargetPubkey || slot.offerAcceptedFromPubkey || slot.peerPubkey;
      if (!currentTarget || slot.outboundIceQueue.length === 0) return;
      const batch = slot.outboundIceQueue.splice(0, 24);
      void this.publishSlotSignal(slot, 'ice', {
        candidates: batch,
        targetPubkey: currentTarget,
      });
      if (slot.outboundIceQueue.length > 0) {
        this.schedulePairIceFlush(slot, 250);
      }
    }, delayMs);
  }

  private ensurePairSlot(
    pairSecret: string,
    fallbackPeerId: string,
    transport: 'pair' | 'direct' | 'room' = 'pair',
    meta?: { peerPubkey?: string; roomCode?: string; silent?: boolean }
  ): PairHandshakeSlot | null {
    const existing = this.pairSlots.get(pairSecret);
    if (existing) {
      if (meta?.peerPubkey && !existing.peerPubkey) {
        existing.peerPubkey = meta.peerPubkey;
      }
      if (meta?.roomCode && !existing.roomCode) {
        existing.roomCode = meta.roomCode;
      }
      return existing;
    }
    if (!this.localIdentity || !this.localSettings) return null;

    let assignedPeerId = this.peerIdByPairSecret.get(pairSecret) || fallbackPeerId;
    let slotRef: PairHandshakeSlot | null = null;
    let promoted = false;
    const isSilent = Boolean(meta?.silent);

    const session = new P2PSession(
      this.localIdentity,
      this.localSettings,
      {
        onStatusChange: (status, detail) => {
          const pid = assignedPeerId;
          if (!pid) return;

          const currentPoolSession = this.sessionsByPeerId.get(pid);
          if (currentPoolSession && currentPoolSession !== session) return;

          // Suppress intermediate/error UI states during silent background reconnect while peer is offline
          if (isSilent && !promoted) {
            if (status === 'failed' || status === 'disconnected') {
              if (slotRef && this.pairSlots.get(pairSecret) === slotRef) {
                this.destroyPairSlot(pairSecret, true);
              }
            }
            return;
          }

          this.peerStatusById.set(pid, status);
          if (status === 'disconnected' || status === 'failed') {
            if (this.sessionsByPeerId.get(pid) === session) {
              this.sessionsByPeerId.delete(pid);
            }
            if (this.activeSession === session) {
              this.activeSession = null;
              this.activeSessionPeerId = null;
            }
            if (slotRef && this.pairSlots.get(pairSecret) === slotRef) {
              this.destroyPairSlot(pairSecret, false);
            }
          }
          this.emitPeerStatuses();
          this.listeners?.onStatusChange(status, detail, pid);
        },
        onIceDiagnostics: (diag) => {
          const pid = assignedPeerId;
          if (!pid) return;
          if (isSilent && !promoted) return;

          this.peerDiagnosticsById.set(pid, diag);
          if (this.focusedPeerId === pid || !this.focusedPeerId) {
            this.listeners?.onIceDiagnostics(diag, pid);
          }
        },
        onIceCandidate: (candidate) => {
          if (!slotRef || this.pairSlots.get(pairSecret) !== slotRef || !candidate.candidate) {
            return;
          }
          if (slotRef.outboundIceQueue.length < 120) {
            slotRef.outboundIceQueue.push(candidate);
          }
          this.schedulePairIceFlush(slotRef, 200);
        },
        onHandshakeComplete: (info) => {
          promoted = true;
          assignedPeerId = info.fingerprint;
          this.peerIdByPairSecret.set(pairSecret, info.fingerprint);

          const prev = this.sessionsByPeerId.get(info.fingerprint);
          if (prev && prev !== session) {
            prev.destroy();
          }

          this.sessionsByPeerId.set(info.fingerprint, session);
          this.peerStatusById.set(info.fingerprint, 'connected');
          if (!this.activeSession || this.focusedPeerId === info.fingerprint) {
            this.activeSession = session;
            this.activeSessionPeerId = info.fingerprint;
          }

          const resolvedPubkey =
            slotRef?.peerPubkey ||
            slotRef?.offerTargetPubkey ||
            slotRef?.offerAcceptedFromPubkey ||
            undefined;
          const resolvedRoomCode =
            slotRef?.roomCode || (transport === 'room' ? pairSecret : undefined);

          this.destroyPairSlot(pairSecret, false);
          this.emitPeerStatuses();
          this.listeners?.onHandshakeComplete({
            ...info,
            nostrPubkey: resolvedPubkey,
            roomCode: resolvedRoomCode,
            pairSecret: transport === 'pair' ? pairSecret : undefined,
            isAutoReconnect: isSilent,
          });
        },
        onPeerProfileUpdate: (profile) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onPeerProfileUpdate(profile, assignedPeerId);
        },
        onProfileSync: (profile) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onProfileSync?.(profile, assignedPeerId);
        },
        onChatMessage: (msg) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onChatMessage(msg, assignedPeerId);
        },
        onMessageAck: (messageId) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onMessageAck(messageId, assignedPeerId);
        },
        onFileIncomingMeta: (messageId, metaItem, timestamp) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onFileIncomingMeta(messageId, metaItem, timestamp, assignedPeerId);
        },
        onFileProgress: (fileId, receivedChunks, progress) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onFileProgress(fileId, receivedChunks, progress, assignedPeerId);
        },
        onFileComplete: (fileId, blob, blobUrl, verified) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onFileComplete(fileId, blob, blobUrl, verified, assignedPeerId);
        },
        onRemoteStream: (stream) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onRemoteStream(stream, assignedPeerId);
        },
        onLocalStream: (stream) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onLocalStream(stream, assignedPeerId);
        },
        onCallEndedByPeer: () => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onCallEndedByPeer(assignedPeerId);
        },
        onCallSignal: (signal) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onCallSignal?.(signal, assignedPeerId);
        },
        onMediaNegotiated: () => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.listeners?.onMediaNegotiated?.(assignedPeerId);
        },
        onStats: (stats) => {
          if (this.sessionsByPeerId.get(assignedPeerId) !== session) return;
          this.peerStatsById.set(assignedPeerId, stats);
          if (this.focusedPeerId === assignedPeerId || !this.focusedPeerId) {
            this.listeners?.onStats(stats, assignedPeerId);
          }
        },
      },
      this.localProfile
    );

    slotRef = {
      pairSecret,
      peerId: assignedPeerId,
      peerPubkey: meta?.peerPubkey,
      roomCode: meta?.roomCode,
      transport,
      silent: isSilent,
      createdAt: Date.now(),
      session,
      offerCreating: false,
      offerTargetPubkey: null,
      cachedOfferSdp: null,
      offerAcceptedFromPubkey: null,
      lastAcceptedOfferSdp: null,
      cachedAnswerSdp: null,
      answerApplied: false,
      outboundIceQueue: [],
      outboundIceTimer: null,
      lastPublishAt: { presence: 0, offer: 0, answer: 0 },
    };

    this.pairSlots.set(pairSecret, slotRef);
    return slotRef;
  }

  private async handleBackgroundPairSignal(
    pairSecret: string,
    peerId: string,
    env: NostrSignalEnvelope,
    transport: 'pair' | 'direct' | 'room' = 'pair',
    meta?: { peerPubkey?: string; roomCode?: string; silent?: boolean }
  ): Promise<void> {
    if (!this.markNonceHandled(pairSecret, env.nonce)) return;

    const resolvedPeerId =
      env.senderFingerprint || this.peerIdByPairSecret.get(pairSecret) || peerId;
    if (resolvedPeerId) {
      if (this.disabledAutoReconnectPeerIds.has(resolvedPeerId)) return;
      const existingLive = this.sessionsByPeerId.get(resolvedPeerId);
      if (existingLive && existingLive.isConnected()) return;
    }

    const remotePubkey = env.nostrPubkey.toLowerCase();
    if (this.disabledAutoReconnectPubkeys.has(remotePubkey)) return;

    let slot = this.ensurePairSlot(pairSecret, resolvedPeerId, transport, {
      peerPubkey: meta?.peerPubkey || (transport === 'direct' ? remotePubkey : undefined),
      roomCode: meta?.roomCode || (transport === 'room' ? pairSecret : undefined),
      silent: meta?.silent ?? true,
    });
    if (!slot) return;

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey.toLowerCase();
    const now = Date.now();

    try {
      if (env.kind === 'presence') {
        if (slot.answerApplied || slot.offerAcceptedFromPubkey) return;

        // Deterministic initiator rule: lexicographically greater nostrPubkey creates the Offer
        const iAmInitiator = myPubkey > remotePubkey;

        if (iAmInitiator) {
          if (slot.cachedOfferSdp && !slot.answerApplied) {
            if (now - slot.lastPublishAt.offer >= MIN_PUBLISH_COOLDOWN_MS) {
              slot.lastPublishAt.offer = now;
              await this.publishSlotSignal(slot, 'offer', {
                sdp: slot.cachedOfferSdp,
                targetPubkey: remotePubkey,
              });
            }
            return;
          }

          if (slot.offerCreating || slot.answerApplied) return;
          slot.offerCreating = true;
          slot.offerTargetPubkey = remotePubkey;

          try {
            const offerSdp = await slot.session.createOfferSdp();
            if (this.pairSlots.get(pairSecret) !== slot) return;
            slot.cachedOfferSdp = offerSdp;
            slot.lastPublishAt.offer = Date.now();
            await this.publishSlotSignal(slot, 'offer', {
              sdp: offerSdp,
              targetPubkey: remotePubkey,
            });
            this.schedulePairIceFlush(slot, 150);
          } finally {
            slot.offerCreating = false;
          }
        } else {
          // Responder replies with presence-ping (throttled) so initiator creates Offer
          if (now - slot.lastPublishAt.presence >= MIN_PUBLISH_COOLDOWN_MS) {
            slot.lastPublishAt.presence = now;
            await this.publishSlotSignal(slot, 'presence', {
              targetPubkey: remotePubkey,
            });
          }
        }
        return;
      }

      if (env.kind === 'offer' && env.sdp) {
        // Simultaneous offer glare resolution:
        if ((slot.cachedOfferSdp || slot.offerCreating) && !slot.answerApplied && !slot.offerAcceptedFromPubkey) {
          if (myPubkey > remotePubkey) {
            if (slot.cachedOfferSdp && now - slot.lastPublishAt.offer >= MIN_PUBLISH_COOLDOWN_MS) {
              slot.lastPublishAt.offer = now;
              await this.publishSlotSignal(slot, 'offer', {
                sdp: slot.cachedOfferSdp,
                targetPubkey: remotePubkey,
              });
            }
            return;
          }
          // Polite peer (myPubkey < remotePubkey): discard half-built local offer slot cleanly
          this.destroyPairSlot(pairSecret, true);
          const freshSlot = this.ensurePairSlot(pairSecret, resolvedPeerId, transport, {
            peerPubkey: meta?.peerPubkey || (transport === 'direct' ? remotePubkey : undefined),
            roomCode: meta?.roomCode || (transport === 'room' ? pairSecret : undefined),
            silent: meta?.silent ?? true,
          });
          if (!freshSlot) return;
          slot = freshSlot;
        }

        const isSameOffer = slot.lastAcceptedOfferSdp === env.sdp;
        if (isSameOffer && slot.cachedAnswerSdp && slot.offerAcceptedFromPubkey === remotePubkey) {
          if (
            slot.session.getDiagnostics().iceConnectionState === 'new' &&
            now - slot.lastPublishAt.answer >= MIN_PUBLISH_COOLDOWN_MS
          ) {
            slot.lastPublishAt.answer = now;
            await this.publishSlotSignal(slot, 'answer', {
              sdp: slot.cachedAnswerSdp,
              targetPubkey: remotePubkey,
            });
          }
          return;
        }

        const isIceRestartOffer =
          Boolean(slot.offerAcceptedFromPubkey === remotePubkey) &&
          !isSameOffer &&
          !slot.session.isConnected();

        if (slot.offerAcceptedFromPubkey && !isIceRestartOffer) return;
        if (slot.answerApplied && !isIceRestartOffer) return;

        slot.offerAcceptedFromPubkey = remotePubkey;
        slot.lastAcceptedOfferSdp = env.sdp;

        const answerSdp = await slot.session.acceptOfferSdpAndCreateAnswer(
          env.sdp,
          isIceRestartOffer
        );
        if (!answerSdp || this.pairSlots.get(pairSecret) !== slot) return;

        slot.cachedAnswerSdp = answerSdp;
        slot.lastPublishAt.answer = Date.now();
        await this.publishSlotSignal(slot, 'answer', {
          sdp: answerSdp,
          targetPubkey: remotePubkey,
        });
        this.schedulePairIceFlush(slot, 150);
        return;
      }

      if (env.kind === 'answer' && env.sdp) {
        if (slot.answerApplied) return;
        if (slot.session.getSignalingState() !== 'have-local-offer') return;
        slot.answerApplied = true;
        await slot.session.applyAnswerSdp(env.sdp);
        this.schedulePairIceFlush(slot, 150);
        return;
      }

      if (env.kind === 'ice' && Array.isArray(env.candidates)) {
        for (const candidate of env.candidates) {
          await slot.session.addRemoteIceCandidate(candidate);
        }
      }
    } catch {
      // Tear down stalled background handshake slot so next tick retries cleanly without UI errors
      this.destroyPairSlot(pairSecret, true);
    }
  }

  // ==================== MANUAL & ROOM SIGNALING HELPERS ====================

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearOutboundIceTimer(): void {
    if (this.outboundIceTimer !== null) {
      window.clearTimeout(this.outboundIceTimer);
      this.outboundIceTimer = null;
    }
  }

  private getRemoteNostrTarget(): string | null {
    return this.offerTargetPubkey || this.offerAcceptedFromPubkey;
  }

  private scheduleOutboundIceFlush(delayMs = 220): void {
    if (this.outboundIceTimer !== null) return;
    if (!this.signaler || this.outboundIceQueue.length === 0) return;
    const target = this.getRemoteNostrTarget();
    if (!target) return;

    const activeSignaler = this.signaler;
    this.outboundIceTimer = window.setTimeout(() => {
      this.outboundIceTimer = null;
      if (this.signaler !== activeSignaler) return;
      const currentTarget = this.getRemoteNostrTarget();
      if (!currentTarget || this.outboundIceQueue.length === 0) return;

      const batch = this.outboundIceQueue.splice(0, 24);
      void activeSignaler.publish('ice', {
        candidates: batch,
        targetPubkey: currentTarget,
      });
      if (this.outboundIceQueue.length > 0) {
        this.scheduleOutboundIceFlush(260);
      }
    }, delayMs);
  }

  private enqueueOutboundIceCandidate(candidate: RTCIceCandidateInit): void {
    if (!this.signaler || !candidate.candidate) return;
    if (this.outboundIceQueue.length < 120) {
      this.outboundIceQueue.push(candidate);
    }
    this.scheduleOutboundIceFlush(220);
  }

  private resetPublishCooldowns(): void {
    this.lastPublishAt = { presence: 0, offer: 0, answer: 0 };
  }

  private async throttledPublish(
    signaler: NostrRoomSignaler,
    kind: 'presence' | 'offer' | 'answer',
    options?: { sdp?: string; targetPubkey?: string },
    force = false
  ): Promise<boolean> {
    const now = Date.now();
    if (!force && now - this.lastPublishAt[kind] < MIN_PUBLISH_COOLDOWN_MS) {
      return false;
    }
    this.lastPublishAt[kind] = now;
    await signaler.publish(kind, options);
    return true;
  }

  private emitNostrStatus(
    roomCode: string | null,
    statusText: string | null,
    error: string | null = null
  ): void {
    if (roomCode !== null && this.currentRoomCode !== roomCode) return;
    this.listeners?.onNostrUpdate({
      activeRoom: this.currentRoomCode,
      statusText,
      error,
      relays: this.relayStatuses,
    });
  }

  private scheduleBackoffRetry(signaler: NostrRoomSignaler, session: P2PSession): void {
    this.clearRetryTimer();
    if (this.signaler !== signaler || this.pendingSession !== session) return;
    if (session.isConnected() || this.answerApplied) return;

    const maxAttempts = this.cachedAnswerSdp ? MAX_ANSWER_RETRIES : RETRY_BACKOFF_MS.length;
    if (this.retryAttempt >= maxAttempts) {
      return;
    }

    const delayMs = RETRY_BACKOFF_MS[Math.min(this.retryAttempt, RETRY_BACKOFF_MS.length - 1)];
    this.retryAttempt += 1;

    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.signaler !== signaler || this.pendingSession !== session) return;
      if (session.isConnected() || this.answerApplied) return;

      const diag = session.getDiagnostics();

      if (this.cachedAnswerSdp && this.offerAcceptedFromPubkey) {
        if (diag.iceConnectionState !== 'new') {
          signaler.clearPendingFrame();
          return;
        }
        void this.throttledPublish(
          signaler,
          'answer',
          { sdp: this.cachedAnswerSdp, targetPubkey: this.offerAcceptedFromPubkey },
          true
        ).finally(() => this.scheduleBackoffRetry(signaler, session));
        return;
      }

      if (this.cachedOfferSdp && this.offerTargetPubkey && !this.answerApplied) {
        void this.throttledPublish(
          signaler,
          'offer',
          { sdp: this.cachedOfferSdp, targetPubkey: this.offerTargetPubkey },
          true
        ).finally(() => this.scheduleBackoffRetry(signaler, session));
        return;
      }

      if (!this.offerCreating && !this.offerAcceptedFromPubkey) {
        void this.throttledPublish(signaler, 'presence', undefined, true).finally(() =>
          this.scheduleBackoffRetry(signaler, session)
        );
      }
    }, delayMs);
  }

  private stopNostrOnly(emit = true): void {
    this.clearRetryTimer();
    this.clearOutboundIceTimer();
    this.outboundIceQueue = [];
    this.retryAttempt = 0;
    this.signaler?.close();
    this.signaler = null;
    this.currentRoomCode = null;
    this.pendingTargetPubkey = null;
    this.relayStatuses = [];
    this.offerCreating = false;
    this.offerTargetPubkey = null;
    this.cachedOfferSdp = null;
    this.offerAcceptedFromPubkey = null;
    this.lastAcceptedOfferSdp = null;
    this.cachedAnswerSdp = null;
    this.answerApplied = false;
    this.nostrIceRestartsSent = 0;
    this.resetPublishCooldowns();

    if (emit) {
      this.listeners?.onNostrUpdate({
        activeRoom: null,
        statusText: null,
        error: null,
        relays: [],
      });
    }
  }

  public resetPendingSignaling(forceCloseActive = false): void {
    this.stopNostrOnly(true);

    if (this.pendingSession) {
      this.pendingSession.destroy();
      this.pendingSession = null;
    }

    if (forceCloseActive) {
      if (this.activeSession) {
        this.activeSession.destroy();
        this.activeSession = null;
      }
      if (this.activeSessionPeerId) {
        this.sessionsByPeerId.delete(this.activeSessionPeerId);
        this.peerStatusById.set(this.activeSessionPeerId, 'disconnected');
        this.activeSessionPeerId = null;
      }
      for (const [pid, sess] of this.sessionsByPeerId.entries()) {
        sess.destroy();
        this.peerStatusById.set(pid, 'disconnected');
      }
      this.sessionsByPeerId.clear();
      this.emitPeerStatuses();
    }

    if (
      this.sessionsByPeerId.size === 0 &&
      (!this.activeSession || !this.activeSession.isConnected())
    ) {
      this.listeners?.onIceDiagnostics(IDLE_ICE_DIAGNOSTICS);
      this.listeners?.onStatusChange('idle');
    }
  }

  public disconnectPeer(peerId: string): void {
    const sess = this.sessionsByPeerId.get(peerId);
    if (sess) {
      sess.destroy();
      this.sessionsByPeerId.delete(peerId);
    }
    if (this.activeSessionPeerId === peerId) {
      this.activeSession = null;
      this.activeSessionPeerId = null;
    }
    this.peerStatusById.set(peerId, 'disconnected');
    this.emitPeerStatuses();
    this.listeners?.onStatusChange('disconnected', undefined, peerId);
  }

  public disconnectAll(): void {
    this.resetPendingSignaling(true);
    this.listeners?.onLocalStream(null);
    this.listeners?.onRemoteStream(new MediaStream());
    this.listeners?.onStatusChange('disconnected');
  }

  private createPendingSession(
    identity: LocalIdentity,
    settings: NetworkSettings,
    roomCode?: string,
    targetPubkey?: string
  ): P2PSession {
    this.localIdentity = identity;
    this.localSettings = settings;
    this.resetPendingSignaling(false);
    this.pendingTargetPubkey = targetPubkey || null;

    let session: P2PSession | null = null;
    let sessionPeerId: string | undefined;

    const isTrackedSession = () => {
      if (!session) return false;
      if (this.pendingSession === session || this.activeSession === session) return true;
      if (sessionPeerId && this.sessionsByPeerId.get(sessionPeerId) === session) return true;
      return false;
    };

    const isLiveSession = () => {
      if (!session) return false;
      if (this.activeSession === session) return true;
      if (sessionPeerId && this.sessionsByPeerId.get(sessionPeerId) === session) return true;
      return false;
    };

    session = new P2PSession(
      identity,
      settings,
      {
        onStatusChange: (status, detail) => {
          if (!isTrackedSession()) return;
          if (sessionPeerId) {
            this.peerStatusById.set(sessionPeerId, status);
            if (status === 'disconnected' || status === 'failed') {
              if (this.sessionsByPeerId.get(sessionPeerId) === session) {
                this.sessionsByPeerId.delete(sessionPeerId);
              }
            }
            this.emitPeerStatuses();
          }
          this.listeners?.onStatusChange(status, detail, sessionPeerId);
        },
        onIceDiagnostics: (diag) => {
          if (session && !isTrackedSession()) return;

          if (
            this.pendingSession === session &&
            this.cachedAnswerSdp &&
            (diag.iceConnectionState === 'checking' ||
              diag.iceConnectionState === 'connected' ||
              diag.iceConnectionState === 'completed')
          ) {
            this.clearRetryTimer();
            this.signaler?.clearPendingFrame();
          }

          if (sessionPeerId) {
            this.peerDiagnosticsById.set(sessionPeerId, diag);
          }
          this.listeners?.onIceDiagnostics(diag, sessionPeerId);
        },
        onIceCandidate: (candidate) => {
          if (!session || this.pendingSession !== session || !this.signaler) return;
          this.enqueueOutboundIceCandidate(candidate);
        },
        onIceRestartOffer: (sdp) => {
          if (!session || this.pendingSession !== session || !this.signaler) return;
          const target = this.offerTargetPubkey;
          if (!target || this.nostrIceRestartsSent >= 3) return;
          if (this.signaler.myPubkey <= target) return;

          this.nostrIceRestartsSent += 1;
          this.answerApplied = false;
          this.cachedOfferSdp = sdp;
          this.retryAttempt = 0;

          this.emitNostrStatus(
            this.currentRoomCode,
            translate('errors.nostrIceRestartSending', { attempt: this.nostrIceRestartsSent })
          );
          const activeSignaler = this.signaler;
          void this.throttledPublish(
            activeSignaler,
            'offer',
            { sdp, targetPubkey: target },
            true
          ).finally(() => {
            this.scheduleOutboundIceFlush(180);
            this.scheduleBackoffRetry(activeSignaler, session!);
          });
        },
        onHandshakeComplete: (info) => {
          if (!session) return;
          sessionPeerId = info.fingerprint;

          const existingForPeer = this.sessionsByPeerId.get(info.fingerprint);
          if (existingForPeer && existingForPeer !== session) {
            existingForPeer.destroy();
          }

          const knownDirectPubkey = this.pendingTargetPubkey || undefined;
          this.disabledAutoReconnectPeerIds.delete(info.fingerprint);
          if (knownDirectPubkey) {
            this.disabledAutoReconnectPubkeys.delete(knownDirectPubkey.toLowerCase());
          }

          this.sessionsByPeerId.set(info.fingerprint, session);
          this.peerStatusById.set(info.fingerprint, 'connected');
          this.activeSession = session;
          this.activeSessionPeerId = info.fingerprint;
          this.pendingSession = null;
          this.stopNostrOnly(true);
          this.emitPeerStatuses();
          this.listeners?.onHandshakeComplete({
            ...info,
            nostrPubkey: knownDirectPubkey,
            roomCode,
            isAutoReconnect: false,
          });
        },
        onPeerProfileUpdate: (profile) => {
          if (!isLiveSession()) return;
          this.listeners?.onPeerProfileUpdate(profile, sessionPeerId);
        },
        onProfileSync: (profile) => {
          if (!isLiveSession()) return;
          this.listeners?.onProfileSync?.(profile, sessionPeerId);
        },
        onChatMessage: (msg) => {
          if (!isLiveSession()) return;
          this.listeners?.onChatMessage(msg, sessionPeerId);
        },
        onMessageAck: (messageId) => {
          if (!isLiveSession()) return;
          this.listeners?.onMessageAck(messageId, sessionPeerId);
        },
        onFileIncomingMeta: (messageId, meta, timestamp) => {
          if (!isLiveSession()) return;
          this.listeners?.onFileIncomingMeta(messageId, meta, timestamp, sessionPeerId);
        },
        onFileProgress: (fileId, receivedChunks, progress) => {
          if (!isLiveSession()) return;
          this.listeners?.onFileProgress(fileId, receivedChunks, progress, sessionPeerId);
        },
        onFileComplete: (fileId, blob, blobUrl, verified) => {
          if (!isLiveSession()) return;
          this.listeners?.onFileComplete(fileId, blob, blobUrl, verified, sessionPeerId);
        },
        onRemoteStream: (stream) => {
          if (!isLiveSession()) return;
          this.listeners?.onRemoteStream(stream, sessionPeerId);
        },
        onLocalStream: (stream) => {
          if (!isLiveSession()) return;
          this.listeners?.onLocalStream(stream, sessionPeerId);
        },
        onCallEndedByPeer: () => {
          if (!isLiveSession()) return;
          this.listeners?.onCallEndedByPeer(sessionPeerId);
        },
        onCallSignal: (signal) => {
          if (!isLiveSession()) return;
          this.listeners?.onCallSignal?.(signal, sessionPeerId);
        },
        onMediaNegotiated: () => {
          if (!isLiveSession()) return;
          this.listeners?.onMediaNegotiated?.(sessionPeerId);
        },
        onStats: (stats) => {
          if (!isLiveSession()) return;
          if (sessionPeerId) {
            this.peerStatsById.set(sessionPeerId, stats);
          }
          this.listeners?.onStats(stats, sessionPeerId);
        },
      },
      this.localProfile
    );

    this.pendingSession = session;
    return session;
  }

  // ==================== MANUAL SIGNALING ====================

  public async createManualOffer(
    identity: LocalIdentity,
    settings: NetworkSettings
  ): Promise<string> {
    const session = this.createPendingSession(identity, settings);
    return session.createManualOfferCode();
  }

  public async acceptManualOffer(
    offerCode: string,
    identity: LocalIdentity,
    settings: NetworkSettings
  ): Promise<string> {
    const session = this.createPendingSession(identity, settings);
    const { answerCode } = await session.acceptManualOfferCode(offerCode);
    return answerCode;
  }

  public async applyManualAnswer(answerCode: string): Promise<void> {
    const session = this.pendingSession;
    if (!session) {
      throw new Error(translate('errors.offerStepFirst', { state: 'idle' }));
    }
    await session.applyManualAnswerCode(answerCode);
  }

  // ==================== DECENTRALIZED NOSTR ROOM SIGNALING ====================

  public async startNostrRoom(
    roomCode: string,
    identity: LocalIdentity,
    settings: NetworkSettings,
    options?: {
      targetPubkey?: string;
      targetLabel?: string;
      usePersistentKey?: boolean;
    }
  ): Promise<void> {
    const normalizedTarget = options?.targetPubkey
      ? normalizeNostrPubkey(options.targetPubkey) || options.targetPubkey.toLowerCase()
      : undefined;

    if (normalizedTarget) {
      this.disabledAutoReconnectPubkeys.delete(normalizedTarget);
    }

    const session = this.createPendingSession(
      identity,
      settings,
      normalizedTarget ? undefined : roomCode,
      normalizedTarget
    );
    this.currentRoomCode = roomCode;

    const emitNostr = (statusText: string | null, error: string | null = null) => {
      this.emitNostrStatus(roomCode, statusText, error);
    };

    emitNostr(translate('errors.nostrConnectRelaysStart'));

    const persistentSecretKey = options?.usePersistentKey
      ? getOrCreatePersistentNostrIdentity().secretKey
      : undefined;
    const extraTags = options?.usePersistentKey ? [DIRECT_SIGNAL_TAG] : [];

    const signaler = new NostrRoomSignaler(
      settings.nostrRelays,
      roomCode,
      identity,
      {
        onRelayStatuses: (statuses) => {
          if (this.signaler !== signaler) return;
          this.relayStatuses = statuses;
          this.listeners?.onNostrUpdate({
            activeRoom: this.currentRoomCode,
            statusText: null,
            error: null,
            relays: statuses,
          });
        },
        onError: (msg) => {
          if (this.signaler !== signaler) return;
          emitNostr(null, msg);
        },
        onSignal: async (env: NostrSignalEnvelope) => {
          if (this.signaler !== signaler || this.pendingSession !== session) return;

          try {
            if (env.kind === 'presence') {
              if (this.answerApplied || this.offerAcceptedFromPubkey) return;

              // Glare resolution: lexicographically greater secp256k1 Nostr pubkey initiates
              const iAmInitiator = signaler.myPubkey > env.nostrPubkey;

              if (iAmInitiator) {
                if (this.cachedOfferSdp && !this.answerApplied) {
                  const sent = await this.throttledPublish(signaler, 'offer', {
                    sdp: this.cachedOfferSdp,
                    targetPubkey: env.nostrPubkey,
                  });
                  if (sent) {
                    emitNostr(translate('errors.nostrResendOffer', { alias: env.alias }));
                  }
                  return;
                }

                if (this.offerCreating || this.answerApplied) return;
                this.offerCreating = true;
                this.offerTargetPubkey = env.nostrPubkey;
                this.clearRetryTimer();
                emitNostr(translate('errors.nostrFoundInitiatorIce', { alias: env.alias }));

                try {
                  const offerSdp = await session.createOfferSdp();
                  if (this.signaler !== signaler || this.pendingSession !== session) return;
                  this.cachedOfferSdp = offerSdp;
                  this.retryAttempt = 0;
                  await this.throttledPublish(
                    signaler,
                    'offer',
                    { sdp: offerSdp, targetPubkey: env.nostrPubkey },
                    true
                  );
                  this.scheduleOutboundIceFlush(150);
                  emitNostr(translate('errors.nostrSentOfferWaiting', { alias: env.alias }));
                  this.scheduleBackoffRetry(signaler, session);
                } finally {
                  this.offerCreating = false;
                }
              } else {
                emitNostr(translate('errors.nostrFoundPeerWaitingOffer', { alias: env.alias }));
                await this.throttledPublish(signaler, 'presence');
              }
              return;
            }

            if (env.kind === 'offer' && env.sdp) {
              // Simultaneous direct-connect glare: polite peer (myPubkey < peerPubkey) rolls back and accepts
              if (this.cachedOfferSdp && !this.answerApplied && !this.offerAcceptedFromPubkey) {
                if (signaler.myPubkey > env.nostrPubkey) {
                  return;
                }
                this.cachedOfferSdp = null;
                this.offerTargetPubkey = null;
                this.offerCreating = false;
              }

              const isSameOffer = this.lastAcceptedOfferSdp === env.sdp;

              if (
                isSameOffer &&
                this.cachedAnswerSdp &&
                this.offerAcceptedFromPubkey === env.nostrPubkey
              ) {
                if (session.getDiagnostics().iceConnectionState === 'new') {
                  const sent = await this.throttledPublish(signaler, 'answer', {
                    sdp: this.cachedAnswerSdp,
                    targetPubkey: env.nostrPubkey,
                  });
                  if (sent) {
                    emitNostr(translate('errors.nostrResendAnswer', { alias: env.alias }));
                  }
                }
                return;
              }

              const isIceRestartOffer =
                Boolean(this.offerAcceptedFromPubkey === env.nostrPubkey) &&
                !isSameOffer &&
                !session.isConnected();

              if (this.offerAcceptedFromPubkey && !isIceRestartOffer) return;
              if (this.answerApplied && !isIceRestartOffer) return;

              this.offerAcceptedFromPubkey = env.nostrPubkey;
              this.lastAcceptedOfferSdp = env.sdp;
              this.clearRetryTimer();
              emitNostr(
                isIceRestartOffer
                  ? translate('errors.nostrGotIceRestartOffer', { alias: env.alias })
                  : translate('errors.nostrGotOfferGenAnswer', { alias: env.alias })
              );

              const answerSdp = await session.acceptOfferSdpAndCreateAnswer(
                env.sdp,
                isIceRestartOffer
              );
              if (!answerSdp || this.signaler !== signaler || this.pendingSession !== session) {
                return;
              }

              this.cachedAnswerSdp = answerSdp;
              this.retryAttempt = 0;
              await this.throttledPublish(
                signaler,
                'answer',
                { sdp: answerSdp, targetPubkey: env.nostrPubkey },
                true
              );
              this.scheduleOutboundIceFlush(150);
              emitNostr(translate('errors.nostrSentAnswerEstablishing', { alias: env.alias }));
              this.scheduleBackoffRetry(signaler, session);
              return;
            }

            if (env.kind === 'answer' && env.sdp) {
              if (this.answerApplied) return;
              if (session.getSignalingState() !== 'have-local-offer') return;
              this.answerApplied = true;
              this.clearRetryTimer();
              signaler.clearPendingFrame();
              emitNostr(translate('errors.nostrGotAnswerEstablishing', { alias: env.alias }));
              await session.applyAnswerSdp(env.sdp);
              this.scheduleOutboundIceFlush(150);
              return;
            }

            if (env.kind === 'ice' && Array.isArray(env.candidates)) {
              for (const candidate of env.candidates) {
                await session.addRemoteIceCandidate(candidate);
              }
            }
          } catch (err) {
            emitNostr(
              null,
              err instanceof Error
                ? translate('errors.nostrSignalingErrorPrefix', { err: err.message })
                : translate('errors.nostrSignalingErrorGeneric')
            );
          }
        },
      },
      persistentSecretKey,
      extraTags
    );

    this.signaler = signaler;
    await signaler.connect();
    if (this.signaler !== signaler || this.pendingSession !== session) return;

    if (normalizedTarget) {
      const targetDisplay = options?.targetLabel || `${normalizedTarget.slice(0, 10)}…`;
      this.offerCreating = true;
      this.offerTargetPubkey = normalizedTarget;
      this.clearRetryTimer();
      emitNostr(translate('errors.nostrDirectOfferSending', { target: targetDisplay }));

      try {
        const offerSdp = await session.createOfferSdp();
        if (this.signaler !== signaler || this.pendingSession !== session) return;
        this.cachedOfferSdp = offerSdp;
        this.retryAttempt = 0;
        await this.throttledPublish(
          signaler,
          'offer',
          { sdp: offerSdp, targetPubkey: normalizedTarget },
          true
        );
        this.scheduleOutboundIceFlush(150);
        emitNostr(translate('errors.nostrSentOfferWaiting', { alias: targetDisplay }));
        this.scheduleBackoffRetry(signaler, session);
      } finally {
        this.offerCreating = false;
      }
      return;
    }

    emitNostr(translate('errors.nostrRoomOpenWaiting'));
    this.retryAttempt = 0;
    await this.throttledPublish(signaler, 'presence', undefined, true);
    this.scheduleBackoffRetry(signaler, session);
  }

  /**
   * Connects directly to a peer resolved by Nostr hex pubkey or npub, reusing the
   * existing NostrRoomSignaler + P2PSession WebRTC offer/answer handshake pipeline.
   */
  public async connectByNostrPubkey(
    targetPubkeyOrNpub: string,
    identity: LocalIdentity,
    settings: NetworkSettings,
    targetLabel?: string
  ): Promise<void> {
    const normalizedPubkey = normalizeNostrPubkey(targetPubkeyOrNpub);
    if (!normalizedPubkey) {
      throw new Error(translate('errors.nostrInvalidPubkey'));
    }

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey.toLowerCase();
    if (normalizedPubkey === myPubkey) {
      throw new Error(translate('connect.usernameSelfError'));
    }

    const directRoomSecret = buildDirectPubkeyRoomSecret(myPubkey, normalizedPubkey);
    await this.startNostrRoom(directRoomSecret, identity, settings, {
      targetPubkey: normalizedPubkey,
      targetLabel,
      usePersistentKey: true,
    });
  }
}

export const p2pManager = new P2PManagerSingleton();