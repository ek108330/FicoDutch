let offset = 0;

export function syncServerClock(time: number) {
  if (Number.isFinite(time)) offset = time - Date.now();
}

export const serverNow = () => Date.now() + offset;
