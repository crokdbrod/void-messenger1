import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { translate } from '../i18n';
import type {
  GroupCallPeerState,
  GroupCallSignalFrame,
  LocalIdentity,
  NetworkSettings,
  RoomEntity,
  RoomMember,
  RoomMessage,
  RoomType,
  ServerChannel,
  ServerChannelKind,
  UserProfile,
} from '../types/messenger';
import {
  decodeRoomInviteLink,
  decryptText,
  deriveRoomKey,
  encodeRoomInviteLink,
  encryptText,
  generateChannelSigningKeyPair,
  generateRoomCode,
  hashRoomTag,
  signChannelPost,
  verifyChannelPostSignature,
} from './crypto';
import { buildRtcConfiguration } from './iceConfig';
import { getRTCPeerConnectionConstructor } from './webrtcSession';

const ROOMS_DB_NAME = 'void_rooms_db';
const ROOMS_DB_VERSION = 1;
const ROOMS_STORE = 'rooms';
const ROOM_MSGS_STORE = 'room_messages';
const ROOMS_META_LS_KEY = 'void_rooms_meta_v1';

const NOSTR_KIND_MESH = 1;
const MESH_PREFIX = 'voidm1:';
const ICE_BATCH_DELAY_MS = 180; // Batches trickle ICE candidates (150-200ms) to avoid Nostr rate-limit
const PRESENCE_INTERVAL_MS = 18_000;

export const CHANNEL_DEFAULT_REACTIONS = ['👍', '🔥', '❤️', '👀', '🎉'];

type MeshSignalPayload =
  | {
      kind: 'mesh-presence';
      nostrPubkey: string;
      peerId: string;
      name: string;
      avatar?: string | null;
      ts: number;
    }
  | {
      kind: 'mesh-offer';
      nostrPubkey: string;
      targetPubkey: string;
      peerId: string;
      name: string;
      avatar?: string | null;
      sdp: string;
      ts: number;
    }
  | {
      kind: 'mesh-answer';
      nostrPubkey: string;
      targetPubkey: string;
      peerId: string;
      name: string;
      avatar?: string | null;
      sdp: string;
      ts: number;
    }
  | {
      kind: 'mesh-ice-batch';
      nostrPubkey: string;
      targetPubkey: string;
      peerId: string;
      candidates: RTCIceCandidateInit[];
      ts: number;
    };

type RoomWireFrame =
  | {
      type: 'room-hello';
      peerId: string;
      name: string;
      avatar?: string | null;
      callState?: GroupCallPeerState | null;
    }
  | {
      type: 'room-msg';
      message: RoomMessage;
    }
  | {
      type: 'room-sync-req';
      knownIds: string[];
      sinceTs: number;
    }
  | {
      type: 'room-sync-res';
      messages: RoomMessage[];
    }
  | {
      type: 'room-reaction';
      msgId: string;
      emoji: string;
      peerId: string;
    }
  | {
      type: 'room-channels-sync';
      channels: ServerChannel[];
      ownerId: string;
    }
  | {
      type: 'mesh-renegotiate-offer';
      sdp: string;
    }
  | {
      type: 'mesh-renegotiate-answer';
      sdp: string;
    }
  | GroupCallSignalFrame;

interface EncryptedWireWrapper {
  iv: string;
  ct: string;
}

interface MeshPeerConn {
  nostrPubkey: string;
  peerId: string;
  name: string;
  avatar: string | null;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  remoteStream: MediaStream;
  pendingIce: RTCIceCandidateInit[];
  outboundIceBatch: RTCIceCandidateInit[];
  iceBatchTimer: number | null;
  renegotiating: boolean;
  offerSent: boolean;
  connected: boolean;
}

export interface RoomCallMediaHooks {
  onCallSignal: (roomId: string, frame: GroupCallSignalFrame) => void;
  onRemoteStream: (roomId: string, peerId: string, stream: MediaStream) => void;
  onPeerDisconnected: (roomId: string, peerId: string) => void;
  getLocalCallStateForRoom: (roomId: string) => {
    peerState: GroupCallPeerState | null;
    localStream: MediaStream | null;
  };
}

export interface RoomManagerSnapshot {
  rooms: RoomEntity[];
  messagesByRoom: Record<string, RoomMessage[]>;
  onlinePeersByRoom: Record<string, string[]>;
  activeCallPeersByRoom: Record<string, GroupCallPeerState[]>;
}

type RoomStoreListener = (snapshot: RoomManagerSnapshot) => void;

function buildIceConfig(settings: NetworkSettings): RTCConfiguration {
  return buildRtcConfiguration(settings, 4);
}

class MeshRoomSession {
  private secretKey: Uint8Array;
  public readonly myNostrPubkey: string;
  private roomKey: CryptoKey | null = null;
  private roomTag = '';
  private sockets = new Map<string, WebSocket>();
  private seenEvents = new Set<string>();
  private localChannel: BroadcastChannel | null = null;
  private peersByNostr = new Map<string, MeshPeerConn>();
  private peersById = new Map<string, MeshPeerConn>();
  private presenceTimer: number | null = null;
  private destroyed = false;
  private subIdRoom = `vmr_${Math.random().toString(36).slice(2, 8)}`;
  private subIdDirect = `vmd_${Math.random().toString(36).slice(2, 8)}`;

  constructor(
    public readonly room: RoomEntity,
    private getIdentity: () => LocalIdentity | null,
    private getProfile: () => UserProfile | null,
    private getSettings: () => NetworkSettings,
    private callbacks: {
      onWireFrame: (roomId: string, fromPeerId: string, frame: RoomWireFrame) => void;
      onPeerOpen: (roomId: string, peerId: string, name: string, avatar: string | null) => void;
      onPeerClose: (roomId: string, peerId: string) => void;
      onRemoteStream: (roomId: string, peerId: string, stream: MediaStream) => void;
      getLocalMediaForRoom: (roomId: string) => MediaStream | null;
      getLocalCallStateForRoom: (roomId: string) => GroupCallPeerState | null;
    }
  ) {
    this.secretKey = generateSecretKey();
    this.myNostrPubkey = getPublicKey(this.secretKey);
  }

  public async start(): Promise<void> {
    if (this.destroyed) return;
    try {
      this.roomKey = await deriveRoomKey(this.room.roomSecret);
      this.roomTag = await hashRoomTag(`mesh:${this.room.roomSecret}`);

      if (typeof BroadcastChannel !== 'undefined') {
        try {
          this.localChannel = new BroadcastChannel(`void_mesh_room_${this.roomTag}`);
          this.localChannel.onmessage = (ev) => {
            const data = ev.data as { id?: string; pubkey?: string; content?: string } | undefined;
            if (data?.id && data?.content && data.pubkey !== this.myNostrPubkey) {
              void this.handleIncomingSignal(data.id, data.pubkey || '', data.content);
            }
          };
        } catch {
          this.localChannel = null;
        }
      }

      const settings = this.getSettings();
      const relays = Array.from(
        new Set(
          settings.nostrRelays
            .map((r) => r.trim())
            .filter((r) => r.startsWith('wss://') || r.startsWith('ws://'))
        )
      ).slice(0, 4);

      for (const url of relays) {
        this.openRelay(url);
      }

      window.setTimeout(() => {
        if (!this.destroyed) {
          void this.publishPresence();
        }
      }, 900);

      this.presenceTimer = window.setInterval(() => {
        if (!this.destroyed && this.peersById.size < 6) {
          void this.publishPresence();
        }
      }, PRESENCE_INTERVAL_MS);
    } catch {
      // Never crash room UI on network boot failure
    }
  }

  private openRelay(url: string): void {
    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.onopen = () => {
        if (this.destroyed) {
          ws.close();
          return;
        }
        const since = Math.floor(Date.now() / 1000) - 90;
        ws.send(
          JSON.stringify([
            'REQ',
            this.subIdRoom,
            { kinds: [NOSTR_KIND_MESH], '#t': [this.roomTag], since, limit: 40 },
          ])
        );
        ws.send(
          JSON.stringify([
            'REQ',
            this.subIdDirect,
            { kinds: [NOSTR_KIND_MESH], '#p': [this.myNostrPubkey], since, limit: 40 },
          ])
        );
      };

      ws.onmessage = (ev) => {
        if (this.destroyed || typeof ev.data !== 'string') return;
        try {
          const parsed = JSON.parse(ev.data) as unknown[];
          if (parsed[0] === 'EVENT' && parsed[2] && typeof parsed[2] === 'object') {
            const event = parsed[2] as { id?: string; pubkey?: string; content?: string };
            if (event.id && event.content && event.pubkey !== this.myNostrPubkey) {
              void this.handleIncomingSignal(event.id, event.pubkey || '', event.content);
            }
          }
        } catch {
          // Ignore non-JSON frames
        }
      };

      ws.onerror = () => {
        // Silent fallback across other relays
      };

      ws.onclose = () => {
        this.sockets.delete(url);
      };
    } catch {
      // Ignore invalid WebSocket URL
    }
  }

  private async publishSignal(payload: MeshSignalPayload, targetPubkey?: string): Promise<void> {
    if (this.destroyed || !this.roomKey) return;
    try {
      const enc = await encryptText(this.roomKey, JSON.stringify(payload));
      const content = `${MESH_PREFIX}${enc.iv}.${enc.ciphertext}`;
      const tags: string[][] = [['t', this.roomTag]];
      if (targetPubkey) {
        tags.push(['p', targetPubkey]);
      }

      const signed = finalizeEvent(
        {
          kind: NOSTR_KIND_MESH,
          created_at: Math.floor(Date.now() / 1000),
          tags,
          content,
        },
        this.secretKey
      );

      this.seenEvents.add(signed.id);

      try {
        this.localChannel?.postMessage({
          id: signed.id,
          pubkey: signed.pubkey,
          content: signed.content,
        });
      } catch {
        // Ignore BroadcastChannel error
      }

      const frame = JSON.stringify(['EVENT', signed]);
      for (const ws of this.sockets.values()) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(frame);
          } catch {
            // Ignore closed relay socket
          }
        }
      }
    } catch {
      // Ignore transient encryption/publish error
    }
  }

  private async publishPresence(): Promise<void> {
    const id = this.getIdentity();
    if (!id) return;
    const profile = this.getProfile();
    await this.publishSignal({
      kind: 'mesh-presence',
      nostrPubkey: this.myNostrPubkey,
      peerId: id.fingerprint,
      name: profile?.nickname || id.alias,
      avatar: profile?.avatar ?? id.avatarDataUrl ?? null,
      ts: Date.now(),
    });
  }

  private async handleIncomingSignal(
    eventId: string,
    senderPubkey: string,
    content: string
  ): Promise<void> {
    if (this.destroyed || !this.roomKey) return;
    if (this.seenEvents.has(eventId)) return;
    if (!content.startsWith(MESH_PREFIX)) return;
    this.seenEvents.add(eventId);
    if (this.seenEvents.size > 400) {
      const first = this.seenEvents.values().next().value;
      if (first) this.seenEvents.delete(first);
    }

    try {
      const body = content.slice(MESH_PREFIX.length);
      const dot = body.indexOf('.');
      if (dot <= 0) return;
      const iv = body.slice(0, dot);
      const ct = body.slice(dot + 1);
      const plain = await decryptText(this.roomKey, iv, ct);
      const signal = JSON.parse(plain) as MeshSignalPayload;
      if (!signal || !signal.kind || signal.nostrPubkey === this.myNostrPubkey) return;
      if ('targetPubkey' in signal && signal.targetPubkey !== this.myNostrPubkey) return;

      const myId = this.getIdentity();
      if (!myId || signal.peerId === myId.fingerprint) return;

      if (signal.kind === 'mesh-presence') {
        const existing = this.peersByNostr.get(signal.nostrPubkey);
        if (existing && existing.connected) return;

        // Deterministic initiator glare resolution: lexicographically higher Nostr pubkey creates Offer
        if (this.myNostrPubkey > signal.nostrPubkey) {
          const peer = this.ensurePeerConn(
            signal.nostrPubkey,
            signal.peerId,
            signal.name,
            signal.avatar ?? null
          );
          if (peer && !peer.offerSent && peer.pc.signalingState === 'stable') {
            peer.offerSent = true;
            await this.initiateOfferToPeer(peer);
          }
        } else if (!existing) {
          // Announce back once so initiator discovers us
          void this.publishPresence();
        }
        return;
      }

      if (signal.kind === 'mesh-offer') {
        const peer = this.ensurePeerConn(
          signal.nostrPubkey,
          signal.peerId,
          signal.name,
          signal.avatar ?? null
        );
        if (!peer) return;
        await this.acceptOfferFromPeer(peer, signal.sdp);
        return;
      }

      if (signal.kind === 'mesh-answer') {
        const peer = this.peersByNostr.get(signal.nostrPubkey);
        if (!peer || peer.pc.signalingState !== 'have-local-offer') return;
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        await this.flushPendingIce(peer);
        return;
      }

      if (signal.kind === 'mesh-ice-batch' && Array.isArray(signal.candidates)) {
        const peer =
          this.peersByNostr.get(signal.nostrPubkey) ||
          this.peersByNostr.get(senderPubkey);
        if (!peer) return;
        for (const cand of signal.candidates) {
          if (peer.pc.remoteDescription) {
            try {
              await peer.pc.addIceCandidate(cand);
            } catch {
              // Ignore stale ICE candidate
            }
          } else {
            peer.pendingIce.push(cand);
          }
        }
      }
    } catch {
      // Ignore undecryptable or malformed frames from unrelated rooms
    }
  }

  private ensurePeerConn(
    nostrPubkey: string,
    peerId: string,
    name: string,
    avatar: string | null
  ): MeshPeerConn | null {
    const existing = this.peersByNostr.get(nostrPubkey);
    if (existing) {
      existing.name = name || existing.name;
      if (avatar !== undefined) existing.avatar = avatar;
      return existing;
    }

    const PC = getRTCPeerConnectionConstructor();
    if (!PC) return null;

    // Close older connection if same peerId reconnected with a new ephemeral Nostr key
    const oldSamePeer = this.peersById.get(peerId);
    if (oldSamePeer && oldSamePeer.nostrPubkey !== nostrPubkey) {
      this.cleanupPeer(oldSamePeer);
    }

    const pc = new PC(buildIceConfig(this.getSettings()));
    const peer: MeshPeerConn = {
      nostrPubkey,
      peerId,
      name: name || translate('rooms.roleMember'),
      avatar,
      pc,
      dc: null,
      remoteStream: new MediaStream(),
      pendingIce: [],
      outboundIceBatch: [],
      iceBatchTimer: null,
      renegotiating: false,
      offerSent: false,
      connected: false,
    };

    // Attach active local call media stream immediately if user is already in this room's call
    const localMedia = this.callbacks.getLocalMediaForRoom(this.room.id);
    if (localMedia) {
      for (const track of localMedia.getTracks()) {
        try {
          pc.addTrack(track, localMedia);
        } catch {
          // Ignore duplicate track
        }
      }
    }

    // Batched ICE candidate trickle (180ms window) to protect public Nostr relays from rate-limit
    pc.onicecandidate = (ev) => {
      if (this.destroyed || !ev.candidate) return;
      peer.outboundIceBatch.push(ev.candidate.toJSON());
      if (peer.iceBatchTimer === null) {
        peer.iceBatchTimer = window.setTimeout(() => {
          peer.iceBatchTimer = null;
          if (this.destroyed || peer.outboundIceBatch.length === 0) return;
          const batch = peer.outboundIceBatch.splice(0, 24);
          const myId = this.getIdentity();
          if (!myId) return;
          void this.publishSignal(
            {
              kind: 'mesh-ice-batch',
              nostrPubkey: this.myNostrPubkey,
              targetPubkey: peer.nostrPubkey,
              peerId: myId.fingerprint,
              candidates: batch,
              ts: Date.now(),
            },
            peer.nostrPubkey
          );
        }, ICE_BATCH_DELAY_MS);
      }
    };

    pc.ondatachannel = (ev) => {
      this.bindDataChannel(peer, ev.channel);
    };

    pc.ontrack = (ev) => {
      if (this.destroyed) return;
      const incomingStream = ev.streams && ev.streams[0];
      if (incomingStream) {
        for (const t of incomingStream.getTracks()) {
          if (!peer.remoteStream.getTracks().some((x) => x.id === t.id)) {
            peer.remoteStream.addTrack(t);
          }
        }
      } else if (!peer.remoteStream.getTracks().some((x) => x.id === ev.track.id)) {
        peer.remoteStream.addTrack(ev.track);
      }

      ev.track.onended = () => {
        peer.remoteStream.removeTrack(ev.track);
        this.callbacks.onRemoteStream(
          this.room.id,
          peer.peerId,
          new MediaStream(peer.remoteStream.getTracks())
        );
      };

      this.callbacks.onRemoteStream(
        this.room.id,
        peer.peerId,
        new MediaStream(peer.remoteStream.getTracks())
      );
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.cleanupPeer(peer);
      }
    };

    this.peersByNostr.set(nostrPubkey, peer);
    this.peersById.set(peerId, peer);
    return peer;
  }

  private bindDataChannel(peer: MeshPeerConn, dc: RTCDataChannel): void {
    peer.dc = dc;
    dc.onopen = () => {
      if (this.destroyed) return;
      peer.connected = true;
      this.callbacks.onPeerOpen(this.room.id, peer.peerId, peer.name, peer.avatar);

      const myId = this.getIdentity();
      const myProfile = this.getProfile();
      if (myId) {
        void this.sendWireToPeer(peer, {
          type: 'room-hello',
          peerId: myId.fingerprint,
          name: myProfile?.nickname || myId.alias,
          avatar: myProfile?.avatar ?? myId.avatarDataUrl ?? null,
          callState: this.callbacks.getLocalCallStateForRoom(this.room.id),
        });
      }
    };

    dc.onmessage = (ev) => {
      if (this.destroyed || typeof ev.data !== 'string' || !this.roomKey) return;
      void (async () => {
        try {
          const wrapped = JSON.parse(ev.data) as EncryptedWireWrapper;
          if (!wrapped?.iv || !wrapped?.ct || !this.roomKey) return;
          const plain = await decryptText(this.roomKey, wrapped.iv, wrapped.ct);
          const frame = JSON.parse(plain) as RoomWireFrame;
          if (!frame || !frame.type) return;

          if (frame.type === 'mesh-renegotiate-offer') {
            await this.handleInBandOffer(peer, frame.sdp);
            return;
          }
          if (frame.type === 'mesh-renegotiate-answer') {
            await this.handleInBandAnswer(peer, frame.sdp);
            return;
          }

          this.callbacks.onWireFrame(this.room.id, peer.peerId, frame);
        } catch {
          // Ignore malformed or undecryptable frame
        }
      })();
    };

    dc.onclose = () => {
      if (!this.destroyed) {
        this.cleanupPeer(peer);
      }
    };
  }

  private async initiateOfferToPeer(peer: MeshPeerConn): Promise<void> {
    try {
      const dc = peer.pc.createDataChannel('void-mesh', { ordered: true });
      this.bindDataChannel(peer, dc);

      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      const sdp = peer.pc.localDescription?.sdp;
      const myId = this.getIdentity();
      const myProfile = this.getProfile();
      if (!sdp || !myId) return;

      await this.publishSignal(
        {
          kind: 'mesh-offer',
          nostrPubkey: this.myNostrPubkey,
          targetPubkey: peer.nostrPubkey,
          peerId: myId.fingerprint,
          name: myProfile?.nickname || myId.alias,
          avatar: myProfile?.avatar ?? myId.avatarDataUrl ?? null,
          sdp,
          ts: Date.now(),
        },
        peer.nostrPubkey
      );
    } catch {
      peer.offerSent = false;
    }
  }

  private async acceptOfferFromPeer(peer: MeshPeerConn, sdp: string): Promise<void> {
    try {
      if (peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setLocalDescription({ type: 'rollback' });
      }
      if (peer.pc.signalingState !== 'stable') return;

      await peer.pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushPendingIce(peer);
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      const answerSdp = peer.pc.localDescription?.sdp;
      const myId = this.getIdentity();
      const myProfile = this.getProfile();
      if (!answerSdp || !myId) return;

      await this.publishSignal(
        {
          kind: 'mesh-answer',
          nostrPubkey: this.myNostrPubkey,
          targetPubkey: peer.nostrPubkey,
          peerId: myId.fingerprint,
          name: myProfile?.nickname || myId.alias,
          avatar: myProfile?.avatar ?? myId.avatarDataUrl ?? null,
          sdp: answerSdp,
          ts: Date.now(),
        },
        peer.nostrPubkey
      );
    } catch {
      // Ignore glare race
    }
  }

  private async flushPendingIce(peer: MeshPeerConn): Promise<void> {
    const queued = peer.pendingIce.splice(0);
    for (const c of queued) {
      try {
        await peer.pc.addIceCandidate(c);
      } catch {
        // Ignore stale candidate
      }
    }
  }

  private async handleInBandOffer(peer: MeshPeerConn, sdp: string): Promise<void> {
    if (peer.renegotiating) return;
    peer.renegotiating = true;
    try {
      if (peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setLocalDescription({ type: 'rollback' });
      }
      if (peer.pc.signalingState !== 'stable') return;
      await peer.pc.setRemoteDescription({ type: 'offer', sdp });
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      if (peer.pc.localDescription?.sdp) {
        await this.sendWireToPeer(peer, {
          type: 'mesh-renegotiate-answer',
          sdp: peer.pc.localDescription.sdp,
        });
      }
    } catch {
      // Ignore renegotiation collision
    } finally {
      peer.renegotiating = false;
    }
  }

  private async handleInBandAnswer(peer: MeshPeerConn, sdp: string): Promise<void> {
    if (peer.pc.signalingState !== 'have-local-offer') return;
    try {
      await peer.pc.setRemoteDescription({ type: 'answer', sdp });
    } catch {
      // Ignore
    }
  }

  private async renegotiatePeer(peer: MeshPeerConn): Promise<void> {
    if (!peer.dc || peer.dc.readyState !== 'open') return;
    if (peer.renegotiating || peer.pc.signalingState !== 'stable') return;
    peer.renegotiating = true;
    try {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      if (peer.pc.localDescription?.sdp) {
        await this.sendWireToPeer(peer, {
          type: 'mesh-renegotiate-offer',
          sdp: peer.pc.localDescription.sdp,
        });
      }
    } catch {
      // Ignore renegotiation failure
    } finally {
      peer.renegotiating = false;
    }
  }

  public async attachLocalStream(stream: MediaStream): Promise<void> {
    for (const peer of this.peersById.values()) {
      try {
        for (const sender of peer.pc.getSenders()) {
          if (sender.track) {
            peer.pc.removeTrack(sender);
          }
        }
        for (const track of stream.getTracks()) {
          peer.pc.addTrack(track, stream);
        }
        await this.renegotiatePeer(peer);
      } catch {
        // Ignore single peer track error
      }
    }
  }

  public async detachLocalStream(): Promise<void> {
    for (const peer of this.peersById.values()) {
      try {
        let removed = false;
        for (const sender of peer.pc.getSenders()) {
          if (sender.track) {
            peer.pc.removeTrack(sender);
            removed = true;
          }
        }
        if (removed) {
          await this.renegotiatePeer(peer);
        }
      } catch {
        // Ignore
      }
    }
  }

  public async replaceLocalTrack(
    kind: 'audio' | 'video',
    newTrack: MediaStreamTrack | null,
    stream: MediaStream
  ): Promise<void> {
    for (const peer of this.peersById.values()) {
      try {
        const sender = peer.pc.getSenders().find((s) => s.track?.kind === kind);
        if (sender) {
          await sender.replaceTrack(newTrack);
        } else if (newTrack) {
          peer.pc.addTrack(newTrack, stream);
          await this.renegotiatePeer(peer);
        }
      } catch {
        // Ignore single peer switch error
      }
    }
  }

  public async sendWireToPeerId(peerId: string, frame: RoomWireFrame): Promise<void> {
    const peer = this.peersById.get(peerId);
    if (peer) {
      await this.sendWireToPeer(peer, frame);
    }
  }

  private async sendWireToPeer(peer: MeshPeerConn, frame: RoomWireFrame): Promise<void> {
    if (this.destroyed || !this.roomKey || !peer.dc || peer.dc.readyState !== 'open') return;
    try {
      const enc = await encryptText(this.roomKey, JSON.stringify(frame));
      const payload: EncryptedWireWrapper = { iv: enc.iv, ct: enc.ciphertext };
      peer.dc.send(JSON.stringify(payload));
    } catch {
      // Ignore transient send error
    }
  }

  public async broadcastWire(frame: RoomWireFrame): Promise<void> {
    const peers = Array.from(this.peersById.values());
    await Promise.all(peers.map((p) => this.sendWireToPeer(p, frame)));
  }

  public getConnectedPeerIds(): string[] {
    return Array.from(this.peersById.values())
      .filter((p) => p.connected)
      .map((p) => p.peerId);
  }

  private cleanupPeer(peer: MeshPeerConn): void {
    if (peer.iceBatchTimer !== null) {
      window.clearTimeout(peer.iceBatchTimer);
      peer.iceBatchTimer = null;
    }
    const wasConnected = peer.connected;
    peer.connected = false;
    this.peersByNostr.delete(peer.nostrPubkey);
    if (this.peersById.get(peer.peerId) === peer) {
      this.peersById.delete(peer.peerId);
    }
    try {
      peer.dc?.close();
    } catch {
      // Ignore
    }
    try {
      peer.pc.close();
    } catch {
      // Ignore
    }
    if (wasConnected) {
      this.callbacks.onPeerClose(this.room.id, peer.peerId);
    }
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.presenceTimer !== null) {
      window.clearInterval(this.presenceTimer);
      this.presenceTimer = null;
    }
    try {
      this.localChannel?.close();
    } catch {
      // Ignore
    }
    this.localChannel = null;

    for (const peer of Array.from(this.peersByNostr.values())) {
      this.cleanupPeer(peer);
    }
    for (const ws of this.sockets.values()) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
    this.sockets.clear();
  }
}

// ==================== ROOM MANAGER SINGLETON ====================

class RoomManagerSingleton {
  private rooms: RoomEntity[] = [];
  private messagesByRoom: Record<string, RoomMessage[]> = {};
  private onlinePeersByRoom: Record<string, string[]> = {};
  private activeCallPeersByRoom: Record<string, GroupCallPeerState[]> = {};
  private meshSessions = new Map<string, MeshRoomSession>();
  private listeners = new Set<RoomStoreListener>();
  private dbPromise: Promise<IDBDatabase> | null = null;
  private hydrated = false;

  private identity: LocalIdentity | null = null;
  private profile: UserProfile | null = null;
  private settings: NetworkSettings | null = null;
  private callMediaHooks: RoomCallMediaHooks | null = null;

  constructor() {
    this.rooms = this.safeReadRoomsFromLs();
  }

  private safeReadRoomsFromLs(): RoomEntity[] {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return [];
      const raw = window.localStorage.getItem(ROOMS_META_LS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (r): r is RoomEntity =>
          Boolean(r && typeof r === 'object' && typeof (r as RoomEntity).id === 'string')
      );
    } catch {
      return [];
    }
  }

  private safeWriteRoomsToLs(rooms: RoomEntity[]): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(ROOMS_META_LS_KEY, JSON.stringify(rooms));
      }
    } catch {
      // IndexedDB remains authoritative
    }
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error(translate('sound.idbUnavailable')));
        return;
      }
      try {
        const req = indexedDB.open(ROOMS_DB_NAME, ROOMS_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(ROOMS_STORE)) {
            db.createObjectStore(ROOMS_STORE, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(ROOM_MSGS_STORE)) {
            const store = db.createObjectStore(ROOM_MSGS_STORE, { keyPath: 'id' });
            store.createIndex('by_room', 'roomId', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.dbPromise = null;
          reject(req.error || new Error(translate('errors.idbOpenFailed')));
        };
      } catch (err) {
        this.dbPromise = null;
        reject(err);
      }
    });
    return this.dbPromise;
  }

  private async putRoomIdb(room: RoomEntity): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(ROOMS_STORE, 'readwrite');
        tx.objectStore(ROOMS_STORE).put(room);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Keep localStorage mirror
    }
  }

  private async deleteRoomIdb(roomId: string): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([ROOMS_STORE, ROOM_MSGS_STORE], 'readwrite');
        tx.objectStore(ROOMS_STORE).delete(roomId);
        const idx = tx.objectStore(ROOM_MSGS_STORE).index('by_room');
        const cursorReq = idx.openCursor(IDBKeyRange.only(roomId));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore
    }
  }

  private async putRoomMsgIdb(msg: RoomMessage): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(ROOM_MSGS_STORE, 'readwrite');
        tx.objectStore(ROOM_MSGS_STORE).put(msg);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore
    }
  }

  private async loadAllRoomsIdb(): Promise<RoomEntity[]> {
    try {
      const db = await this.openDb();
      return await new Promise<RoomEntity[]>((resolve, reject) => {
        const tx = db.transaction(ROOMS_STORE, 'readonly');
        const req = tx.objectStore(ROOMS_STORE).getAll();
        req.onsuccess = () => resolve((req.result as RoomEntity[]) || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  private async loadAllMsgsIdb(): Promise<RoomMessage[]> {
    try {
      const db = await this.openDb();
      return await new Promise<RoomMessage[]>((resolve, reject) => {
        const tx = db.transaction(ROOM_MSGS_STORE, 'readonly');
        const req = tx.objectStore(ROOM_MSGS_STORE).getAll();
        req.onsuccess = () => resolve((req.result as RoomMessage[]) || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  private notify(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  public getSnapshot(): RoomManagerSnapshot {
    return {
      rooms: [...this.rooms].sort(
        (a, b) => (b.lastMessageAt || b.createdAt) - (a.lastMessageAt || a.createdAt)
      ),
      messagesByRoom: { ...this.messagesByRoom },
      onlinePeersByRoom: { ...this.onlinePeersByRoom },
      activeCallPeersByRoom: { ...this.activeCallPeersByRoom },
    };
  }

  public subscribe(listener: RoomStoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public bindCallMediaHooks(hooks: RoomCallMediaHooks | null): void {
    this.callMediaHooks = hooks;
  }

  public setRuntimeContext(
    identity: LocalIdentity | null,
    profile: UserProfile | null,
    settings: NetworkSettings
  ): void {
    this.identity = identity;
    this.profile = profile;
    this.settings = settings;
    if (identity) {
      this.ensureAllMeshSessionsStarted();
    }
  }

  public async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;

    try {
      const [idbRooms, idbMsgs] = await Promise.all([
        this.loadAllRoomsIdb(),
        this.loadAllMsgsIdb(),
      ]);
      const roomMap = new Map<string, RoomEntity>();
      for (const r of this.rooms) roomMap.set(r.id, r);
      for (const r of idbRooms) roomMap.set(r.id, r);
      this.rooms = Array.from(roomMap.values());
      this.safeWriteRoomsToLs(this.rooms);

      const grouped: Record<string, RoomMessage[]> = {};
      for (const m of idbMsgs) {
        if (!grouped[m.roomId]) grouped[m.roomId] = [];
        grouped[m.roomId].push(m);
      }
      for (const list of Object.values(grouped)) {
        list.sort((a, b) => a.timestamp - b.timestamp);
      }
      this.messagesByRoom = grouped;
      this.notify();
      if (this.identity) {
        this.ensureAllMeshSessionsStarted();
      }
    } catch {
      // Keep local snapshot
    }
  }

  private ensureAllMeshSessionsStarted(): void {
    for (const room of this.rooms) {
      this.ensureMeshSession(room);
    }
  }

  private ensureMeshSession(room: RoomEntity): MeshRoomSession | null {
    const existing = this.meshSessions.get(room.id);
    if (existing) return existing;
    if (!this.identity || !this.settings) return null;

    const session = new MeshRoomSession(
      room,
      () => this.identity,
      () => this.profile,
      () => this.settings!,
      {
        onWireFrame: (roomId, fromPeerId, frame) => {
          void this.handleRoomWireFrame(roomId, fromPeerId, frame);
        },
        onPeerOpen: (roomId, peerId, name, avatar) => {
          this.handlePeerConnected(roomId, peerId, name, avatar);
        },
        onPeerClose: (roomId, peerId) => {
          this.handlePeerDisconnected(roomId, peerId);
        },
        onRemoteStream: (roomId, peerId, stream) => {
          this.callMediaHooks?.onRemoteStream(roomId, peerId, stream);
        },
        getLocalMediaForRoom: (roomId) => {
          return this.callMediaHooks?.getLocalCallStateForRoom(roomId).localStream || null;
        },
        getLocalCallStateForRoom: (roomId) => {
          return this.callMediaHooks?.getLocalCallStateForRoom(roomId).peerState || null;
        },
      }
    );

    this.meshSessions.set(room.id, session);
    void session.start();
    return session;
  }

  private handlePeerConnected(
    roomId: string,
    peerId: string,
    name: string,
    avatar: string | null
  ): void {
    const session = this.meshSessions.get(roomId);
    this.onlinePeersByRoom = {
      ...this.onlinePeersByRoom,
      [roomId]: session ? session.getConnectedPeerIds() : [peerId],
    };
    this.upsertMember(roomId, peerId, name, avatar, true);

    // Trigger missed-message history sync automatically upon peer join
    const existingMsgs = this.messagesByRoom[roomId] || [];
    const knownIds = existingMsgs.slice(-150).map((m) => m.id);
    const sinceTs = existingMsgs.length > 0 ? existingMsgs[0].timestamp : 0;
    void session?.sendWireToPeerId(peerId, {
      type: 'room-sync-req',
      knownIds,
      sinceTs,
    });
    this.notify();
  }

  private handlePeerDisconnected(roomId: string, peerId: string): void {
    const session = this.meshSessions.get(roomId);
    this.onlinePeersByRoom = {
      ...this.onlinePeersByRoom,
      [roomId]: session ? session.getConnectedPeerIds() : [],
    };
    this.removeActiveCallPeer(roomId, peerId);
    this.callMediaHooks?.onPeerDisconnected(roomId, peerId);
    this.notify();
  }

  private upsertMember(
    roomId: string,
    peerId: string,
    name: string,
    avatar: string | null | undefined,
    online: boolean
  ): void {
    const idx = this.rooms.findIndex((r) => r.id === roomId);
    if (idx < 0) return;
    const room = this.rooms[idx];
    const members = [...room.members];
    const mIdx = members.findIndex((m) => m.id === peerId);
    const role: 'owner' | 'member' = room.ownerId === peerId ? 'owner' : 'member';
    const nextMember: RoomMember = {
      id: peerId,
      name: name || (mIdx >= 0 ? members[mIdx].name : translate('rooms.roleMember')),
      avatar: avatar !== undefined ? avatar : mIdx >= 0 ? members[mIdx].avatar : null,
      role,
      online,
      lastSeen: Date.now(),
    };
    if (mIdx >= 0) members[mIdx] = nextMember;
    else members.push(nextMember);

    const updated = { ...room, members };
    this.rooms = this.rooms.map((r) => (r.id === roomId ? updated : r));
    this.safeWriteRoomsToLs(this.rooms);
    void this.putRoomIdb(updated);
  }

  public setLocalActiveCallPeer(roomId: string, peerState: GroupCallPeerState | null): void {
    const myId = this.identity?.fingerprint;
    if (!myId) return;
    if (!peerState) {
      this.removeActiveCallPeer(roomId, myId);
    } else {
      this.upsertActiveCallPeer(roomId, peerState);
    }
    this.notify();
  }

  private upsertActiveCallPeer(roomId: string, peerState: GroupCallPeerState): void {
    const list = [...(this.activeCallPeersByRoom[roomId] || [])];
    const idx = list.findIndex((p) => p.peerId === peerState.peerId);
    if (idx >= 0) list[idx] = peerState;
    else list.push(peerState);
    this.activeCallPeersByRoom = {
      ...this.activeCallPeersByRoom,
      [roomId]: list,
    };
  }

  private removeActiveCallPeer(roomId: string, peerId: string): void {
    const list = this.activeCallPeersByRoom[roomId];
    if (!list || !list.some((p) => p.peerId === peerId)) return;
    this.activeCallPeersByRoom = {
      ...this.activeCallPeersByRoom,
      [roomId]: list.filter((p) => p.peerId !== peerId),
    };
  }

  private async handleRoomWireFrame(
    roomId: string,
    fromPeerId: string,
    frame: RoomWireFrame
  ): Promise<void> {
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room) return;

    if (frame.type === 'room-hello') {
      this.upsertMember(roomId, frame.peerId, frame.name, frame.avatar ?? null, true);
      if (frame.callState) {
        this.upsertActiveCallPeer(roomId, frame.callState);
        this.callMediaHooks?.onCallSignal(roomId, {
          type: 'group-call-state',
          roomId,
          channelId: frame.callState.channelId ?? null,
          peerId: frame.callState.peerId,
          name: frame.callState.name,
          avatar: frame.callState.avatar ?? null,
          audioEnabled: frame.callState.audioEnabled,
          videoEnabled: frame.callState.videoEnabled,
          screenSharing: frame.callState.screenSharing,
          ts: frame.callState.joinedAt,
        });
      }
      this.notify();
      return;
    }

    if (frame.type === 'room-msg') {
      await this.acceptIncomingMessage(room, frame.message);
      return;
    }

    if (frame.type === 'room-sync-req') {
      const knownSet = new Set(frame.knownIds || []);
      const localMsgs = this.messagesByRoom[roomId] || [];
      const missing = localMsgs.filter((m) => !knownSet.has(m.id)).slice(-80);
      if (missing.length > 0) {
        const session = this.meshSessions.get(roomId);
        void session?.sendWireToPeerId(fromPeerId, {
          type: 'room-sync-res',
          messages: missing,
        });
      }
      return;
    }

    if (frame.type === 'room-sync-res' && Array.isArray(frame.messages)) {
      for (const msg of frame.messages) {
        await this.acceptIncomingMessage(room, msg);
      }
      return;
    }

    if (frame.type === 'room-reaction') {
      await this.applyReactionMutation(roomId, frame.msgId, frame.emoji, frame.peerId);
      return;
    }

    if (frame.type === 'room-channels-sync') {
      if (room.type === 'server' && frame.ownerId === room.ownerId && Array.isArray(frame.channels)) {
        const updated: RoomEntity = {
          ...room,
          channels: frame.channels,
          inviteLink: encodeRoomInviteLink({
            id: room.id,
            type: room.type,
            name: room.name,
            roomSecret: room.roomSecret,
            ownerId: room.ownerId,
            channels: frame.channels.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
          }),
        };
        this.rooms = this.rooms.map((r) => (r.id === roomId ? updated : r));
        this.safeWriteRoomsToLs(this.rooms);
        void this.putRoomIdb(updated);
        this.notify();
      }
      return;
    }

    if (
      frame.type === 'group-call-start' ||
      frame.type === 'group-call-join' ||
      frame.type === 'group-call-state'
    ) {
      this.upsertActiveCallPeer(roomId, {
        peerId: frame.peerId,
        name: frame.name,
        avatar: frame.avatar ?? null,
        audioEnabled: frame.audioEnabled,
        videoEnabled: frame.videoEnabled,
        screenSharing: frame.screenSharing,
        channelId: frame.channelId ?? null,
        joinedAt: frame.ts,
      });
      this.callMediaHooks?.onCallSignal(roomId, frame);
      this.notify();
      return;
    }

    if (frame.type === 'group-call-leave') {
      this.removeActiveCallPeer(roomId, frame.peerId);
      this.callMediaHooks?.onCallSignal(roomId, frame);
      this.notify();
    }
  }

  private async acceptIncomingMessage(room: RoomEntity, incoming: RoomMessage): Promise<void> {
    if (!incoming || !incoming.id || incoming.roomId !== room.id) return;

    const existingList = this.messagesByRoom[room.id] || [];
    if (existingList.some((m) => m.id === incoming.id)) return;

    // Broadcast Channels: enforce cryptographic ECDSA P-256 signature verification to reject spoofed posts
    let verified = false;
    if (room.type === 'channel') {
      if (!room.signingPublicJwk || !incoming.signature) {
        return; // Reject unsigned post in signed broadcast channel
      }
      const isValid = await verifyChannelPostSignature(
        room.signingPublicJwk,
        {
          id: incoming.id,
          roomId: incoming.roomId,
          senderId: incoming.senderId,
          text: incoming.text,
          timestamp: incoming.timestamp,
        },
        incoming.signature
      );
      if (!isValid) {
        return; // Reject forged post silently
      }
      verified = true;
    }

    const normalized: RoomMessage = {
      ...incoming,
      verified: room.type === 'channel' ? verified : undefined,
      reactions: incoming.reactions && typeof incoming.reactions === 'object' ? incoming.reactions : {},
    };

    const nextList = [...existingList, normalized].sort((a, b) => a.timestamp - b.timestamp);
    this.messagesByRoom = {
      ...this.messagesByRoom,
      [room.id]: nextList,
    };
    await this.putRoomMsgIdb(normalized);

    const updatedRoom: RoomEntity = {
      ...room,
      lastMessagePreview: normalized.text.slice(0, 80),
      lastMessageAt: Math.max(room.lastMessageAt || 0, normalized.timestamp),
    };
    this.rooms = this.rooms.map((r) => (r.id === room.id ? updatedRoom : r));
    this.safeWriteRoomsToLs(this.rooms);
    void this.putRoomIdb(updatedRoom);
    this.notify();
  }

  private async applyReactionMutation(
    roomId: string,
    msgId: string,
    emoji: string,
    peerId: string
  ): Promise<void> {
    const list = this.messagesByRoom[roomId] || [];
    const target = list.find((m) => m.id === msgId);
    if (!target) return;

    const currentVoters = target.reactions[emoji] || [];
    const hasVoted = currentVoters.includes(peerId);
    const nextVoters = hasVoted
      ? currentVoters.filter((id) => id !== peerId)
      : [...currentVoters, peerId];

    const nextReactions = { ...target.reactions };
    if (nextVoters.length === 0) {
      delete nextReactions[emoji];
    } else {
      nextReactions[emoji] = nextVoters;
    }

    const updatedMsg: RoomMessage = { ...target, reactions: nextReactions };
    this.messagesByRoom = {
      ...this.messagesByRoom,
      [roomId]: list.map((m) => (m.id === msgId ? updatedMsg : m)),
    };
    await this.putRoomMsgIdb(updatedMsg);
    this.notify();
  }

  // ==================== PUBLIC ROOM ACTIONS ====================

  public async createRoom(options: {
    type: RoomType;
    name: string;
    description?: string;
    avatar?: string | null;
  }): Promise<RoomEntity> {
    if (!this.identity) {
      throw new Error(translate('rooms.identityNotReady'));
    }
    const cleanName = options.name.trim().slice(0, 48);
    if (!cleanName) {
      throw new Error(translate('rooms.enterRoomName'));
    }

    const now = Date.now();
    const id = `rm_${crypto.randomUUID().slice(0, 12)}`;
    const roomSecret = `${generateRoomCode()}-${generateRoomCode().slice(0, 4)}`;
    const ownerId = this.identity.fingerprint;
    const ownerName = this.profile?.nickname || this.identity.alias;
    const ownerAvatar = this.profile?.avatar ?? this.identity.avatarDataUrl ?? null;

    let channels: ServerChannel[] | undefined;
    if (options.type === 'server') {
      channels = [
        {
          id: 'ch_general',
          name: translate('rooms.defaultTextChannel'),
          kind: 'text',
          createdAt: now,
        },
        {
          id: 'ch_news',
          name: translate('rooms.defaultNewsChannel'),
          kind: 'text',
          createdAt: now + 1,
        },
        {
          id: 'ch_voice_1',
          name: translate('rooms.voiceRoomFallback'),
          kind: 'voice',
          createdAt: now + 2,
        },
      ];
    }

    let signingPublicJwk: JsonWebKey | undefined;
    let signingPrivateJwk: JsonWebKey | undefined;
    if (options.type === 'channel') {
      const pair = await generateChannelSigningKeyPair();
      signingPublicJwk = pair.publicJwk;
      signingPrivateJwk = pair.privateJwk;
    }

    const inviteLink = encodeRoomInviteLink({
      id,
      type: options.type,
      name: cleanName,
      roomSecret,
      ownerId,
      signingPublicJwk,
      channels: channels?.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
    });

    const entity: RoomEntity = {
      id,
      type: options.type,
      name: cleanName,
      description: options.description?.trim().slice(0, 160),
      avatar: options.avatar ?? null,
      ownerId,
      roomSecret,
      inviteLink,
      members: [
        {
          id: ownerId,
          name: ownerName,
          avatar: ownerAvatar,
          role: 'owner',
          online: true,
          lastSeen: now,
        },
      ],
      channels,
      signingPublicJwk,
      signingPrivateJwk,
      createdAt: now,
      unreadCount: 0,
    };

    this.rooms = [entity, ...this.rooms];
    this.safeWriteRoomsToLs(this.rooms);
    await this.putRoomIdb(entity);
    this.ensureMeshSession(entity);
    this.notify();
    return entity;
  }

  public async joinRoomByInvite(rawLink: string): Promise<RoomEntity> {
    if (!this.identity) {
      throw new Error(translate('rooms.identityNotReady'));
    }
    const parsed = decodeRoomInviteLink(rawLink);
    const existing = this.rooms.find(
      (r) => r.id === parsed.id || r.roomSecret === parsed.roomSecret
    );
    if (existing) {
      this.ensureMeshSession(existing);
      return existing;
    }

    const now = Date.now();
    const myId = this.identity.fingerprint;
    const myName = this.profile?.nickname || this.identity.alias;
    const myAvatar = this.profile?.avatar ?? this.identity.avatarDataUrl ?? null;

    const channels: ServerChannel[] | undefined =
      parsed.type === 'server'
        ? parsed.channels && parsed.channels.length > 0
          ? parsed.channels.map((c, i) => ({
              id: c.id,
              name: c.name,
              kind: c.kind,
              createdAt: now + i,
            }))
          : [
              {
                id: 'ch_general',
                name: translate('rooms.defaultTextChannel'),
                kind: 'text',
                createdAt: now,
              },
              {
                id: 'ch_voice_1',
                name: translate('rooms.voiceRoomFallback'),
                kind: 'voice',
                createdAt: now + 1,
              },
            ]
        : undefined;

    const entity: RoomEntity = {
      id: parsed.id,
      type: parsed.type,
      name: parsed.name,
      avatar: null,
      ownerId: parsed.ownerId,
      roomSecret: parsed.roomSecret,
      inviteLink: encodeRoomInviteLink(parsed),
      members: [
        {
          id: myId,
          name: myName,
          avatar: myAvatar,
          role: parsed.ownerId === myId ? 'owner' : 'member',
          online: true,
          lastSeen: now,
        },
      ],
      channels,
      signingPublicJwk: parsed.signingPublicJwk,
      createdAt: now,
      unreadCount: 0,
    };

    this.rooms = [entity, ...this.rooms];
    this.safeWriteRoomsToLs(this.rooms);
    await this.putRoomIdb(entity);
    this.ensureMeshSession(entity);
    this.notify();
    return entity;
  }

  public async sendRoomMessage(
    roomId: string,
    text: string,
    channelId?: string
  ): Promise<RoomMessage> {
    if (!this.identity) {
      throw new Error(translate('rooms.identityNotReady'));
    }
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room) {
      throw new Error(translate('rooms.roomNotFound'));
    }
    const cleaned = text.trim();
    if (!cleaned) {
      throw new Error(translate('rooms.emptyMessage'));
    }

    if (room.type === 'channel') {
      if (room.ownerId !== this.identity.fingerprint || !room.signingPrivateJwk) {
        throw new Error(translate('rooms.onlyAuthorPosts'));
      }
    }

    const now = Date.now();
    const id = `rmsg-${now}-${Math.random().toString(36).slice(2, 8)}`;
    const senderId = this.identity.fingerprint;
    const senderName = this.profile?.nickname || this.identity.alias;
    const senderAvatar = this.profile?.avatar ?? this.identity.avatarDataUrl ?? null;

    let signature: string | undefined;
    let verified: boolean | undefined;

    if (room.type === 'channel' && room.signingPrivateJwk) {
      signature = await signChannelPost(room.signingPrivateJwk, {
        id,
        roomId,
        senderId,
        text: cleaned,
        timestamp: now,
      });
      verified = true;
    }

    const message: RoomMessage = {
      id,
      roomId,
      channelId,
      senderId,
      senderName,
      senderAvatar,
      text: cleaned,
      timestamp: now,
      signature,
      verified,
      reactions: {},
    };

    const existing = this.messagesByRoom[roomId] || [];
    this.messagesByRoom = {
      ...this.messagesByRoom,
      [roomId]: [...existing, message],
    };
    await this.putRoomMsgIdb(message);

    const updatedRoom: RoomEntity = {
      ...room,
      lastMessagePreview: cleaned.slice(0, 80),
      lastMessageAt: now,
    };
    this.rooms = this.rooms.map((r) => (r.id === roomId ? updatedRoom : r));
    this.safeWriteRoomsToLs(this.rooms);
    void this.putRoomIdb(updatedRoom);
    this.notify();

    const session = this.ensureMeshSession(updatedRoom);
    await session?.broadcastWire({ type: 'room-msg', message });
    return message;
  }

  public async toggleReaction(roomId: string, msgId: string, emoji: string): Promise<void> {
    if (!this.identity) return;
    const peerId = this.identity.fingerprint;
    await this.applyReactionMutation(roomId, msgId, emoji, peerId);
    const session = this.meshSessions.get(roomId);
    await session?.broadcastWire({
      type: 'room-reaction',
      msgId,
      emoji,
      peerId,
    });
  }

  public async addServerChannel(
    roomId: string,
    name: string,
    kind: ServerChannelKind
  ): Promise<ServerChannel> {
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room || room.type !== 'server') {
      throw new Error(translate('rooms.serverNotFound'));
    }
    if (!this.identity || room.ownerId !== this.identity.fingerprint) {
      throw new Error(translate('rooms.onlyServerOwnerChannels'));
    }
    const cleanName = name.trim().slice(0, 32);
    if (!cleanName) throw new Error(translate('rooms.enterChannelName'));

    const newChannel: ServerChannel = {
      id: `ch_${Math.random().toString(36).slice(2, 9)}`,
      name: kind === 'text' ? cleanName.toLowerCase().replace(/\s+/g, '-') : cleanName,
      kind,
      createdAt: Date.now(),
    };

    const nextChannels = [...(room.channels || []), newChannel];
    const updated: RoomEntity = {
      ...room,
      channels: nextChannels,
      inviteLink: encodeRoomInviteLink({
        id: room.id,
        type: 'server',
        name: room.name,
        roomSecret: room.roomSecret,
        ownerId: room.ownerId,
        channels: nextChannels.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
      }),
    };

    this.rooms = this.rooms.map((r) => (r.id === roomId ? updated : r));
    this.safeWriteRoomsToLs(this.rooms);
    await this.putRoomIdb(updated);
    this.notify();

    const session = this.meshSessions.get(roomId);
    await session?.broadcastWire({
      type: 'room-channels-sync',
      channels: nextChannels,
      ownerId: room.ownerId,
    });
    return newChannel;
  }

  public async deleteServerChannel(roomId: string, channelId: string): Promise<void> {
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room || room.type !== 'server') return;
    if (!this.identity || room.ownerId !== this.identity.fingerprint) return;

    const current = room.channels || [];
    const target = current.find((c) => c.id === channelId);
    if (!target) return;
    // Keep at least one text channel on the server
    if (target.kind === 'text' && current.filter((c) => c.kind === 'text').length <= 1) {
      return;
    }

    const nextChannels = current.filter((c) => c.id !== channelId);
    const updated: RoomEntity = {
      ...room,
      channels: nextChannels,
      inviteLink: encodeRoomInviteLink({
        id: room.id,
        type: 'server',
        name: room.name,
        roomSecret: room.roomSecret,
        ownerId: room.ownerId,
        channels: nextChannels.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
      }),
    };

    this.rooms = this.rooms.map((r) => (r.id === roomId ? updated : r));
    this.safeWriteRoomsToLs(this.rooms);
    await this.putRoomIdb(updated);
    this.notify();

    const session = this.meshSessions.get(roomId);
    await session?.broadcastWire({
      type: 'room-channels-sync',
      channels: nextChannels,
      ownerId: room.ownerId,
    });
  }

  public async deleteRoom(roomId: string): Promise<void> {
    const session = this.meshSessions.get(roomId);
    if (session) {
      session.destroy();
      this.meshSessions.delete(roomId);
    }
    this.rooms = this.rooms.filter((r) => r.id !== roomId);
    const nextMsgs = { ...this.messagesByRoom };
    delete nextMsgs[roomId];
    this.messagesByRoom = nextMsgs;

    const nextOnline = { ...this.onlinePeersByRoom };
    delete nextOnline[roomId];
    this.onlinePeersByRoom = nextOnline;

    const nextCallPeers = { ...this.activeCallPeersByRoom };
    delete nextCallPeers[roomId];
    this.activeCallPeersByRoom = nextCallPeers;

    this.safeWriteRoomsToLs(this.rooms);
    await this.deleteRoomIdb(roomId);
    this.notify();
  }

  public async clearAllRooms(): Promise<void> {
    for (const session of this.meshSessions.values()) {
      session.destroy();
    }
    this.meshSessions.clear();
    this.rooms = [];
    this.messagesByRoom = {};
    this.onlinePeersByRoom = {};
    this.activeCallPeersByRoom = {};
    this.safeWriteRoomsToLs([]);
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([ROOMS_STORE, ROOM_MSGS_STORE], 'readwrite');
        tx.objectStore(ROOMS_STORE).clear();
        tx.objectStore(ROOM_MSGS_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore
    }
    this.notify();
  }

  // ==================== GROUP CALL MESH MEDIA BRIDGE ====================

  public async broadcastCallSignal(roomId: string, frame: GroupCallSignalFrame): Promise<void> {
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const session = this.ensureMeshSession(room);
    await session?.broadcastWire(frame);
  }

  public async attachLocalCallStream(roomId: string, stream: MediaStream): Promise<void> {
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const session = this.ensureMeshSession(room);
    await session?.attachLocalStream(stream);
  }

  public async detachLocalCallStream(roomId: string): Promise<void> {
    const session = this.meshSessions.get(roomId);
    await session?.detachLocalStream();
  }

  public async replaceLocalCallTrack(
    roomId: string,
    kind: 'audio' | 'video',
    newTrack: MediaStreamTrack | null,
    stream: MediaStream
  ): Promise<void> {
    const session = this.meshSessions.get(roomId);
    await session?.replaceLocalTrack(kind, newTrack, stream);
  }

  public getRoomById(roomId: string): RoomEntity | null {
    return this.rooms.find((r) => r.id === roomId) || null;
  }
}

export const roomManager = new RoomManagerSingleton();
