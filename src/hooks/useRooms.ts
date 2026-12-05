import { useCallback, useEffect, useMemo, useState } from 'react';
import { roomManager, type RoomManagerSnapshot } from '../core/roomManager';
import type {
  GroupCallPeerState,
  LocalIdentity,
  NetworkSettings,
  RoomEntity,
  RoomMessage,
  RoomType,
  ServerChannel,
  ServerChannelKind,
  UserProfile,
} from '../types/messenger';

export interface UseRoomsOptions {
  identity: LocalIdentity | null;
  ownProfile: UserProfile | null;
  settings: NetworkSettings;
}

export interface UseRoomsResult {
  rooms: RoomEntity[];
  groupsAndChannels: RoomEntity[];
  servers: RoomEntity[];
  messagesByRoom: Record<string, RoomMessage[]>;
  onlinePeersByRoom: Record<string, string[]>;
  activeCallPeersByRoom: Record<string, GroupCallPeerState[]>;
  createRoom: (options: {
    type: RoomType;
    name: string;
    description?: string;
    avatar?: string | null;
  }) => Promise<RoomEntity>;
  joinRoomByInvite: (link: string) => Promise<RoomEntity>;
  sendRoomMessage: (roomId: string, text: string, channelId?: string) => Promise<RoomMessage>;
  toggleReaction: (roomId: string, msgId: string, emoji: string) => Promise<void>;
  addServerChannel: (
    roomId: string,
    name: string,
    kind: ServerChannelKind
  ) => Promise<ServerChannel>;
  deleteServerChannel: (roomId: string, channelId: string) => Promise<void>;
  deleteRoom: (roomId: string) => Promise<void>;
  clearAllRooms: () => Promise<void>;
}

export function useRooms({
  identity,
  ownProfile,
  settings,
}: UseRoomsOptions): UseRoomsResult {
  const [snapshot, setSnapshot] = useState<RoomManagerSnapshot>(() =>
    roomManager.getSnapshot()
  );

  useEffect(() => {
    const unsub = roomManager.subscribe(setSnapshot);
    void roomManager.hydrate();
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    roomManager.setRuntimeContext(identity, ownProfile, settings);
  }, [identity, ownProfile, settings]);

  const groupsAndChannels = useMemo(
    () => snapshot.rooms.filter((r) => r.type === 'group' || r.type === 'channel'),
    [snapshot.rooms]
  );

  const servers = useMemo(
    () => snapshot.rooms.filter((r) => r.type === 'server'),
    [snapshot.rooms]
  );

  const createRoom = useCallback(
    (options: {
      type: RoomType;
      name: string;
      description?: string;
      avatar?: string | null;
    }) => roomManager.createRoom(options),
    []
  );

  const joinRoomByInvite = useCallback(
    (link: string) => roomManager.joinRoomByInvite(link),
    []
  );

  const sendRoomMessage = useCallback(
    (roomId: string, text: string, channelId?: string) =>
      roomManager.sendRoomMessage(roomId, text, channelId),
    []
  );

  const toggleReaction = useCallback(
    (roomId: string, msgId: string, emoji: string) =>
      roomManager.toggleReaction(roomId, msgId, emoji),
    []
  );

  const addServerChannel = useCallback(
    (roomId: string, name: string, kind: ServerChannelKind) =>
      roomManager.addServerChannel(roomId, name, kind),
    []
  );

  const deleteServerChannel = useCallback(
    (roomId: string, channelId: string) => roomManager.deleteServerChannel(roomId, channelId),
    []
  );

  const deleteRoom = useCallback((roomId: string) => roomManager.deleteRoom(roomId), []);
  const clearAllRooms = useCallback(() => roomManager.clearAllRooms(), []);

  return {
    rooms: snapshot.rooms,
    groupsAndChannels,
    servers,
    messagesByRoom: snapshot.messagesByRoom,
    onlinePeersByRoom: snapshot.onlinePeersByRoom,
    activeCallPeersByRoom: snapshot.activeCallPeersByRoom,
    createRoom,
    joinRoomByInvite,
    sendRoomMessage,
    toggleReaction,
    addServerChannel,
    deleteServerChannel,
    deleteRoom,
    clearAllRooms,
  };
}
