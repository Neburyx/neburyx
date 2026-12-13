const POINTS = [
  [32, 91],
  [144, 29],
  [155, 155],
  [274, 79],
  [307, 191],
] as const;

const LINES = [
  [0, 1],
  [0, 2],
  [1, 2],
  [1, 3],
  [2, 3],
  [2, 4],
  [3, 4],
] as const;

/** A drawing of a few connected points, for the statement beside the sign-in forms. */
export function ConnectedData() {
  return (
    <svg className="auth-connected" viewBox="0 0 350 230" width="350" height="230" aria-hidden="true">
      {LINES.map(([from, to]) => (
        <line key={`${from}-${to}`} x1={POINTS[from][0]} y1={POINTS[from][1]} x2={POINTS[to][0]} y2={POINTS[to][1]} />
      ))}
      {POINTS.map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="6.25" />
      ))}
    </svg>
  );
}
