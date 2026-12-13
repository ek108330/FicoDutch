import { avatarLength, avatarSide } from "../../../shared/pixelAvatar";

export type AvatarTool = "brush" | "fill" | "picker" | "erase";

export function drawPixel(grid: Uint8Array, cell: number, ink: number, horizontal: boolean, vertical: boolean, fill: boolean) {
  const x = cell % avatarSide;
  const y = Math.floor(cell / avatarSide);
  const columns = vertical ? [x, avatarSide - 1 - x] : [x];
  const rows = horizontal ? [y, avatarSide - 1 - y] : [y];
  const targets = rows.flatMap((row) => columns.map((column) => row * avatarSide + column));
  if (!fill) {
    targets.forEach((index) => { grid[index] = ink; });
    return;
  }
  const previous = grid.slice();
  const visited = new Uint8Array(avatarLength);
  for (const target of targets) {
    const color = previous[target];
    if (color === ink) continue;
    const queue = [target];
    while (queue.length) {
      const current = queue.pop()!;
      if (visited[current] || previous[current] !== color) continue;
      visited[current] = 1;
      grid[current] = ink;
      if (current % avatarSide > 0) queue.push(current - 1);
      if (current % avatarSide < avatarSide - 1) queue.push(current + 1);
      if (current >= avatarSide) queue.push(current - avatarSide);
      if (current < avatarLength - avatarSide) queue.push(current + avatarSide);
    }
  }
}

export function drawLine(from: number, to: number, paint: (index: number) => void) {
  let x = from % avatarSide;
  let y = Math.floor(from / avatarSide);
  const targetX = to % avatarSide;
  const targetY = Math.floor(to / avatarSide);
  const dx = Math.abs(targetX - x);
  const dy = -Math.abs(targetY - y);
  const sx = x < targetX ? 1 : -1;
  const sy = y < targetY ? 1 : -1;
  let distance = dx + dy;
  for (;;) {
    paint(y * avatarSide + x);
    if (x === targetX && y === targetY) return;
    const doubled = distance * 2;
    if (doubled >= dy) { distance += dy; x += sx; }
    if (doubled <= dx) { distance += dx; y += sy; }
  }
}
