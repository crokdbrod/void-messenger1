import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_PEER_AUDIO_PREF,
  peerAudioPrefs,
  type PeerAudioPref,
} from '../core/peerAudioPrefs';

export interface UsePeerAudioPrefsResult {
  prefsMap: Record<string, PeerAudioPref>;
  getPeerPref: (peerId: string | null | undefined) => PeerAudioPref;
  setPeerVolume: (peerId: string, volume: number) => void;
  togglePeerMute: (peerId: string) => void;
  resetPeerAudio: (peerId: string) => void;
}

export function usePeerAudioPrefs(): UsePeerAudioPrefsResult {
  const [prefsMap, setPrefsMap] = useState<Record<string, PeerAudioPref>>(() =>
    peerAudioPrefs.getAll()
  );

  useEffect(() => {
    setPrefsMap(peerAudioPrefs.getAll());
    return peerAudioPrefs.subscribe(setPrefsMap);
  }, []);

  const getPeerPref = useCallback(
    (peerId: string | null | undefined): PeerAudioPref => {
      if (!peerId) return { ...DEFAULT_PEER_AUDIO_PREF };
      return prefsMap[peerId] || { ...DEFAULT_PEER_AUDIO_PREF };
    },
    [prefsMap]
  );

  const setPeerVolume = useCallback((peerId: string, volume: number) => {
    peerAudioPrefs.setPeerVolume(peerId, volume);
  }, []);

  const togglePeerMute = useCallback((peerId: string) => {
    peerAudioPrefs.togglePeerMute(peerId);
  }, []);

  const resetPeerAudio = useCallback((peerId: string) => {
    peerAudioPrefs.resetPeerAudio(peerId);
  }, []);

  return {
    prefsMap,
    getPeerPref,
    setPeerVolume,
    togglePeerMute,
    resetPeerAudio,
  };
}
