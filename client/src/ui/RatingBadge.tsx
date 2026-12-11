import { useEffect, useState } from "react";
import { serverNow } from "../network/serverClock";

const hour = 3_600_000;

export default function RatingBadge({ rating, className, showLabel = false, ratingAt }: {
  rating: number;
  ratingAt?: number | null;
  className?: string;
  showLabel?: boolean;
}) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!ratingAt || now >= ratingAt) return;
    const remaining = Math.max(0, ratingAt - serverNow());
    const timer = window.setTimeout(() => setNow(serverNow()), remaining ? Math.min(60_000, (remaining % hour || hour) + 10) : 0);
    return () => window.clearTimeout(timer);
  }, [now, ratingAt]);
  const value = Math.round(rating);
  const band = Math.min(9, Math.max(0, Math.floor(value / 10)));
  const hours = Math.max(0, Math.ceil(((ratingAt ?? 0) - now) / hour));
  return <span className={className ? `rn-badge ${className}` : "rn-badge"}
    data-rn-band={hours ? "pending" : band} title={hours ? `Activation de l’indice RN dans ${hours} h` : `Indice RN ${value}`}>
    {hours ? `H-${hours}` : <>{showLabel && "RN "}{value}</>}
  </span>;
}
