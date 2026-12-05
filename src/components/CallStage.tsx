import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  PhoneOff,
  Settings,
  Users,
  Video,
  VideoOff,
  VolumeX,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePeerAudioPrefs } from '../hooks/usePeerAudioPrefs';
import { useTranslation } from '../hooks/useTranslation';
import type { GroupCallParticipant, GroupCallSnapshot } from '../services/groupCallEngine';
import { mediaManager } from '../services/mediaManager';
import type { CallState } from '../types/messenger';
import { formatDuration } from '../utils/format';
import { PeerAvatar } from './PeerAvatar';
import { PeerVolumeControl } from './PeerVolumeControl';

interface CallStageProps {
  peerName: string;
  peerAvatar?: string | null;
  callState: CallState;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  audioOutputId: string;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onToggleScreen: () => void;
  onOpenMediaSettings: () => void;
  onEndCall: () => void;
}

export function CallStage({
  peerName,
  peerAvatar,
  callState,
  localStream,
  remoteStream,
  audioOutputId,
  onToggleAudio,
  onToggleVideo,
  onToggleScreen,
  onOpenMediaSettings,
  onEndCall,
}: CallStageProps) {
  const { t } = useTranslation();
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const { getPeerPref, setPeerVolume, togglePeerMute, resetPeerAudio } = usePeerAudioPrefs();
  const peerPref = getPeerPref(callState.peerId);
  const remoteAudioEnabled = callState.remoteAudioEnabled !== false;

  // Video element displays visual track only (muted so audio flows strictly via <audio> pipeline)
  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  // Dedicated <audio> element with 0-200% WebView2-safe volume/boost pipeline & setSinkId()
  useEffect(() => {
    const audioEl = remoteAudioRef.current;
    if (!callState.active || !audioEl) return;
    mediaManager.applyRemoteAudioPipeline(audioEl, remoteStream, {
      volumePercent: peerPref.volume,
      muted: peerPref.muted,
      audioOutputId,
    });
  }, [callState.active, remoteStream, peerPref.volume, peerPref.muted, audioOutputId]);

  useEffect(() => {
    const audioEl = remoteAudioRef.current;
    return () => {
      mediaManager.cleanupRemoteAudioPipeline(audioEl);
    };
  }, []);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream]);

  useEffect(() => {
    if (!callState.active || !callState.startedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(
        Math.max(0, Math.floor((Date.now() - (callState.startedAt || Date.now())) / 1000))
      );
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [callState.active, callState.startedAt]);

  if (!callState.active) return null;

  const hasRemoteVideo = Boolean(
    remoteStream && remoteStream.getVideoTracks().some((t) => t.readyState === 'live')
  );
  const hasLocalVideo = Boolean(
    localStream && localStream.getVideoTracks().some((t) => t.readyState === 'live')
  );

  return (
    <div
      className={`border-b border-[var(--border-color)] bg-[#050505] relative overflow-hidden transition-all ${
        expanded ? 'fixed inset-0 z-40 border-b-0 flex flex-col' : 'h-64 sm:h-72'
      }`}
    >
      <div className="relative flex-1 w-full h-full flex items-center justify-center bg-[#050505]">
        {/* Dedicated remote audio element for reliable WebView2 playback & 0-200% gain */}
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

        <video
          ref={remoteVideoRef}
          autoPlay
          muted
          playsInline
          className={`w-full h-full object-contain ${hasRemoteVideo ? 'block' : 'hidden'}`}
        />

        {!hasRemoteVideo && (
          <div className="flex flex-col items-center justify-center text-center px-6 space-y-2">
            <div className="relative">
              <PeerAvatar name={peerName} avatarDataUrl={peerAvatar} size="lg" />
              {!remoteAudioEnabled && (
                <span
                  className="w-6 h-6 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[#F59E0B] flex items-center justify-center absolute -bottom-1 -left-1"
                  title={t('calls.peerMutedYou')}
                >
                  <MicOff className="w-3.5 h-3.5" />
                </span>
              )}
              {peerPref.muted && (
                <span
                  className="w-6 h-6 rounded-full bg-[#DC2626] border border-[#050505] text-white flex items-center justify-center absolute -bottom-1 -right-1"
                  title={t('calls.mutedLocally')}
                >
                  <VolumeX className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
            <div className="text-base font-semibold text-[#FFFFFF]">{peerName}</div>
            <div className="text-xs text-[#A3A3A3] font-mono tabular-nums">
              DTLS-SRTP · {formatDuration(elapsedSec)}
            </div>
          </div>
        )}

        {hasLocalVideo && (
          <div className="absolute top-3 right-3 w-32 sm:w-40 aspect-video rounded-xl overflow-hidden border border-white/15 bg-[#121212]">
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover"
            />
          </div>
        )}

        {/* Top Peer Bar with clear Remote Self-Mute vs Local User-Mute badges & Discord Volume Popover */}
        <div className="absolute top-0 left-0 right-0 flex items-center justify-between gap-2 px-4 py-2.5 bg-gradient-to-b from-black/80 to-transparent">
          <div className="text-xs text-[#FFFFFF] font-medium flex items-center gap-2 min-w-0">
            <span className="truncate">{peerName}</span>
            <span aria-hidden="true" className="text-white/40">
              ·
            </span>
            <span className="font-mono tabular-nums text-[#A3A3A3] shrink-0">
              {formatDuration(elapsedSec)}
            </span>
            {!remoteAudioEnabled && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/60 border border-[#F59E0B]/40 text-[#F59E0B] text-[10px]"
                title={t('calls.peerMutedYou')}
              >
                <MicOff className="w-3 h-3 shrink-0" />
                <span className="hidden sm:inline">{t('calls.micMutedShort')}</span>
              </span>
            )}
            {peerPref.muted && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#DC2626]/25 border border-[#DC2626]/50 text-[#FCA5A5] text-[10px]"
                title={t('calls.mutedLocally')}
              >
                <VolumeX className="w-3 h-3 shrink-0" />
                <span className="hidden sm:inline">{t('calls.mutedByYouShort')}</span>
              </span>
            )}
            {callState.screenSharing && (
              <>
                <span aria-hidden="true" className="text-white/40">
                  ·
                </span>
                <span className="text-[#22C55E] shrink-0">{t('calls.screenSharingLive')}</span>
              </>
            )}
          </div>

          {callState.peerId && !hasLocalVideo && (
            <PeerVolumeControl
              peerName={peerName}
              volume={peerPref.volume}
              muted={peerPref.muted}
              onChangeVolume={(v) => setPeerVolume(callState.peerId!, v)}
              onToggleMute={() => togglePeerMute(callState.peerId!)}
              onReset={() => resetPeerAudio(callState.peerId!)}
              placement="bottom"
              align="right"
            />
          )}
        </div>

        <div className="absolute bottom-0 left-0 right-0 px-3 sm:px-4 py-3 bg-gradient-to-t from-black/85 via-black/45 to-transparent">
          {callState.error && (
            <p className="text-xs text-[#FCA5A5] text-center mb-2 max-w-lg mx-auto">
              {callState.error}
            </p>
          )}
          <div className="flex items-center justify-center gap-2 sm:gap-2.5 flex-wrap">
            {callState.peerId && hasLocalVideo && (
              <PeerVolumeControl
                peerName={peerName}
                volume={peerPref.volume}
                muted={peerPref.muted}
                onChangeVolume={(v) => setPeerVolume(callState.peerId!, v)}
                onToggleMute={() => togglePeerMute(callState.peerId!)}
                onReset={() => resetPeerAudio(callState.peerId!)}
                placement="top"
                align="left"
              />
            )}

            <button
              type="button"
              onClick={onToggleAudio}
              className={`btn-tactile h-11 min-w-[44px] px-3 sm:px-3.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                callState.audioEnabled
                  ? 'bg-[#18181B]/90 border-white/15 text-[#FFFFFF] hover:bg-[#27272A]'
                  : 'bg-[#DC2626]/20 border-[#DC2626]/40 text-[#FCA5A5]'
              }`}
              aria-label={callState.audioEnabled ? t('calls.muteMic') : t('calls.unmuteMic')}
            >
              {callState.audioEnabled ? (
                <Mic className="w-4 h-4 shrink-0" />
              ) : (
                <MicOff className="w-4 h-4 shrink-0" />
              )}
              <span className="hidden sm:inline">
                {callState.audioEnabled ? t('calls.micBtn') : t('calls.mutedBtn')}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleVideo}
              className={`btn-tactile h-11 min-w-[44px] px-3 sm:px-3.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                callState.videoEnabled
                  ? 'bg-[#18181B]/90 border-white/15 text-[#FFFFFF] hover:bg-[#27272A]'
                  : 'bg-[#0F0F10]/90 border-white/10 text-[#A3A3A3] hover:text-[#FFFFFF]'
              }`}
              aria-label={callState.videoEnabled ? t('calls.disableCamera') : t('calls.enableCamera')}
            >
              {callState.videoEnabled ? (
                <Video className="w-4 h-4 shrink-0" />
              ) : (
                <VideoOff className="w-4 h-4 shrink-0" />
              )}
              <span className="hidden sm:inline">{t('calls.cameraBtn')}</span>
            </button>

            <button
              type="button"
              onClick={onToggleScreen}
              className={`btn-tactile h-11 min-w-[44px] px-3 sm:px-3.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                callState.screenSharing
                  ? 'bg-[#22C55E]/20 border-[#22C55E]/40 text-[#86EFAC]'
                  : 'bg-[#0F0F10]/90 border-white/10 text-[#A3A3A3] hover:text-[#FFFFFF]'
              }`}
              aria-label={callState.screenSharing ? t('calls.stopScreen') : t('calls.shareScreen')}
            >
              {callState.screenSharing ? (
                <MonitorOff className="w-4 h-4 shrink-0" />
              ) : (
                <Monitor className="w-4 h-4 shrink-0" />
              )}
              <span className="hidden sm:inline">{t('calls.screenBtn')}</span>
            </button>

            <button
              type="button"
              onClick={onOpenMediaSettings}
              className="btn-tactile h-11 w-11 rounded-xl border border-white/15 bg-[#18181B]/90 text-[#E4E4E7] hover:text-[#FFFFFF] hover:bg-[#27272A] inline-flex items-center justify-center transition-colors shrink-0"
              title={t('calls.openMediaSettings')}
              aria-label={t('media.modalAria')}
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="btn-tactile h-11 w-11 rounded-xl border border-white/10 bg-[#0F0F10]/90 text-[#A3A3A3] hover:text-[#FFFFFF] inline-flex items-center justify-center transition-colors shrink-0"
              aria-label={expanded ? t('calls.collapseWindowAria') : t('calls.expandWindowAria')}
            >
              {expanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onEndCall}
              className="btn-tactile h-11 px-3.5 sm:px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              aria-label={t('calls.endCall')}
            >
              <PhoneOff className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">{t('calls.endBtn')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ==================== GROUP CALL / VOICE CHANNEL AUDIO & GRID ====================

interface RemotePeerAudioElementProps {
  participant: GroupCallParticipant;
  audioOutputId: string;
}

/**
 * Dedicated <audio> element per remote participant.
 * Uses mediaManager.applyRemoteAudioPipeline() for 0-200% volume (direct 0-100% +
 * safe GainNode boost 101-200% with automatic fallback) and setSinkId() output routing.
 */
function RemotePeerAudioElement({ participant, audioOutputId }: RemotePeerAudioElementProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    mediaManager.applyRemoteAudioPipeline(el, participant.stream, {
      volumePercent: participant.volume,
      muted: participant.localMuted,
      audioOutputId,
    });
  }, [participant.stream, participant.volume, participant.localMuted, audioOutputId]);

  useEffect(() => {
    const el = audioRef.current;
    return () => {
      mediaManager.cleanupRemoteAudioPipeline(el);
    };
  }, []);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}

/**
 * Always-mounted headless audio rack for active group/voice calls so audio never cuts out
 * when switching to another chat or server channel.
 */
export function GroupCallAudioRack({
  groupCall,
  audioOutputId,
}: {
  groupCall: GroupCallSnapshot;
  audioOutputId: string;
}) {
  if (!groupCall.active) return null;
  const remotes = groupCall.participants.filter((p) => !p.isLocal);
  return (
    <div className="sr-only" aria-hidden="true">
      {remotes.map((p) => (
        <RemotePeerAudioElement
          key={p.peerId}
          participant={p}
          audioOutputId={audioOutputId}
        />
      ))}
    </div>
  );
}

interface GroupParticipantTileProps {
  participant: GroupCallParticipant;
  onSetPeerVolume: (peerId: string, volume: number) => void;
  onTogglePeerLocalMute: (peerId: string) => void;
  onResetPeerAudio: (peerId: string) => void;
}

function GroupParticipantTile({
  participant,
  onSetPeerVolume,
  onTogglePeerLocalMute,
  onResetPeerAudio,
}: GroupParticipantTileProps) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasLiveVideo = Boolean(
    participant.stream &&
      participant.stream.getVideoTracks().some((t) => t.readyState === 'live') &&
      (participant.videoEnabled || participant.screenSharing)
  );

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = hasLiveVideo ? participant.stream : null;
  }, [participant.stream, hasLiveVideo]);

  return (
    <div
      className={`relative rounded-xl overflow-visible bg-[#111113] border flex flex-col items-center justify-center min-h-[144px] transition-all ${
        participant.speaking
          ? 'border-[#22C55E] ring-2 ring-[#22C55E]/70'
          : 'border-white/10'
      }`}
    >
      {hasLiveVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full rounded-xl ${
            participant.screenSharing ? 'object-contain' : 'object-cover'
          }`}
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 py-5 px-3">
          <div
            className={`rounded-full p-0.5 transition-shadow ${
              participant.speaking ? 'ring-2 ring-[#22C55E]' : ''
            }`}
          >
            <PeerAvatar
              name={participant.name}
              avatarDataUrl={participant.avatar}
              size="md"
            />
          </div>
          <span className="text-xs font-medium text-white truncate max-w-[160px]">
            {participant.name}
            {participant.isLocal ? t('common.youSuffix') : ''}
          </span>
        </div>
      )}

      {/* Tile bottom bar: name, distinct self-mute vs local-mute indicators, Discord volume popover */}
      <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 rounded-b-xl bg-gradient-to-t from-black/90 via-black/65 to-transparent flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-medium text-white truncate">
            {participant.name}
            {participant.isLocal ? t('common.youSuffix') : ''}
          </span>

          {!participant.audioEnabled && (
            <span
              className="inline-flex items-center justify-center text-[#F59E0B] shrink-0"
              title={
                participant.isLocal
                  ? t('calls.yourMicMuted')
                  : t('calls.participantMicMuted')
              }
            >
              <MicOff className="w-3.5 h-3.5" />
            </span>
          )}

          {!participant.isLocal && participant.localMuted && (
            <span
              className="inline-flex items-center justify-center text-[#EF4444] shrink-0"
              title={t('calls.mutedLocally')}
            >
              <VolumeX className="w-3.5 h-3.5" />
            </span>
          )}

          {participant.screenSharing && (
            <Monitor className="w-3 h-3 text-[#22C55E] shrink-0" />
          )}
        </div>

        {!participant.isLocal && (
          <PeerVolumeControl
            peerName={participant.name}
            volume={participant.volume}
            muted={participant.localMuted}
            onChangeVolume={(v) => onSetPeerVolume(participant.peerId, v)}
            onToggleMute={() => onTogglePeerLocalMute(participant.peerId)}
            onReset={() => onResetPeerAudio(participant.peerId)}
            placement="top"
            align="right"
          />
        )}
      </div>
    </div>
  );
}

interface GroupCallStageProps {
  groupCall: GroupCallSnapshot;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onToggleScreen: () => void;
  onOpenMediaSettings: () => void;
  onLeaveCall: () => void;
  onSetPeerVolume: (peerId: string, volume: number) => void;
  onTogglePeerLocalMute: (peerId: string) => void;
  onResetPeerAudio: (peerId: string) => void;
}

export function GroupCallStage({
  groupCall,
  onToggleAudio,
  onToggleVideo,
  onToggleScreen,
  onOpenMediaSettings,
  onLeaveCall,
  onSetPeerVolume,
  onTogglePeerLocalMute,
  onResetPeerAudio,
}: GroupCallStageProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!groupCall.active || !groupCall.startedAt) {
      setElapsedSec(0);
      return;
    }
    const tick = () => {
      setElapsedSec(
        Math.max(0, Math.floor((Date.now() - (groupCall.startedAt || Date.now())) / 1000))
      );
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [groupCall.active, groupCall.startedAt]);

  if (!groupCall.active) return null;

  const count = groupCall.participants.length;
  const gridClass =
    count <= 1
      ? 'grid-cols-1 max-w-md mx-auto w-full'
      : count === 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : count <= 4
          ? 'grid-cols-2'
          : 'grid-cols-2 lg:grid-cols-3';

  return (
    <div
      className={`border-b border-[var(--border-color)] bg-[#050505] flex flex-col overflow-visible transition-all ${
        expanded ? 'fixed inset-0 z-40 border-b-0' : 'min-h-[260px] max-h-[380px]'
      }`}
    >
      {/* Top Info Bar */}
      <div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 text-xs text-white">
          <span className="w-2 h-2 rounded-full bg-[#22C55E] animate-pulse shrink-0" />
          <span className="font-semibold truncate">
            {groupCall.channelName
              ? `${groupCall.roomName} · ${groupCall.channelName}`
              : groupCall.roomName}
          </span>
          <span className="text-white/40">·</span>
          <span className="inline-flex items-center gap-1 text-[#A3A3A3] shrink-0">
            <Users className="w-3.5 h-3.5" />
            {count}
          </span>
          <span className="text-white/40">·</span>
          <span className="font-mono tabular-nums text-[#A3A3A3] shrink-0">
            {formatDuration(elapsedSec)}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="h-8 w-8 rounded-lg border border-white/10 bg-[#111113] text-[#A3A3A3] hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
          aria-label={expanded ? t('calls.collapseGridAria') : t('calls.expandGridAria')}
        >
          {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Auto-Reflow Participant Grid */}
      <div className="flex-1 overflow-y-auto p-3">
        <div className={`grid ${gridClass} gap-2.5 h-full auto-rows-fr`}>
          {groupCall.participants.map((p) => (
            <GroupParticipantTile
              key={p.peerId}
              participant={p}
              onSetPeerVolume={onSetPeerVolume}
              onTogglePeerLocalMute={onTogglePeerLocalMute}
              onResetPeerAudio={onResetPeerAudio}
            />
          ))}
        </div>
      </div>

      {/* Controls Bar */}
      <div className="px-3 py-2.5 border-t border-white/10 bg-[#09090B] shrink-0">
        {groupCall.error && (
          <p className="text-[11px] text-[#FCA5A5] text-center mb-2">{groupCall.error}</p>
        )}
        <div className="flex items-center justify-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onToggleAudio}
            className={`btn-tactile h-10 min-w-[42px] px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              groupCall.audioEnabled
                ? 'bg-[#18181B] border-white/15 text-white hover:bg-[#27272A]'
                : 'bg-[#DC2626]/20 border-[#DC2626]/40 text-[#FCA5A5]'
            }`}
          >
            {groupCall.audioEnabled ? (
              <Mic className="w-4 h-4 shrink-0" />
            ) : (
              <MicOff className="w-4 h-4 shrink-0" />
            )}
            <span className="hidden sm:inline">
              {groupCall.audioEnabled ? t('calls.micBtn') : t('calls.mutedBtn')}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleVideo}
            className={`btn-tactile h-10 min-w-[42px] px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              groupCall.videoEnabled
                ? 'bg-[#18181B] border-white/15 text-white hover:bg-[#27272A]'
                : 'bg-[#0F0F10] border-white/10 text-[#A3A3A3] hover:text-white'
            }`}
          >
            {groupCall.videoEnabled ? (
              <Video className="w-4 h-4 shrink-0" />
            ) : (
              <VideoOff className="w-4 h-4 shrink-0" />
            )}
            <span className="hidden sm:inline">{t('calls.cameraBtn')}</span>
          </button>

          <button
            type="button"
            onClick={onToggleScreen}
            className={`btn-tactile h-10 min-w-[42px] px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              groupCall.screenSharing
                ? 'bg-[#22C55E]/20 border-[#22C55E]/40 text-[#86EFAC]'
                : 'bg-[#0F0F10] border-white/10 text-[#A3A3A3] hover:text-white'
            }`}
          >
            {groupCall.screenSharing ? (
              <MonitorOff className="w-4 h-4 shrink-0" />
            ) : (
              <Monitor className="w-4 h-4 shrink-0" />
            )}
            <span className="hidden sm:inline">{t('calls.screenBtn')}</span>
          </button>

          <button
            type="button"
            onClick={onOpenMediaSettings}
            className="btn-tactile h-10 w-10 rounded-xl border border-white/15 bg-[#18181B] text-[#E4E4E7] hover:text-white hover:bg-[#27272A] inline-flex items-center justify-center cursor-pointer"
            title={t('media.modalAria')}
            aria-label={t('media.modalAria')}
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onLeaveCall}
            className="btn-tactile h-10 px-3.5 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <PhoneOff className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">{t('calls.leaveCall')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
