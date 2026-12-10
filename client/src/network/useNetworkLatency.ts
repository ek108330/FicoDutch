import { useEffect, useState } from "react";
import { socket } from "./socket";

export function useNetworkLatency(active: boolean) {
  const [latency, setLatency] = useState<number>();
  useEffect(() => {
    if (!active) return;
    let listening = true;
    function measure() {
      if (!socket.connected) return;
      const start = performance.now();
      socket.volatile.timeout(2500).emit("network:latency", (error: Error | null) => {
        if (listening) setLatency(error ? undefined : Math.round(performance.now() - start));
      });
    }
    measure();
    const timer = window.setInterval(measure, 3500);
    return () => {
      listening = false;
      window.clearInterval(timer);
      setLatency(undefined);
    };
  }, [active]);
  return active ? latency : undefined;
}
