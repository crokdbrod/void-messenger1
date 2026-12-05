import { useCallback, useEffect, useState } from 'react';
import {
  groupCallEngine,
  type GroupCallSnapshot,
  type JoinGroupCallOptions,
} from '../services/groupCallEngine';
import type { LocalIdentity, UserProfile } from '../types/messenger';

export function useGroupCall(identity: LocalIdentity | null, profile: UserProfile | null) {
  const [groupCall, setGroupCall] = useState<GroupCallSnapshot>(() =>
    groupCallEngine.getSnapshot()
  );

  useEffect(() => {
    groupCallEngine.setIdentityContext(identity, profile);
  }, [identity, profile]);

  useEffect(() => {
    setGroupCall(groupCallEngine.getSnapshot());
    return groupCallEngine.subscribe(setGroupCall);
  }, []);

  const joinGroupCall = useCallback(async (options: JoinGroupCallOptions) => {
    await groupCallEngine.joinGroupCall(options);
  }, []);

  const leaveGroupCall = useCallback(async () => {
    await groupCallEngine.leaveGroupCall(false);
  }, []);

  const toggleGroupAudio = useCallback(async () => {
    await groupCallEngine.toggleAudio();
  }, []);

  const toggleGroupVideo = useCallback(async () => {
    await groupCallEngine.toggleVideo();
  }, []);

  const toggleGroupScreen = useCallback(async () => {
    await groupCallEngine.toggleScreen();
  }, []);

  const setGroupPeerVolume = useCallback((peerId: string, volume: number) => {
    groupCallEngine.setPeerVolume(peerId, volume);
  }, []);

  const toggleGroupPeerLocalMute = useCallback((peerId: string) => {
    groupCallEngine.togglePeerLocalMute(peerId);
  }, []);

  const resetGroupPeerAudio = useCallback((peerId: string) => {
    groupCallEngine.resetPeerAudio(peerId);
  }, []);

  const hotSwitchGroupAudio = useCallback(async () => {
    await groupCallEngine.hotSwitchAudio();
  }, []);

  const hotSwitchGroupVideo = useCallback(async () => {
    await groupCallEngine.hotSwitchVideo();
  }, []);

  return {
    groupCall,
    joinGroupCall,
    leaveGroupCall,
    toggleGroupAudio,
    toggleGroupVideo,
    toggleGroupScreen,
    setGroupPeerVolume,
    toggleGroupPeerLocalMute,
    resetGroupPeerAudio,
    hotSwitchGroupAudio,
    hotSwitchGroupVideo,
  };
}
