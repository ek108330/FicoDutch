import { useCallback, useEffect, useState } from "react";
import type { FriendPresence, FriendsList } from "../../../shared/friends";
import { readFriends, readPersonalSummary } from "./accountApi";
import { socket } from "./socket";

export function useFriends(accountId?: string) {
  const [loaded, setLoaded] = useState<{ id: string; data: FriendsList }>();
  const [failure, setFailure] = useState<string>();
  const setData = useCallback((update: (data: FriendsList) => FriendsList) => {
    setLoaded((current) => current && current.id === accountId ? { ...current, data: update(current.data) } : current);
  }, [accountId]);

  useEffect(() => {
    if (!accountId) return;
    let pending: AbortController | undefined;
    let connectedBefore = socket.connected;
    const latestPresence = new Map<string, FriendPresence>();
    function load(initial = false) {
      pending?.abort();
      latestPresence.clear();
      const controller = new AbortController();
      pending = controller;
      const request = initial ? readPersonalSummary(accountId!, controller.signal).then(({ friends }) => friends).catch((error) => {
        if (controller.signal.aborted) throw error;
        return readFriends(controller.signal);
      }) : readFriends(controller.signal);
      void request.then((next) => {
        if (controller.signal.aborted) return;
        pending = undefined;
        setFailure(undefined);
        setLoaded({ id: accountId!, data: { ...next, friends: next.friends.map((friend) =>
          ({ ...friend, ...latestPresence.get(friend.id) })) } });
        latestPresence.clear();
      }, () => {
        if (!controller.signal.aborted) {
          pending = undefined;
          setFailure(accountId);
        }
      });
    }
    function presence(status: FriendPresence) {
      if (pending) latestPresence.set(status.id, status);
      setData((current) => ({ ...current, friends: current.friends.map((friend) =>
        friend.id === status.id ? { ...friend, ...status } : friend) }));
    }
    const onConnect = () => {
      if (connectedBefore || !pending) load();
      connectedBefore = true;
    };
    const onChange = () => load();
    load(true);
    socket.on("connect", onConnect);
    socket.on("friends:changed", onChange);
    socket.on("friends:presence", presence);
    return () => {
      pending?.abort();
      socket.off("connect", onConnect);
      socket.off("friends:changed", onChange);
      socket.off("friends:presence", presence);
    };
  }, [accountId, setData]);

  return { data: loaded?.id === accountId ? loaded?.data : undefined, setData, listError: !!accountId && failure === accountId };
}
