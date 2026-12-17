// The geometry of a sparkline (pure): the same days as the chart, a gap blank (the line breaks), estimated days dashed,
// today so far dotted, and a dot at the end of the last day that has a number. The y axis starts at 0 (a sparkline is
// a shape, never a number: the card's text carries the value).
import { splitPath } from './scale';

export interface SparkGeometry {
  solid: string;
  dashed: string;
  dotted: string;
  /** Lone days between gaps. */
  dots: { i: number; x: number; y: number; est: boolean }[];
  /** The end dot: the last day with a number. Null when there is none. */
  end: { x: number; y: number; est: boolean; partial: boolean } | null;
  /** Days with a number. */
  count: number;
}

export function sparkGeometry(
  points: (number | null)[],
  est: boolean[],
  partial: boolean[],
  w: number,
  h: number,
  pad = 3,
): SparkGeometry {
  const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
  const max = Math.max(0, ...points.filter(finite));
  const n = points.length;
  const x = (i: number) => (n > 1 ? pad + (i * (w - 2 * pad)) / (n - 1) : w / 2);
  const y = (v: number) => (max <= 0 ? h - pad : pad + (h - 2 * pad) * (1 - v / max));
  const p = splitPath(points, est, x, y, partial);
  let last = -1;
  points.forEach((v, i) => {
    if (finite(v)) last = i;
  });
  return {
    solid: p.solid,
    dashed: p.dashed,
    dotted: p.dotted,
    dots: p.dots,
    end: last < 0 ? null : { x: x(last), y: y(points[last] as number), est: !!est[last], partial: !!partial[last] },
    count: points.filter(finite).length,
  };
}
