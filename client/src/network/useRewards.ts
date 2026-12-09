import { useCallback, useEffect, useRef, useState } from "react";
import type { RewardBadge, RewardKey, Rewards } from "../../../shared/rewardTypes";
import type { PlayGameSound } from "../ui/useGameAudio";
import { markRewardsSeen, readRewards } from "./accountApi";
import { socket } from "./socket";

type Update = { unlocked?: RewardBadge[]; viewed?: RewardKey[] };
type Loaded = { id: string; data?: Rewards; error?: string };
const key = ({ category, tier }: RewardKey) => `${category}:${tier}`;
const toastDurationMs = 3_600;

export function useRewards(accountId: string | undefined, canCelebrate: boolean, playSound: PlayGameSound) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [revision, setRevision] = useState(0);
  const [batched, setBatched] = useState<{ id: string; badges: RewardBadge[] }>();
  const [visible, setVisible] = useState(() => !document.hidden);
  const pending = batched?.id === accountId ? batched?.badges[0] : undefined;
  const toast = canCelebrate && visible ? pending : undefined;
  const sounded = useRef<string>(null);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const applyViewed = useCallback((viewed: RewardKey[]) => {
    const seen = new Set(viewed.map(key));
    setLoaded((current) => current?.id === accountId && current?.data ? {
      ...current, data: { ...current.data, badges: current.data.badges.map((badge) =>
        seen.has(key(badge)) ? { ...badge, unseen: false } : badge) },
    } : current);
  }, [accountId]);

  useEffect(() => {
    if (!accountId) return;
    const controller = new AbortController();
    void readRewards(accountId, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setLoaded({ id: accountId, data }); },
      (error: Error) => { if (!controller.signal.aborted) setLoaded({ id: accountId, error: error.message }); },
    );
    return () => controller.abort();
  }, [accountId, revision]);

  useEffect(() => {
    if (!accountId) return;
    const received = new Set<string>();
    function update({ unlocked, viewed }: Update) {
      if (viewed) applyViewed(viewed);
      if (unlocked) {
        const fresh = unlocked.filter((badge) => {
          if (received.has(key(badge))) return false;
          received.add(key(badge));
          return true;
        });
        if (fresh.length) setBatched((current) => ({
          id: accountId!, badges: [...(current && current.id === accountId ? current.badges : []), ...fresh],
        }));
      }
      refresh();
    }
    function pageVisibility() {
      setVisible(!document.hidden);
      if (!document.hidden) refresh();
    }
    socket.on("rewards:updated", update);
    socket.on("connect", refresh);
    document.addEventListener("visibilitychange", pageVisibility);
    return () => {
      socket.off("rewards:updated", update);
      socket.off("connect", refresh);
      document.removeEventListener("visibilitychange", pageVisibility);
    };
  }, [accountId, applyViewed, refresh]);

  useEffect(() => {
    if (!toast) return;
    const identity = `${accountId}:${key(toast)}`;
    if (sounded.current !== identity) {
      sounded.current = identity;
      playSound("reward");
    }
    const timer = window.setTimeout(() => {
      setBatched((current) => current && current.id === accountId ? { ...current, badges: current.badges.slice(1) } : current);
    }, toastDurationMs);
    return () => window.clearTimeout(timer);
  }, [accountId, playSound, toast]);

  const mark = useCallback(async (badges: RewardKey[]) => {
    const { viewed } = await markRewardsSeen(badges);
    applyViewed([...viewed, ...badges]);
    refresh();
  }, [applyViewed, refresh]);

  const own = loaded?.id === accountId ? loaded : undefined;
  return { data: own?.data, error: own?.error, refresh, mark, toast };
}

export type OwnRewards = ReturnType<typeof useRewards>;
