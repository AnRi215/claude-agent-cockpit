const TILTED: ReadonlyArray<readonly [number, number]> = [
  [1, 10],
  [2, 9],
  [3, 8],
  [3, 4],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 4],
  [6, 3],
  [7, 2],
  [7, 6],
  [8, 5],
  [9, 4],
  [7, 1],
  [8, 2],
  [9, 3],
  [10, 4]
];

export function PinIcon({ pinned }: { pinned: boolean }) {
  return (
    <svg className={`pin-icon${pinned ? " pin-icon-on" : ""}`} viewBox="0 0 12 12" width="12" height="12" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true" focusable="false">
      {pinned ? (
        <>
          <rect x="3" y="1" width="6" height="2" />
          <rect x="4" y="3" width="4" height="3" />
          <rect x="2" y="6" width="8" height="2" />
          <rect x="5" y="8" width="2" height="3" />
        </>
      ) : (
        TILTED.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />)
      )}
    </svg>
  );
}
