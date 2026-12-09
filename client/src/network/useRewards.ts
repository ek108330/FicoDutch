import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RewardBadge, RewardKey, RewardRound, Rewards } from "../../../shared/rewardTypes";
import type { PlayGameSound } from "../ui/useGameAudio";
import { markRewardsSeen, readRewards } from "./accountApi";
import { socket } from "./socket";

type Update = { unlocked?: RewardBadge[]; viewed?: RewardKey[] };
type Loaded = { id: string; data?: Rewards; error?: string };
type Notice = { badge: RewardBadge; delivered?: boolean };
const key = ({ category, tier }: RewardKey) => `${category}:${tier}`;
const isFromRound = (badge: RewardBadge, round: RewardRound) =>
  badge.round?.matchId === round.matchId && badge.round.number === round.number;
const toastDurationMs = 3_600;
const emptyNotices: Notice[] = [];

export function useRewards(accountId: string | undefined, canToast: boolean, scoreRound: RewardRound | null, playSound: PlayGameSound) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [revision, setRevision] = useState(0);
  const [notifications, setNotifications] = useState<{ id: string; entries: Notice[] }>();
  const [visible, setVisible] = useState(() => !document.hidden);
  const own = loaded?.id === accountId ? loaded : undefined;
  const notices = notifications?.id === accountId ? notifications?.entries ?? emptyNotices : emptyNotices;
  const toast = canToast && visible && !scoreRound ? notices.find(({ delivered }) => !delivered)?.badge : undefined;
  const sounded = useRef(new Set<string>());
  const roundAwards = useMemo(() => {
    if (!scoreRound) return [];
    const badges = [...notices.map(({ badge }) => badge), ...(own?.data?.badges ?? [])];
    return [...new Map(badges.filter((badge) => isFromRound(badge, scoreRound)).map((badge) => [key(badge), badge])).values()];
  }, [notices, own?.data?.badges, scoreRound]);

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
        if (fresh.length) setNotifications((current) => ({
          id: accountId!, entries: [...(current && current.id === accountId ? current.entries : []), ...fresh.map((badge) => ({ badge }))],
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

  const markDelivered = useCallback((badges: RewardBadge[]) => {
    const delivered = new Set(badges.map(key));
    setNotifications((current) => current && current.id === accountId ? {
      ...current, entries: current.entries.map((entry) => delivered.has(key(entry.badge)) ? { ...entry, delivered: true } : entry),
    } : current);
  }, [accountId]);

  const chime = useCallback((badges: RewardBadge[]) => {
    const identities = badges.map((badge) => `${accountId}:${key(badge)}`);
    if (identities.every((identity) => sounded.current.has(identity))) return;
    for (const identity of identities) sounded.current.add(identity);
    playSound("reward");
  }, [accountId, playSound]);

  useEffect(() => {
    if (!scoreRound || !visible) return;
    const incoming = notices.filter(({ badge, delivered }) => !delivered && isFromRound(badge, scoreRound)).map(({ badge }) => badge);
    if (!incoming.length) return;
    const frame = window.requestAnimationFrame(() => {
      chime(incoming);
      markDelivered(incoming);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [chime, markDelivered, notices, scoreRound, visible]);

  useEffect(() => {
    if (!toast) return;
    chime([toast]);
    const timer = window.setTimeout(() => markDelivered([toast]), toastDurationMs);
    return () => window.clearTimeout(timer);
  }, [chime, markDelivered, toast]);

  const mark = useCallback(async (badges: RewardKey[]) => {
    const { viewed } = await markRewardsSeen(badges);
    applyViewed([...viewed, ...badges]);
    refresh();
  }, [applyViewed, refresh]);

  return { data: own?.data, error: own?.error, refresh, mark, toast, roundAwards };
}

export type OwnRewards = ReturnType<typeof useRewards>;
