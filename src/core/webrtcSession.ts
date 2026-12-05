import { translate } from '../i18n';
import type {
  CallSignalPacket,
  ConnectionStatus,
  FileAttachmentMeta,
  IceDiagnostics,
  LocalIdentity,
  ManualInvitePayload,
  NatRouteType,
  NetworkSettings,
  PeerLiveStats,
  UserProfile,
  WireMessage,
} from '../types/messenger';
import {
  compressInviteCode,
  computeSafetyNumber,
  decompressInviteCode,
  decryptBytes,
  decryptText,
  deriveSessionAesKey,
  encryptBytes,
  encryptText,
  sha256Hex,
} from './crypto';
import { buildRtcConfiguration } from './iceConfig';
import { buildProfileFromIdentity, normalizeUserProfile } from './profileManager';
import { mediaManager, type MediaPreferences } from '../services/mediaManager';
import { canUseWebDisplayMedia, invokeNativeScreenCapture } from './tauriBridge';

const FILE_CHUNK_SIZE = 16384; // 16 KB safe across all SCTP/WebRTC stacks
const MAX_BUFFERED_AMOUNT = 262144; // 256 KB backpressure ceiling

export function getRTCPeerConnectionConstructor(): typeof RTCPeerConnection | null {
  const g = globalThis as unknown as {
    RTCPeerConnection?: typeof RTCPeerConnection;
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
    mozRTCPeerConnection?: typeof RTCPeerConnection;
  };
  return g.RTCPeerConnection || g.webkitRTCPeerConnection || g.mozRTCPeerConnection || null;
}

export function isWebRtcSupported(): boolean {
  return getRTCPeerConnectionConstructor() !== null;
}

export class WebRtcUnavailableError extends Error {
  constructor() {
    super(translate('errors.webRtcDisabled'));
    this.name = 'WebRtcUnavailableError';
  }
}

export interface SessionEvents {
  onStatusChange: (status: ConnectionStatus, detail?: string) => void;
  onIceDiagnostics?: (diag: IceDiagnostics) => void;
  onHandshakeComplete: (info: {
    alias: string;
    bio?: string;
    avatarDataUrl?: string | null;
    fingerprint: string;
    ecdhPublicJwk: JsonWebKey;
    safetyNumber: string;
  }) => void;
  onPeerProfileUpdate?: (profile: {
    alias: string;
    bio?: string;
    avatarDataUrl?: string | null;
  }) => void;
  onProfileSync?: (profile: UserProfile) => void;
  onChatMessage: (msg: { id: string; text: string; timestamp: number }) => void;
  onMessageAck: (messageId: string) => void;
  onFileIncomingMeta: (messageId: string, meta: FileAttachmentMeta, timestamp: number) => void;
  onFileProgress: (fileId: string, receivedChunks: number, progress: number) => void;
  onFileComplete: (fileId: string, blob: Blob, blobUrl: string, verified: boolean) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onLocalStream: (stream: MediaStream | null) => void;
  onCallEndedByPeer: () => void;
  onCallSignal?: (signal: CallSignalPacket) => void;
  onMediaNegotiated?: () => void;
  onStats: (stats: PeerLiveStats) => void;
  onIceCandidate?: (candidate: RTCIceCandidateInit) => void;
  onIceRestartOffer?: (sdp: string) => void;
}

interface IncomingFileBuffer {
  meta: FileAttachmentMeta;
  chunks: Array<Uint8Array | null>;
  receivedCount: number;
}

export class P2PSession {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel | null = null;
  private sessionKey: CryptoKey | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream = new MediaStream();
  private screenTrack: MediaStreamTrack | null = null;
  private cameraTrack: MediaStreamTrack | null = null;
  private incomingFiles: Map<string, IncomingFileBuffer> = new Map();
  private statsTimer: number | null = null;
  private hostCandidates = 0;
  private srflxCandidates = 0;
  private relayCandidates = 0;
  private handshakeSent = false;
  private remoteDescLock = false;
  private destroyed = false;
  private iceRecoveryTimer: number | null = null;
  private iceCheckingTimer: number | null = null;
  private externalCandidateTimer: number | null = null;
  private noExternalCandidatesWarning = false;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private iceRestartAttempts = 0;
  private iceRestartInFlight = false;
  private onRelayGatheredWaiters: Array<() => void> = [];
  private receivedMediaOfferWhileIdle = false;
  private localProfile: UserProfile;
  private remotePeerId: string | null = null;

  constructor(
    private identity: LocalIdentity,
    private settings: NetworkSettings,
    private events: SessionEvents,
    initialProfile?: UserProfile | null
  ) {
    const PeerConnectionCtor = getRTCPeerConnectionConstructor();
    if (!PeerConnectionCtor) {
      throw new WebRtcUnavailableError();
    }
    this.localProfile = initialProfile ?? buildProfileFromIdentity(identity);
    this.pc = new PeerConnectionCtor(this.buildRtcConfig());
    this.bindPeerConnectionEvents();
    this.emitDiagnostics();
  }

  public updateLocalIdentity(identity: LocalIdentity): void {
    this.identity = identity;
  }

  public updateLocalProfile(profile: UserProfile): void {
    this.localProfile = profile;
  }

  public getSignalingState(): RTCSignalingState {
    return this.pc.signalingState;
  }

  public getConnectionState(): RTCPeerConnectionState {
    return this.pc.connectionState;
  }

  public isConnected(): boolean {
    return (
      !this.destroyed &&
      (this.pc.connectionState === 'connected' ||
        (this.dc !== null && this.dc.readyState === 'open'))
    );
  }

  public getDiagnostics(): IceDiagnostics {
    return {
      signalingState: this.destroyed ? 'idle' : this.pc.signalingState,
      iceGatheringState: this.destroyed ? 'new' : this.pc.iceGatheringState,
      iceConnectionState: this.destroyed ? 'new' : this.pc.iceConnectionState,
      connectionState: this.destroyed ? 'new' : this.pc.connectionState,
      hostCandidates: this.hostCandidates,
      srflxCandidates: this.srflxCandidates,
      relayCandidates: this.relayCandidates,
      noExternalCandidatesWarning: this.noExternalCandidatesWarning,
      iceRestartAttempts: this.iceRestartAttempts,
    };
  }

  private emitDiagnostics(): void {
    if (this.destroyed) return;
    this.events.onIceDiagnostics?.(this.getDiagnostics());
  }

  private buildRtcConfig(): RTCConfiguration {
    return buildRtcConfiguration(this.settings, 6);
  }

  private cancelIceRecoveryTimer(): void {
    if (this.iceRecoveryTimer !== null) {
      window.clearTimeout(this.iceRecoveryTimer);
      this.iceRecoveryTimer = null;
    }
  }

  private cancelIceCheckingTimer(): void {
    if (this.iceCheckingTimer !== null) {
      window.clearTimeout(this.iceCheckingTimer);
      this.iceCheckingTimer = null;
    }
  }

  private cancelExternalCandidateWatchdog(): void {
    if (this.externalCandidateTimer !== null) {
      window.clearTimeout(this.externalCandidateTimer);
      this.externalCandidateTimer = null;
    }
  }

  private startExternalCandidateWatchdog(): void {
    this.cancelExternalCandidateWatchdog();
    this.noExternalCandidatesWarning = false;
    if (this.destroyed) return;

    // Warn user if 12s elapse without any STUN (srflx) or TURN (relay) candidate
    this.externalCandidateTimer = window.setTimeout(() => {
      this.externalCandidateTimer = null;
      if (this.destroyed || this.isConnected()) return;
      if (this.srflxCandidates === 0 && this.relayCandidates === 0) {
        this.noExternalCandidatesWarning = true;
        this.emitDiagnostics();
      }
    }, 12_000);
  }

  private scheduleCheckingTimeout(): void {
    this.cancelIceCheckingTimer();
    if (this.destroyed || this.iceRestartInFlight) return;
    if (!this.pc.remoteDescription && !this.pc.currentRemoteDescription) return;

    this.iceCheckingTimer = window.setTimeout(() => {
      this.iceCheckingTimer = null;
      if (this.destroyed || this.isConnected()) return;
      if (this.pc.iceConnectionState !== 'checking') return;

      if (this.iceRestartAttempts < 3) {
        this.events.onStatusChange('connecting', translate('errors.iceCheckingTimeout'));
        void this.performIceRestart('checking-timeout');
      } else {
        this.stopStatsPolling();
        const hint =
          this.relayCandidates === 0
            ? translate('errors.iceTurnMissing')
            : translate('errors.iceRestartExhausted');
        this.events.onStatusChange('failed', hint);
      }
    }, 10_000);
  }

  private scheduleIceRestart(delayMs = 4500, reason: 'disconnected' | 'failed' = 'disconnected'): void {
    if (this.destroyed || this.iceRecoveryTimer !== null || this.iceRestartInFlight) return;
    if (this.iceRestartAttempts >= 3) return;
    // Only restart if initial SDP negotiation already happened
    if (!this.pc.remoteDescription && !this.pc.currentRemoteDescription) return;

    this.iceRecoveryTimer = window.setTimeout(() => {
      this.iceRecoveryTimer = null;
      void this.performIceRestart(reason);
    }, delayMs);
  }

  private async performIceRestart(
    reason: 'disconnected' | 'failed' | 'checking-timeout' = 'failed'
  ): Promise<void> {
    if (this.destroyed || this.iceRestartInFlight || this.remoteDescLock) return;
    const iceState = this.pc.iceConnectionState;
    const canRestartState =
      iceState === 'disconnected' ||
      iceState === 'failed' ||
      (reason === 'checking-timeout' && iceState === 'checking');
    if (!canRestartState) return;
    if (this.pc.signalingState !== 'stable') return;

    this.cancelIceCheckingTimer();
    this.cancelIceRecoveryTimer();
    this.iceRestartInFlight = true;
    this.iceRestartAttempts += 1;
    try {
      this.hostCandidates = 0;
      this.srflxCandidates = 0;
      this.relayCandidates = 0;
      this.startExternalCandidateWatchdog();
      this.emitDiagnostics();

      if (typeof this.pc.restartIce === 'function') {
        this.pc.restartIce();
      }

      this.events.onStatusChange(
        'connecting',
        translate('errors.iceRestarting', { attempt: this.iceRestartAttempts })
      );

      const offer = await this.pc.createOffer({ iceRestart: true });
      await this.pc.setLocalDescription(offer);
      await this.waitForIceGathering(3500);
      if (this.destroyed) return;

      const sdp = this.pc.localDescription?.sdp;
      if (!sdp) return;

      if (this.dc && this.dc.readyState === 'open') {
        this.sendWire({ type: 'renegotiate-offer', sdp });
      } else {
        this.events.onIceRestartOffer?.(sdp);
      }
    } catch (err) {
      console.error('[VOID WebRTC] ICE restart failed:', err);
    } finally {
      this.iceRestartInFlight = false;
    }
  }

  public async addRemoteIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.destroyed || !candidate || !candidate.candidate) return;
    if (!this.pc.remoteDescription && !this.pc.currentRemoteDescription) {
      if (this.pendingIceCandidates.length < 200) {
        this.pendingIceCandidates.push(candidate);
      }
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      // Ignore stale or incompatible Trickle ICE candidate from previous generation
    }
  }

  private async flushPendingIceCandidates(): Promise<void> {
    if (this.destroyed || (!this.pc.remoteDescription && !this.pc.currentRemoteDescription)) return;
    if (this.pendingIceCandidates.length === 0) return;

    const queued = this.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      if (this.destroyed) return;
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale or duplicate candidate
      }
    }
  }

  private bindPeerConnectionEvents(): void {
    this.pc.onicecandidate = (ev) => {
      if (this.destroyed) return;
      if (ev.candidate?.candidate) {
        const line = ev.candidate.candidate;
        if (line.includes('typ host')) {
          this.hostCandidates += 1;
        } else if (line.includes('typ srflx')) {
          this.srflxCandidates += 1;
          this.noExternalCandidatesWarning = false;
          this.cancelExternalCandidateWatchdog();
        } else if (line.includes('typ relay')) {
          this.relayCandidates += 1;
          this.noExternalCandidatesWarning = false;
          this.cancelExternalCandidateWatchdog();
          // Notify waiters that TURN relay allocation succeeded
          if (this.onRelayGatheredWaiters.length > 0) {
            const waiters = this.onRelayGatheredWaiters.splice(0);
            waiters.forEach((fn) => fn());
          }
        }
        this.emitDiagnostics();

        const serialized = ev.candidate.toJSON();
        // Trickle ICE: send progressively over DataChannel (during renegotiation) or Nostr signaling
        if (this.dc && this.dc.readyState === 'open') {
          try {
            this.sendWire({ type: 'ice-candidate', candidate: serialized });
          } catch {
            // Ignore transient DataChannel error
          }
        }
        this.events.onIceCandidate?.(serialized);
      }
    };

    this.pc.onicegatheringstatechange = () => {
      this.emitDiagnostics();
    };

    this.pc.onsignalingstatechange = () => {
      this.emitDiagnostics();
    };

    this.pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      this.emitDiagnostics();
      const iceState = this.pc.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') {
        this.cancelIceRecoveryTimer();
        this.cancelIceCheckingTimer();
        this.cancelExternalCandidateWatchdog();
        this.noExternalCandidatesWarning = false;
        this.iceRestartAttempts = 0;
        this.emitDiagnostics();
      } else if (iceState === 'checking') {
        this.cancelIceRecoveryTimer();
        this.events.onStatusChange('connecting');
        this.scheduleCheckingTimeout();
      } else if (iceState === 'disconnected') {
        this.cancelIceCheckingTimer();
        if (this.iceRestartAttempts < 3 && (this.pc.remoteDescription || this.pc.currentRemoteDescription)) {
          this.events.onStatusChange('connecting', translate('errors.iceDisconnected'));
          this.scheduleIceRestart(4500, 'disconnected');
        }
      } else if (iceState === 'failed') {
        this.cancelIceCheckingTimer();
        if (this.iceRestartAttempts < 3 && (this.pc.remoteDescription || this.pc.currentRemoteDescription)) {
          this.events.onStatusChange('connecting', translate('errors.iceFailed'));
          this.scheduleIceRestart(250, 'failed');
        } else {
          this.stopStatsPolling();
          const hint =
            this.relayCandidates === 0
              ? translate('errors.iceTurnMissing')
              : translate('errors.iceRestartExhausted');
          this.events.onStatusChange('failed', hint);
        }
      }
    };

    this.pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      this.emitDiagnostics();
      const state = this.pc.connectionState;
      if (state === 'connecting') {
        this.events.onStatusChange('connecting');
      } else if (state === 'connected') {
        this.cancelIceRecoveryTimer();
        this.cancelIceCheckingTimer();
        this.cancelExternalCandidateWatchdog();
        this.noExternalCandidatesWarning = false;
        this.iceRestartAttempts = 0;
        this.emitDiagnostics();
        this.events.onStatusChange('connected');
        this.startStatsPolling();
      } else if (state === 'disconnected') {
        this.cancelIceCheckingTimer();
        if (this.iceRestartAttempts < 3 && (this.pc.remoteDescription || this.pc.currentRemoteDescription)) {
          this.scheduleIceRestart(4500, 'disconnected');
        } else {
          this.events.onStatusChange('disconnected');
        }
      } else if (state === 'failed') {
        this.cancelIceCheckingTimer();
        if (this.iceRestartAttempts < 3 && (this.pc.remoteDescription || this.pc.currentRemoteDescription)) {
          this.scheduleIceRestart(250, 'failed');
        } else {
          this.stopStatsPolling();
          const hint =
            this.relayCandidates === 0
              ? translate('errors.symmetricNat')
              : translate('errors.p2pFailedGeneric');
          this.events.onStatusChange('failed', hint);
        }
      } else if (state === 'closed') {
        this.cancelIceRecoveryTimer();
        this.cancelIceCheckingTimer();
        this.cancelExternalCandidateWatchdog();
        this.stopStatsPolling();
        this.events.onStatusChange('disconnected');
      }
    };

    this.pc.ondatachannel = (ev) => {
      this.setupDataChannel(ev.channel);
    };

    this.pc.ontrack = (ev) => {
      if (ev.streams && ev.streams[0]) {
        for (const track of ev.streams[0].getTracks()) {
          if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
            this.remoteStream.addTrack(track);
          }
        }
      } else {
        this.remoteStream.addTrack(ev.track);
      }
      ev.track.onended = () => {
        this.remoteStream.removeTrack(ev.track);
        this.events.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
      };
      this.events.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
    };
  }

  private setupDataChannel(channel: RTCDataChannel): void {
    this.dc = channel;
    channel.bufferedAmountLowThreshold = 65536;

    channel.onopen = () => {
      if (this.destroyed) return;
      if (!this.handshakeSent) {
        this.handshakeSent = true;
        this.sendWire({
          type: 'hello',
          alias: this.identity.alias,
          bio: this.identity.bio,
          avatarDataUrl: this.identity.avatarDataUrl,
          fingerprint: this.identity.fingerprint,
          ecdhPublicJwk: this.identity.ecdhPublicJwk,
        });
      }
    };

    channel.onmessage = (ev) => {
      if (this.destroyed || typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as WireMessage;
        void this.handleWireMessage(msg);
      } catch {
        // Ignore malformed non-protocol frames
      }
    };

    channel.onclose = () => {
      if (!this.destroyed) {
        this.events.onStatusChange('disconnected');
      }
    };
  }

  private sendWire(payload: WireMessage): void {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error(translate('errors.dataChannelClosed'));
    }
    this.dc.send(JSON.stringify(payload));
  }

  private async handleWireMessage(msg: WireMessage): Promise<void> {
    if (msg.type === 'hello') {
      this.remotePeerId = msg.fingerprint;
      this.sessionKey = await deriveSessionAesKey(
        this.identity.ecdhPrivateJwk,
        msg.ecdhPublicJwk
      );
      const safetyNumber = await computeSafetyNumber(
        this.identity.ecdhPublicJwk,
        msg.ecdhPublicJwk
      );
      this.events.onHandshakeComplete({
        alias: msg.alias,
        bio: msg.bio,
        avatarDataUrl: msg.avatarDataUrl ?? null,
        fingerprint: msg.fingerprint,
        ecdhPublicJwk: msg.ecdhPublicJwk,
        safetyNumber,
      });
      // Immediately exchange full versioned E2EE profiles once session key is established
      void this.sendProfileSync(this.localProfile);
      this.sendProfileRequest();
      return;
    }

    if (msg.type === 'profile-request') {
      if (!this.sessionKey) return;
      void this.sendProfileSync(this.localProfile);
      return;
    }

    if (msg.type === 'profile-sync') {
      if (!this.sessionKey) return;
      try {
        const raw = await decryptText(this.sessionKey, msg.iv, msg.ciphertext);
        const parsed = normalizeUserProfile(JSON.parse(raw), this.remotePeerId ?? undefined);
        if (parsed) {
          this.events.onProfileSync?.(parsed);
        }
      } catch {
        // Ignore malformed or undecryptable profile-sync frame
      }
      return;
    }

    if (msg.type === 'profile-update') {
      if (!this.sessionKey) return;
      const raw = await decryptText(this.sessionKey, msg.iv, msg.ciphertext);
      const profile = JSON.parse(raw) as {
        alias: string;
        bio?: string;
        avatarDataUrl?: string | null;
      };
      this.events.onPeerProfileUpdate?.(profile);
      return;
    }

    if (msg.type === 'ack') {
      this.events.onMessageAck(msg.messageId);
      return;
    }

    if (msg.type === 'chat') {
      if (!this.sessionKey) return;
      const text = await decryptText(this.sessionKey, msg.iv, msg.ciphertext);
      this.events.onChatMessage({ id: msg.id, text, timestamp: msg.timestamp });
      this.sendWire({ type: 'ack', messageId: msg.id });
      return;
    }

    if (msg.type === 'file-meta') {
      if (!this.sessionKey) return;
      const raw = await decryptText(this.sessionKey, msg.iv, msg.ciphertext);
      const meta = JSON.parse(raw) as FileAttachmentMeta;
      this.incomingFiles.set(meta.fileId, {
        meta: { ...meta, receivedChunks: 0, progress: 0, status: 'transferring' },
        chunks: new Array(meta.totalChunks).fill(null),
        receivedCount: 0,
      });
      this.events.onFileIncomingMeta(
        msg.messageId,
        { ...meta, receivedChunks: 0, progress: 0, status: 'transferring' },
        msg.timestamp
      );
      return;
    }

    if (msg.type === 'file-chunk') {
      if (!this.sessionKey) return;
      const entry = this.incomingFiles.get(msg.fileId);
      if (!entry) return;
      const chunkBytes = await decryptBytes(this.sessionKey, msg.iv, msg.ciphertext);
      if (entry.chunks[msg.index] === null) {
        entry.chunks[msg.index] = chunkBytes;
        entry.receivedCount += 1;
        const progress = Math.min(
          100,
          Math.round((entry.receivedCount / Math.max(1, entry.meta.totalChunks)) * 100)
        );
        this.events.onFileProgress(msg.fileId, entry.receivedCount, progress);
      }
      return;
    }

    if (msg.type === 'file-complete') {
      const entry = this.incomingFiles.get(msg.fileId);
      if (!entry) return;
      const ordered = entry.chunks.filter((c): c is Uint8Array => c !== null);
      const totalLen = ordered.reduce((acc, c) => acc + c.byteLength, 0);
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const part of ordered) {
        merged.set(part, offset);
        offset += part.byteLength;
      }
      const actualHash = await sha256Hex(merged);
      const verified = actualHash === msg.sha256;
      const blob = new Blob([merged], { type: entry.meta.mime || 'application/octet-stream' });
      const blobUrl = URL.createObjectURL(blob);
      this.incomingFiles.delete(msg.fileId);
      this.events.onFileComplete(msg.fileId, blob, blobUrl, verified);
      return;
    }

    if (msg.type === 'ice-candidate') {
      await this.addRemoteIceCandidate(msg.candidate);
      return;
    }

    if (msg.type === 'renegotiate-offer') {
      if (this.remoteDescLock) return;
      this.remoteDescLock = true;
      try {
        if (this.pc.signalingState === 'have-local-offer') {
          await this.pc.setLocalDescription({ type: 'rollback' });
        }
        if (this.pc.signalingState !== 'stable') return;
        const hadLocalTracks = Boolean(
          this.localStream && this.localStream.getTracks().some((t) => t.readyState === 'live')
        );
        await this.pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
        await this.flushPendingIceCandidates();
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        if (this.pc.localDescription?.sdp) {
          this.sendWire({ type: 'renegotiate-answer', sdp: this.pc.localDescription.sdp });
        }
        if (!hadLocalTracks) {
          this.receivedMediaOfferWhileIdle = true;
        }
        this.events.onMediaNegotiated?.();
      } finally {
        this.remoteDescLock = false;
      }
      return;
    }

    if (msg.type === 'renegotiate-answer') {
      if (this.remoteDescLock || this.pc.signalingState !== 'have-local-offer') return;
      this.remoteDescLock = true;
      try {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        await this.flushPendingIceCandidates();
        this.events.onMediaNegotiated?.();
      } finally {
        this.remoteDescLock = false;
      }
      return;
    }

    if (
      msg.type === 'call-invite' ||
      msg.type === 'call-accept' ||
      msg.type === 'call-reject' ||
      msg.type === 'call-cancel' ||
      msg.type === 'call-busy' ||
      msg.type === 'call-media-state'
    ) {
      this.events.onCallSignal?.(msg);
      return;
    }

    if (msg.type === 'call-end') {
      this.receivedMediaOfferWhileIdle = false;
      this.remoteStream.getTracks().forEach((t) => t.stop());
      this.remoteStream = new MediaStream();
      this.events.onRemoteStream(new MediaStream());
      this.events.onCallSignal?.(msg);
      this.events.onCallEndedByPeer();
    }
  }

  private waitForIceGathering(timeoutMs = 5500): Promise<void> {
    if (this.destroyed || this.pc.iceGatheringState === 'complete') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let finished = false;
      let graceTimer: number | null = null;

      const done = () => {
        if (finished) return;
        finished = true;
        window.clearTimeout(hardTimer);
        if (graceTimer !== null) window.clearTimeout(graceTimer);
        this.pc.removeEventListener('icegatheringstatechange', onChange);
        const idx = this.onRelayGatheredWaiters.indexOf(onRelayReady);
        if (idx >= 0) this.onRelayGatheredWaiters.splice(idx, 1);
        resolve();
      };

      const hardTimer = window.setTimeout(done, timeoutMs);

      const onRelayReady = () => {
        // Once we have a TURN relay candidate, wait briefly for additional UDP/TCP relay pairs then proceed
        if (graceTimer === null) {
          graceTimer = window.setTimeout(done, 1100);
        }
      };

      const onChange = () => {
        if (this.destroyed || this.pc.iceGatheringState === 'complete') {
          done();
        }
      };

      this.pc.addEventListener('icegatheringstatechange', onChange);
      if (this.relayCandidates > 0) {
        onRelayReady();
      } else {
        this.onRelayGatheredWaiters.push(onRelayReady);
      }
    });
  }

  async createOfferSdp(gatherTimeoutMs = 3500): Promise<string> {
    if (this.destroyed) {
      throw new Error(translate('errors.sessionClosed'));
    }
    if (this.pc.signalingState !== 'stable') {
      if (this.pc.localDescription?.sdp) {
        return this.pc.localDescription.sdp;
      }
      throw new Error(translate('errors.invalidSignalingState', { state: this.pc.signalingState }));
    }

    this.startExternalCandidateWatchdog();
    this.events.onStatusChange('gathering');
    const dc = this.pc.createDataChannel('kordon-data', { ordered: true });
    this.setupDataChannel(dc);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this.waitForIceGathering(gatherTimeoutMs);
    if (this.destroyed) {
      throw new Error(translate('errors.operationCanceled'));
    }

    this.events.onStatusChange('signaling');
    this.emitDiagnostics();

    if (!this.pc.localDescription?.sdp) {
      throw new Error(translate('errors.offerCreateFailed'));
    }
    return this.pc.localDescription.sdp;
  }

  async createManualOfferCode(): Promise<string> {
    const sdp = await this.createOfferSdp(5500);
    const payload: ManualInvitePayload = {
      v: 1,
      t: 'offer',
      n: this.identity.alias,
      f: this.identity.fingerprint,
      k: this.identity.ecdhPublicJwk,
      sdp,
    };
    return compressInviteCode(payload);
  }

  async acceptOfferSdpAndCreateAnswer(
    remoteSdp: string,
    allowIceRestart = false,
    gatherTimeoutMs = 3500
  ): Promise<string | null> {
    if (this.destroyed) {
      return null;
    }
    if (!allowIceRestart && this.pc.connectionState === 'connected') {
      return null;
    }
    if (this.remoteDescLock) {
      return null;
    }
    this.remoteDescLock = true;
    try {
      if (this.pc.signalingState === 'have-local-offer') {
        await this.pc.setLocalDescription({ type: 'rollback' });
      }
      if (this.pc.signalingState !== 'stable') {
        return null;
      }

      if (allowIceRestart) {
        this.hostCandidates = 0;
        this.srflxCandidates = 0;
        this.relayCandidates = 0;
      }

      this.startExternalCandidateWatchdog();
      this.events.onStatusChange('gathering');
      await this.pc.setRemoteDescription({ type: 'offer', sdp: remoteSdp });
      await this.flushPendingIceCandidates();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await this.waitForIceGathering(gatherTimeoutMs);
      if (this.destroyed) {
        return null;
      }

      this.events.onStatusChange('connecting');
      this.emitDiagnostics();

      if (!this.pc.localDescription?.sdp) {
        throw new Error(translate('errors.answerCreateFailed'));
      }
      return this.pc.localDescription.sdp;
    } finally {
      this.remoteDescLock = false;
    }
  }

  async acceptManualOfferCode(
    offerCode: string
  ): Promise<{ answerCode: string; remote: ManualInvitePayload }> {
    const remote = decompressInviteCode(offerCode);
    if (remote.t !== 'offer' || !remote.sdp) {
      throw new Error(translate('errors.offerInsteadOfAnswer'));
    }
    const answerSdp = await this.acceptOfferSdpAndCreateAnswer(remote.sdp, false, 5500);
    if (!answerSdp) {
      throw new Error(translate('errors.offerApplyFailed'));
    }
    const answerPayload: ManualInvitePayload = {
      v: 1,
      t: 'answer',
      n: this.identity.alias,
      f: this.identity.fingerprint,
      k: this.identity.ecdhPublicJwk,
      sdp: answerSdp,
    };
    const answerCode = compressInviteCode(answerPayload);
    return { answerCode, remote };
  }

  async applyAnswerSdp(remoteSdp: string): Promise<boolean> {
    if (this.destroyed || this.remoteDescLock) {
      return false;
    }
    // Strict guard against InvalidStateError: Called in wrong state: stable
    if (this.pc.signalingState !== 'have-local-offer') {
      return false;
    }
    this.remoteDescLock = true;
    try {
      if (this.pc.signalingState !== 'have-local-offer') {
        return false;
      }
      this.events.onStatusChange('connecting');
      await this.pc.setRemoteDescription({ type: 'answer', sdp: remoteSdp });
      await this.flushPendingIceCandidates();
      this.emitDiagnostics();
      return true;
    } finally {
      this.remoteDescLock = false;
    }
  }

  async applyManualAnswerCode(answerCode: string): Promise<ManualInvitePayload> {
    const remote = decompressInviteCode(answerCode);
    if (remote.t !== 'answer' || !remote.sdp) {
      throw new Error(translate('errors.answerInsteadOfOffer'));
    }
    if (this.pc.signalingState !== 'have-local-offer') {
      throw new Error(translate('errors.offerStepFirst', { state: this.pc.signalingState }));
    }
    const applied = await this.applyAnswerSdp(remote.sdp);
    if (!applied) {
      throw new Error(translate('errors.answerAlreadyApplied'));
    }
    return remote;
  }

  isReadyForE2EE(): boolean {
    return Boolean(!this.destroyed && this.dc && this.dc.readyState === 'open' && this.sessionKey);
  }

  async sendProfileUpdate(profile: {
    alias: string;
    bio?: string;
    avatarDataUrl?: string | null;
  }): Promise<void> {
    if (!this.sessionKey || !this.dc || this.dc.readyState !== 'open') return;
    const encrypted = await encryptText(this.sessionKey, JSON.stringify(profile));
    this.sendWire({
      type: 'profile-update',
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
    });
  }

  async sendProfileSync(profile?: UserProfile): Promise<void> {
    const payload = profile ?? this.localProfile;
    this.localProfile = payload;
    if (!this.sessionKey || !this.dc || this.dc.readyState !== 'open') return;
    try {
      const encrypted = await encryptText(this.sessionKey, JSON.stringify(payload));
      this.sendWire({
        type: 'profile-sync',
        iv: encrypted.iv,
        ciphertext: encrypted.ciphertext,
      });
    } catch {
      // Ignore transient send failure if DataChannel closes mid-flight
    }
  }

  sendProfileRequest(): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    try {
      this.sendWire({ type: 'profile-request' });
    } catch {
      // Ignore if DataChannel not open
    }
  }

  async sendEncryptedText(id: string, text: string, timestamp: number): Promise<void> {
    if (!this.sessionKey || !this.dc || this.dc.readyState !== 'open') {
      throw new Error(translate('errors.e2eeNotEstablished'));
    }
    const encrypted = await encryptText(this.sessionKey, text);
    this.sendWire({
      type: 'chat',
      id,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
      timestamp,
    });
  }

  private async waitForBufferDrain(): Promise<void> {
    if (!this.dc || this.dc.bufferedAmount < MAX_BUFFERED_AMOUNT) return;
    await new Promise<void>((resolve) => {
      if (!this.dc) {
        resolve();
        return;
      }
      const onLow = () => {
        this.dc?.removeEventListener('bufferedamountlow', onLow);
        resolve();
      };
      this.dc.addEventListener('bufferedamountlow', onLow);
      window.setTimeout(() => {
        this.dc?.removeEventListener('bufferedamountlow', onLow);
        resolve();
      }, 400);
    });
  }

  async sendEncryptedFile(
    messageId: string,
    file: File,
    onProgress: (progress: number, sentChunks: number, totalChunks: number) => void
  ): Promise<FileAttachmentMeta> {
    if (!this.sessionKey || !this.dc || this.dc.readyState !== 'open') {
      throw new Error(translate('errors.fileRequiresE2ee'));
    }

    const rawBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(rawBuffer);
    const sha256 = await sha256Hex(bytes);
    const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / FILE_CHUNK_SIZE));
    const fileId = crypto.randomUUID();

    const meta: FileAttachmentMeta = {
      fileId,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      sha256,
      totalChunks,
      receivedChunks: 0,
      progress: 0,
      status: 'transferring',
    };

    const encryptedMeta = await encryptText(this.sessionKey, JSON.stringify(meta));
    this.sendWire({
      type: 'file-meta',
      messageId,
      iv: encryptedMeta.iv,
      ciphertext: encryptedMeta.ciphertext,
      timestamp: Date.now(),
    });

    for (let i = 0; i < totalChunks; i++) {
      if (this.destroyed || !this.dc || this.dc.readyState !== 'open') {
        throw new Error(translate('errors.fileTransferInterrupted'));
      }
      await this.waitForBufferDrain();
      const start = i * FILE_CHUNK_SIZE;
      const slice = bytes.subarray(start, Math.min(start + FILE_CHUNK_SIZE, bytes.byteLength));
      const encChunk = await encryptBytes(this.sessionKey, slice);
      this.sendWire({
        type: 'file-chunk',
        fileId,
        index: i,
        iv: encChunk.iv,
        ciphertext: encChunk.ciphertext,
      });
      const progress = Math.min(100, Math.round(((i + 1) / totalChunks) * 100));
      onProgress(progress, i + 1, totalChunks);
    }

    this.sendWire({
      type: 'file-complete',
      fileId,
      sha256,
    });

    return {
      ...meta,
      receivedChunks: totalChunks,
      progress: 100,
      status: 'verified',
      blobUrl: URL.createObjectURL(file),
    };
  }

  private async renegotiateInBand(): Promise<void> {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error(translate('errors.callRequiresP2p'));
    }
    if (this.pc.signalingState !== 'stable') {
      return;
    }
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    if (this.pc.localDescription?.sdp) {
      this.sendWire({ type: 'renegotiate-offer', sdp: this.pc.localDescription.sdp });
    }
  }

  public sendCallSignal(signal: CallSignalPacket): void {
    this.sendWire(signal);
  }

  async startCall(
    options: { audio: boolean; video: boolean; screen?: boolean },
    config: { initiateOffer?: boolean } = {}
  ): Promise<MediaStream> {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error(translate('errors.noActiveP2pForCall'));
    }

    const initiateOffer = config.initiateOffer ?? true;
    const stream = new MediaStream();

    if (options.screen) {
      if (!canUseWebDisplayMedia()) {
        const nativeStream = await invokeNativeScreenCapture();
        if (!nativeStream) {
          throw new Error(translate('errors.androidDisplayMediaUnsupported'));
        }
        nativeStream.getTracks().forEach((t) => stream.addTrack(t));
      } else {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30, max: 60 } },
          audio: false,
        });
        const vTrack = displayStream.getVideoTracks()[0];
        if (vTrack) {
          this.screenTrack = vTrack;
          stream.addTrack(vTrack);
        }
      }
      if (options.audio) {
        try {
          const audioStream = await mediaManager.acquireAudioStream();
          audioStream.getAudioTracks().forEach((t) => stream.addTrack(t));
        } catch {
          // Proceed with screen-only if microphone denied
        }
      }
    } else {
      const media = await mediaManager.acquireCallStream({
        audio: options.audio,
        video: options.video,
      });
      media.getTracks().forEach((t) => {
        if (t.kind === 'video') this.cameraTrack = t;
        stream.addTrack(t);
      });
    }

    this.stopLocalMediaTracksOnly();
    this.localStream = stream;

    for (const sender of this.pc.getSenders()) {
      if (sender.track) {
        this.pc.removeTrack(sender);
      }
    }
    for (const track of stream.getTracks()) {
      this.pc.addTrack(track, stream);
    }

    this.events.onLocalStream(stream);

    // Caller always initiates SDP renegotiation; callee only initiates if caller's offer
    // already arrived & finished before callee's local tracks were attached.
    if (initiateOffer || this.receivedMediaOfferWhileIdle) {
      this.receivedMediaOfferWhileIdle = false;
      await this.renegotiateInBand();
    }
    return stream;
  }

  /**
   * Hot-switches the active microphone or audio DSP constraints during an ongoing call
   * using RTCRtpSender.replaceTrack() without reconnecting or renegotiating P2P.
   */
  async switchAudioInput(overridePrefs?: Partial<MediaPreferences>): Promise<void> {
    if (this.destroyed || !this.localStream) return;

    const prevAudioTracks = this.localStream.getAudioTracks();
    const audioSender =
      this.pc.getSenders().find((s) => s.track?.kind === 'audio') ||
      this.pc
        .getTransceivers()
        .find((tr) => tr.receiver.track?.kind === 'audio' || tr.sender.track?.kind === 'audio')
        ?.sender ||
      null;

    // Only capture & replace if the call currently has an active audio track or audio sender
    if (prevAudioTracks.length === 0 && !audioSender) return;

    const wasEnabled = prevAudioTracks.length > 0 ? prevAudioTracks[0].enabled : true;
    const nextStream = await mediaManager.acquireAudioStream(overridePrefs);
    const newTrack = nextStream.getAudioTracks()[0];
    if (!newTrack) {
      mediaManager.stopStream(nextStream);
      return;
    }

    if (this.destroyed || !this.localStream) {
      newTrack.stop();
      return;
    }

    newTrack.enabled = wasEnabled;

    if (audioSender) {
      await audioSender.replaceTrack(newTrack);
    } else {
      this.pc.addTrack(newTrack, this.localStream);
      await this.renegotiateInBand();
    }

    prevAudioTracks.forEach((oldTrack) => {
      if (oldTrack !== newTrack) {
        this.localStream?.removeTrack(oldTrack);
        oldTrack.stop();
      }
    });
    this.localStream.addTrack(newTrack);
    this.events.onLocalStream(new MediaStream(this.localStream.getTracks()));
  }

  /**
   * Hot-switches the active camera during an ongoing call using RTCRtpSender.replaceTrack()
   * without dropping or renegotiating the P2P connection.
   */
  async switchVideoInput(overridePrefs?: Partial<MediaPreferences>): Promise<void> {
    if (this.destroyed || !this.localStream) return;

    const isScreenSharingNow = Boolean(
      this.screenTrack && this.screenTrack.readyState === 'live'
    );
    const prevCamera = this.cameraTrack;
    const activeVideoSender =
      this.pc.getSenders().find((s) => s.track?.kind === 'video') || null;

    // If camera is not active in this call (e.g. audio-only call), preference is saved for when camera turns on
    if (!isScreenSharingNow && !prevCamera && !activeVideoSender) {
      return;
    }

    const wasEnabled = prevCamera ? prevCamera.enabled : true;

    // Release previous camera handle first on platforms with exclusive camera locks,
    // or acquire first and stop previous after replaceTrack
    const nextStream = await mediaManager.acquireVideoStream(overridePrefs);
    const newTrack = nextStream.getVideoTracks()[0];
    if (!newTrack) {
      mediaManager.stopStream(nextStream);
      return;
    }

    if (this.destroyed || !this.localStream) {
      newTrack.stop();
      return;
    }

    newTrack.enabled = wasEnabled;

    if (isScreenSharingNow) {
      // Keep transmitting screen share; swap standby camera track for when screen share stops
      if (prevCamera && prevCamera !== newTrack) {
        prevCamera.stop();
      }
      this.cameraTrack = newTrack;
      return;
    }

    if (activeVideoSender) {
      await activeVideoSender.replaceTrack(newTrack);
    } else {
      this.pc.addTrack(newTrack, this.localStream);
      await this.renegotiateInBand();
    }

    this.localStream.getVideoTracks().forEach((oldTrack) => {
      if (oldTrack !== newTrack && oldTrack !== this.screenTrack) {
        this.localStream?.removeTrack(oldTrack);
        oldTrack.stop();
      }
    });
    if (prevCamera && prevCamera !== newTrack) {
      prevCamera.stop();
    }

    this.cameraTrack = newTrack;
    this.localStream.addTrack(newTrack);
    this.events.onLocalStream(new MediaStream(this.localStream.getTracks()));
  }

  toggleAudioTrack(enabled: boolean): void {
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = enabled;
    });
  }

  async toggleVideoTrack(enabled: boolean): Promise<boolean> {
    if (!this.localStream) return false;
    const existingVideo = this.localStream.getVideoTracks()[0];
    if (existingVideo && existingVideo !== this.screenTrack) {
      existingVideo.enabled = enabled;
      return enabled;
    }
    if (enabled) {
      const cam = await mediaManager.acquireVideoStream();
      const newTrack = cam.getVideoTracks()[0];
      if (newTrack) {
        this.cameraTrack = newTrack;
        this.localStream.addTrack(newTrack);
        const videoSender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender && !this.screenTrack) {
          await videoSender.replaceTrack(newTrack);
        } else {
          this.pc.addTrack(newTrack, this.localStream);
          await this.renegotiateInBand();
        }
        this.events.onLocalStream(new MediaStream(this.localStream.getTracks()));
        return true;
      }
    }
    return false;
  }

  async toggleScreenShare(enable: boolean): Promise<boolean> {
    if (!enable) {
      if (this.screenTrack) {
        this.screenTrack.stop();
        const sender = this.pc.getSenders().find((s) => s.track === this.screenTrack);
        if (sender) {
          if (this.cameraTrack && this.cameraTrack.readyState === 'live') {
            await sender.replaceTrack(this.cameraTrack);
          } else {
            this.pc.removeTrack(sender);
            await this.renegotiateInBand();
          }
        }
        this.localStream?.removeTrack(this.screenTrack);
        this.screenTrack = null;
        if (this.localStream) {
          this.events.onLocalStream(new MediaStream(this.localStream.getTracks()));
        }
      }
      return false;
    }

    if (!canUseWebDisplayMedia()) {
      throw new Error(translate('errors.androidDisplayMediaBlocked'));
    }

    const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const newScreenTrack = display.getVideoTracks()[0];
    if (!newScreenTrack) return false;

    this.screenTrack = newScreenTrack;
    newScreenTrack.onended = () => {
      void this.toggleScreenShare(false);
    };

    const videoSender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
    if (videoSender) {
      await videoSender.replaceTrack(newScreenTrack);
    } else {
      if (!this.localStream) this.localStream = new MediaStream();
      this.localStream.addTrack(newScreenTrack);
      this.pc.addTrack(newScreenTrack, this.localStream);
      await this.renegotiateInBand();
    }

    if (this.localStream) {
      this.localStream.getVideoTracks().forEach((t) => {
        if (t !== newScreenTrack) this.localStream?.removeTrack(t);
      });
      if (!this.localStream.getVideoTracks().includes(newScreenTrack)) {
        this.localStream.addTrack(newScreenTrack);
      }
      this.events.onLocalStream(new MediaStream(this.localStream.getTracks()));
    }
    return true;
  }

  private stopLocalMediaTracksOnly(): void {
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.screenTrack?.stop();
    this.cameraTrack?.stop();
    this.screenTrack = null;
    this.cameraTrack = null;
    this.localStream = null;
  }

  endCall(notifyPeer = true, callId?: string): void {
    this.receivedMediaOfferWhileIdle = false;
    this.stopLocalMediaTracksOnly();
    for (const sender of this.pc.getSenders()) {
      if (sender.track) {
        try {
          this.pc.removeTrack(sender);
        } catch {
          // Ignore if already closed
        }
      }
    }
    this.remoteStream.getTracks().forEach((t) => t.stop());
    this.remoteStream = new MediaStream();
    this.events.onLocalStream(null);
    this.events.onRemoteStream(new MediaStream());
    if (notifyPeer && this.dc && this.dc.readyState === 'open') {
      try {
        this.sendWire({ type: 'call-end', callId });
        void this.renegotiateInBand();
      } catch {
        // Ignore renegotiation error on teardown
      }
    }
  }

  private startStatsPolling(): void {
    this.stopStatsPolling();
    const poll = async () => {
      if (this.destroyed || this.pc.connectionState !== 'connected') return;
      try {
        const report = await this.pc.getStats();
        let activePair: Record<string, unknown> | null = null;
        const candidates = new Map<string, Record<string, unknown>>();

        report.forEach((stat) => {
          if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
            candidates.set(stat.id, stat as unknown as Record<string, unknown>);
          }
          if (
            stat.type === 'candidate-pair' &&
            (stat.nominated || stat.state === 'succeeded')
          ) {
            activePair = stat as unknown as Record<string, unknown>;
          }
        });

        if (activePair) {
          const pair = activePair as Record<string, unknown>;
          const localCand = candidates.get(String(pair.localCandidateId || ''));
          const remoteCand = candidates.get(String(pair.remoteCandidateId || ''));
          const localType = String(localCand?.candidateType || 'unknown');
          const remoteType = String(remoteCand?.candidateType || 'unknown');

          let routeType: NatRouteType = 'unknown';
          if (localType === 'relay' || remoteType === 'relay') routeType = 'relay';
          else if (localType === 'host' && remoteType === 'host') routeType = 'host';
          else if (localType === 'srflx' || remoteType === 'srflx') routeType = 'srflx';
          else if (localType === 'prflx' || remoteType === 'prflx') routeType = 'prflx';

          const rttSec =
            typeof pair.currentRoundTripTime === 'number' ? pair.currentRoundTripTime : null;

          this.events.onStats({
            routeType,
            localCandidateType: localType,
            remoteCandidateType: remoteType,
            rttMs: rttSec !== null ? Math.round(rttSec * 1000) : null,
            bytesSent: Number(pair.bytesSent || 0),
            bytesReceived: Number(pair.bytesReceived || 0),
            likelySymmetricNat: false,
            updatedAt: Date.now(),
          });
        }
      } catch {
        // Ignore transient getStats errors
      }
    };

    void poll();
    this.statsTimer = window.setInterval(() => void poll(), 3000);
  }

  private stopStatsPolling(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.remoteDescLock = false;
    this.cancelIceRecoveryTimer();
    this.cancelIceCheckingTimer();
    this.cancelExternalCandidateWatchdog();
    this.pendingIceCandidates = [];
    this.onRelayGatheredWaiters = [];
    this.stopStatsPolling();
    this.stopLocalMediaTracksOnly();
    try {
      this.dc?.close();
    } catch {
      // Ignore
    }
    try {
      this.pc.close();
    } catch {
      // Ignore
    }
    this.dc = null;
    this.sessionKey = null;
  }
}
