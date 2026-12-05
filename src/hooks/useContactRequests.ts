import { useCallback, useEffect, useRef, useState } from 'react';
import {
  contactRequestManager,
  type ApprovedContactPayload,
  type ContactRequestsSnapshot,
} from '../core/contactRequestManager';
import { lookupUserByUsername } from '../core/nostrSignaling';
import type { ContactRequestRecord, DirectoryUserRecord, UserProfile } from '../types/messenger';

export interface UseContactRequestsOptions {
  relays: string[];
  enabled: boolean;
  soundEnabled: boolean;
  ownProfile: UserProfile | null;
  onContactApproved: (approved: ApprovedContactPayload) => Promise<void> | void;
}

export interface UseContactRequestsResult {
  incomingRequests: ContactRequestRecord[];
  outgoingRequests: ContactRequestRecord[];
  pendingIncomingCount: number;
  lookupByUsername: (username: string) => Promise<DirectoryUserRecord | null>;
  sendContactRequest: (target: DirectoryUserRecord) => Promise<ContactRequestRecord | null>;
  acceptContactRequest: (requestId: string) => Promise<ContactRequestRecord | null>;
  declineContactRequest: (requestId: string) => Promise<void>;
  cancelOutgoingRequest: (requestId: string) => void;
  retryOutgoingRequest: (requestId: string) => Promise<ContactRequestRecord | null>;
  getOutgoingForPubkey: (peerPubkey: string) => ContactRequestRecord | null;
  clearContactRequests: () => void;
}

export function useContactRequests({
  relays,
  enabled,
  soundEnabled,
  ownProfile,
  onContactApproved,
}: UseContactRequestsOptions): UseContactRequestsResult {
  const [snapshot, setSnapshot] = useState<ContactRequestsSnapshot>(() =>
    contactRequestManager.getSnapshot()
  );

  const ownProfileRef = useRef<UserProfile | null>(ownProfile);
  ownProfileRef.current = ownProfile;

  const relaysRef = useRef<string[]>(relays);
  relaysRef.current = relays;

  const onApprovedRef = useRef(onContactApproved);
  onApprovedRef.current = onContactApproved;

  useEffect(() => {
    contactRequestManager.setSoundEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => {
    const unsubSnap = contactRequestManager.subscribe(setSnapshot);
    const unsubApproved = contactRequestManager.onApproved((approved) => {
      void onApprovedRef.current(approved);
    });
    return () => {
      unsubSnap();
      unsubApproved();
    };
  }, []);

  useEffect(() => {
    if (!enabled || relays.length === 0) {
      contactRequestManager.stop();
      return;
    }
    contactRequestManager.start(relays);
    return () => {
      contactRequestManager.stop();
    };
  }, [enabled, relays]);

  const lookupByUsername = useCallback(async (username: string) => {
    return lookupUserByUsername(username, relaysRef.current);
  }, []);

  const sendContactRequest = useCallback(async (target: DirectoryUserRecord) => {
    const profile = ownProfileRef.current;
    if (!profile) return null;
    return contactRequestManager.sendRequest(target, profile);
  }, []);

  const acceptContactRequest = useCallback(async (requestId: string) => {
    const profile = ownProfileRef.current;
    if (!profile) return null;
    return contactRequestManager.acceptRequest(requestId, profile);
  }, []);

  const declineContactRequest = useCallback(async (requestId: string) => {
    await contactRequestManager.declineRequest(requestId);
  }, []);

  const cancelOutgoingRequest = useCallback((requestId: string) => {
    contactRequestManager.cancelOutgoingRequest(requestId);
  }, []);

  const retryOutgoingRequest = useCallback(async (requestId: string) => {
    const profile = ownProfileRef.current;
    if (!profile) return null;
    return contactRequestManager.retryOutgoingRequest(requestId, profile);
  }, []);

  const getOutgoingForPubkey = useCallback((peerPubkey: string) => {
    return contactRequestManager.getOutgoingForPubkey(peerPubkey);
  }, []);

  const clearContactRequests = useCallback(() => {
    contactRequestManager.clearAll();
  }, []);

  return {
    incomingRequests: snapshot.incoming,
    outgoingRequests: snapshot.outgoing,
    pendingIncomingCount: snapshot.pendingIncomingCount,
    lookupByUsername,
    sendContactRequest,
    acceptContactRequest,
    declineContactRequest,
    cancelOutgoingRequest,
    retryOutgoingRequest,
    getOutgoingForPubkey,
    clearContactRequests,
  };
}
