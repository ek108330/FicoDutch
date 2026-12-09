import { useCallback, useState } from "react";

const hapticsKey = "ficodutch-haptics";
export type PlayHaptic = (duration: number) => void;

export function useGameHaptics() {
  const [hapticsEnabled, setHapticsEnabled] = useState(() => localStorage.getItem(hapticsKey) !== "off");
  const vibrate = useCallback<PlayHaptic>((duration) => {
    if (hapticsEnabled && !document.hidden && navigator.maxTouchPoints > 0) navigator.vibrate?.(duration);
  }, [hapticsEnabled]);

  function changeHapticsEnabled(enabled: boolean) {
    if (!enabled && navigator.maxTouchPoints > 0) navigator.vibrate?.(0);
    localStorage.setItem(hapticsKey, enabled ? "on" : "off");
    setHapticsEnabled(enabled);
  }

  return { hapticsEnabled, changeHapticsEnabled, vibrate };
}
