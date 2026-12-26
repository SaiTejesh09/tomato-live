import type { Point } from './contracts.js';

// Observations are internal to a single snapshot. No rider identifiers.
export type Movement = [lng: number, lat: number, vx: number, vy: number];

export function travelTime(from: Point, to: Point, length: number, base: number, flow: Movement[]) {
  const expected = Math.ceil((length * 1.25) / base);
  const fallback = { seconds: expected, adjustment: 0, observed: false };
  if (length < 80 || flow.length < 3) return fallback;
  const scale = 111195 * Math.cos((from.y * Math.PI) / 180);
  const east = (x: number) => (((x - from.x + 540) % 360) - 180) * scale;
  const dx = east(to.x),
    dy = (to.y - from.y) * 111195;
  const norm = Math.hypot(dx, dy);
  if (!norm) return fallback;
  const speeds: number[] = [];
  for (const [x, y, vx, vy] of flow) {
    const speed = Math.hypot(vx, vy);
    // Restrict to movement within 45 degrees of this leg and 250 m of its path.
    if (!speed || vx * dx + vy * dy < speed * norm * Math.SQRT1_2) continue;
    const a = east(x),
      b = (y - from.y) * 111195;
    const along = (a * dx + b * dy) / norm;
    if (along < 0 || along > Math.min(norm, 2500) || Math.abs(a * dy - b * dx) / norm > 250) continue;
    speeds.push(speed);
  }
  if (speeds.length < 3) return fallback;
  speeds.sort((a, b) => a - b);
  const mid = Math.floor(speeds.length / 2);
  const median = (speeds[mid] + speeds[Math.floor((speeds.length - 1) / 2)]) / 2;
  // Blend with observed rider pace. Do not extrapolate beyond local coverage.
  const adjusted = 0.4 * base + 0.6 * Math.min(10, Math.max(1.5, median));
  const covered = Math.min(2500, length);
  const seconds = Math.ceil(1.25 * (covered / adjusted + (length - covered) / base));
  return { seconds, adjustment: seconds - expected, observed: true };
}
