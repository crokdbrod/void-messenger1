import { useCallback, useEffect, useState } from 'react';
import {
  clearUsernameFromNostrProfile,
  getOrCreatePersistentNostrIdentity,
  publishUsernameDirectory,
} from '../core/nostrSignaling';
import { p2pManager } from '../core/p2pManager';
import {
  buildProfileFromContact,
  buildProfileFromIdentity,
  compressProfileAvatar,
  normalizeUsernameInput,
  profileManager,
  USERNAME_REGEX,
  type ProfileStoreSnapshot,
} from '../core/profileManager';
import { translate } from '../i18n';
import type { LocalIdentity, PeerContact, UserProfile } from '../types/messenger';

export interface UseUserProfileOptions {
  identity: LocalIdentity | null;
  contacts: PeerContact[];
  nostrRelays?: string[];
  onPersistIdentity?: (patch: {
    alias: string;
    username?: string;
    nostrPubkey?: string;
    bio: string;
    avatarDataUrl: string | null;
  }) => Promise<void>;
}

export interface UseUserProfileResult {
  ownProfile: UserProfile | null;
  peerProfiles: Record<string, UserProfile>;
  getPeerProfile: (peerId: string, fallbackContact?: PeerContact | null) => UserProfile | null;
  saveOwnProfile: (patch: {
    nickname: string;
    username?: string;
    bio: string;
    avatar: string | null;
  }) => Promise<UserProfile | null>;
  applyIncomingPeerProfile: (
    incoming: unknown,
    fallbackPeerId?: string
  ) => { updated: boolean; profile: UserProfile | null };
  requestActivePeerProfile: () => void;
  compressAvatar: (file: File) => Promise<string>;
  removePeerProfile: (peerId: string) => void;
  clearProfiles: () => void;
}

export function useUserProfile({
  identity,
  contacts,
  nostrRelays,
  onPersistIdentity,
}: UseUserProfileOptions): UseUserProfileResult {
  const [snapshot, setSnapshot] = useState<ProfileStoreSnapshot>(() =>
    profileManager.getSnapshot()
  );

  useEffect(() => {
    return profileManager.subscribe(setSnapshot);
  }, []);

  // Align local ownProfile with LocalIdentity and keep P2PManager aware of latest profile
  useEffect(() => {
    if (!identity) return;
    const nostrId = getOrCreatePersistentNostrIdentity();
    const identityWithNostr: LocalIdentity = identity.nostrPubkey
      ? identity
      : { ...identity, nostrPubkey: nostrId.pubkey };
    const synced = profileManager.syncOwnWithIdentity(identityWithNostr);
    p2pManager.updateLocalProfile(synced);
  }, [identity]);

  // Seed offline peer cache from contacts if missing (never overwrites newer synced profiles)
  useEffect(() => {
    if (contacts.length === 0) return;
    profileManager.seedPeerProfilesFromContacts(contacts);
  }, [contacts]);

  const ownProfile: UserProfile | null =
    snapshot.ownProfile ?? (identity ? buildProfileFromIdentity(identity) : null);

  const getPeerProfile = useCallback(
    (peerId: string, fallbackContact?: PeerContact | null): UserProfile | null => {
      const cached = snapshot.peerProfiles[peerId];
      if (cached) return cached;
      if (fallbackContact) return buildProfileFromContact(fallbackContact);
      return null;
    },
    [snapshot.peerProfiles]
  );

  const saveOwnProfile = useCallback(
    async (patch: {
      nickname: string;
      username?: string;
      bio: string;
      avatar: string | null;
    }): Promise<UserProfile | null> => {
      if (!identity) return null;

      const nostrId = getOrCreatePersistentNostrIdentity();
      const rawUsername = patch.username !== undefined ? patch.username.trim() : undefined;
      let cleanUsername: string | undefined;

      if (rawUsername !== undefined) {
        if (rawUsername === '') {
          cleanUsername = undefined;
        } else {
          const normalized = normalizeUsernameInput(rawUsername);
          if (!USERNAME_REGEX.test(normalized)) {
            throw new Error(translate('profile.usernameInvalidFormat'));
          }
          cleanUsername = normalized;
        }
      } else {
        cleanUsername = ownProfile?.username;
      }

      const candidateProfile: UserProfile = {
        id: identity.fingerprint,
        nickname: patch.nickname.trim() || translate('profile.defaultUser'),
        username: cleanUsername,
        nostrPubkey: nostrId.pubkey,
        bio: patch.bio,
        avatar: patch.avatar,
        updatedAt: Date.now(),
      };

      // Check Nostr username uniqueness & publish kind:0 metadata event before saving locally
      if (cleanUsername) {
        const dirRes = await publishUsernameDirectory(candidateProfile, nostrRelays);
        if (!dirRes.ok) {
          throw new Error(dirRes.error || translate('profile.usernameTaken'));
        }
      } else if (rawUsername === '' && ownProfile?.username) {
        await clearUsernameFromNostrProfile(candidateProfile, nostrRelays);
      }

      const saved = profileManager.saveOwnProfile(identity.fingerprint, {
        nickname: patch.nickname,
        username: cleanUsername ?? '',
        nostrPubkey: nostrId.pubkey,
        bio: patch.bio,
        avatar: patch.avatar,
      });

      if (onPersistIdentity) {
        await onPersistIdentity({
          alias: saved.nickname,
          username: saved.username,
          nostrPubkey: nostrId.pubkey,
          bio: saved.bio,
          avatarDataUrl: saved.avatar,
        });
      }

      await p2pManager.broadcastProfileSync(saved);
      return saved;
    },
    [identity, nostrRelays, onPersistIdentity, ownProfile?.username]
  );

  const applyIncomingPeerProfile = useCallback(
    (incoming: unknown, fallbackPeerId?: string) => {
      return profileManager.upsertPeerProfile(incoming, fallbackPeerId);
    },
    []
  );

  const requestActivePeerProfile = useCallback(() => {
    p2pManager.requestActivePeerProfile();
  }, []);

  const removePeerProfile = useCallback((peerId: string) => {
    profileManager.removePeerProfile(peerId);
  }, []);

  const clearProfiles = useCallback(() => {
    profileManager.clearAll();
  }, []);

  return {
    ownProfile,
    peerProfiles: snapshot.peerProfiles,
    getPeerProfile,
    saveOwnProfile,
    applyIncomingPeerProfile,
    requestActivePeerProfile,
    compressAvatar: compressProfileAvatar,
    removePeerProfile,
    clearProfiles,
  };
}
