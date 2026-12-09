import { useEffect, useState } from "react";
import type { FriendPresence, FriendsList } from "../../../shared/friends";
import { readFriends } from "./accountApi";
import { socket } from "./socket";

export function useFriends(enabled = true) {
  const [data, setData] = useState<FriendsList>();
  const [listError, setListError] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let pending: AbortController | undefined;
    const latestPresence = new Map<string, FriendPresence>();
    function load() {
      pending?.abort();
      latestPresence.clear();
      const controller = new AbortController();
      pending = controller;
      void readFriends(controller.signal).then((next) => {
        if (controller.signal.aborted) return;
        pending = undefined;
        setListError(false);
        setData({ ...next, friends: next.friends.map((friend) =>
          ({ ...friend, ...latestPresence.get(friend.id) })) });
        latestPresence.clear();
      }, () => {
        if (!controller.signal.aborted) {
          pending = undefined;
          setListError(true);
        }
      });
    }
    function presence(status: FriendPresence) {
      if (pending) latestPresence.set(status.id, status);
      setData((current) => current && ({ ...current, friends: current.friends.map((friend) =>
        friend.id === status.id ? { ...friend, ...status } : friend) }));
    }
    load();
    socket.on("connect", load);
    socket.on("friends:changed", load);
    socket.on("friends:presence", presence);
    return () => {
      pending?.abort();
      socket.off("connect", load);
      socket.off("friends:changed", load);
      socket.off("friends:presence", presence);
    };
  }, [enabled]);

  return { data, setData, listError };
}
