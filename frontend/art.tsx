// Small original restaurant illustrations, each with its own storefront colors.
const food = [
  <g transform="rotate(-14 28 28)">
    <path fill="#fff2ad" d="M10 11Q27 4 46 13L26 48Z" />
    <path fill="#f7bc44" d="M14 15Q28 9 42 16L26 45Z" />
    <path d="M11 13Q27 5 46 14" stroke="#aa4825" strokeWidth="7" />
    <path d="M11 12Q27 4 46 13" stroke="#ffad48" strokeWidth="4" />
    <g fill="#cf3022">
      <circle cx="21" cy="21" r="4" />
      <circle cx="34" cy="19" r="4.4" />
      <circle cx="27" cy="31" r="4" />
    </g>
    <path d="M28 16l-1 4m-2 6l-5-1m13 0l1 3" stroke="#398449" strokeWidth="2.8" />
  </g>,
  <g>
    <rect x="8" y="32" width="40" height="13" rx="6" fill="#bc5118" />
    <rect x="8" y="32" width="40" height="10" rx="5" fill="#ffb349" />
    <rect x="7" y="26" width="42" height="10" rx="5" fill="#692d1c" />
    <path fill="#ffcf44" d="M9 26H47L33 35 23 29Z" />
    <path d="M9 26l6-2 7 3 8-3 8 2 9-2" stroke="#298347" strokeWidth="5" />
    <path d="M9 22c1-18 36-18 38 0Z" fill="#f89627" stroke="#9f481b" strokeWidth="1.5" />
    <path d="M20 16l1-1m6-2h2m5 3h1m-10 3h1" stroke="#fff5ba" strokeWidth="2" />
  </g>,
  <g>
    <path d="M22 28L42 6M29 27L48 11" stroke="#763925" strokeWidth="2.4" />
    <path d="M12 27Q12 16 20 23Q24 14 28 22Q39 13 44 27" stroke="#f39b2e" strokeWidth="5" />
    <path d="M8 25h40Q45 44 28 44T8 25" fill="#df422b" />
    <path d="M11 29h34m-26 6q9 9 18 0" stroke="#fff5de" strokeWidth="2" fill="none" />
    <path d="M21 44h14" stroke="#b53124" strokeWidth="4" />
    <circle fill="#569845" cx="17" cy="23" r="3" />
  </g>,
  <g>
    <path fill="#762f1b" d="M8 25H48Q48 46 28 46T8 25" />
    <path fill="#fcf1c7" d="M10 26Q12 13 28 13T46 26" />
    <path d="M15 24l8-3m10-1l4-1m-14-2h3m3 7h3m-12 8h15" stroke="#ef922e" strokeWidth="3" />
    <path d="M29 14l-5-5m5 5v-6m0 6l6-6" stroke="#298548" strokeWidth="3" />
    <path d="M9 27h38" stroke="#c96536" strokeWidth="4" />
  </g>,
  <g>
    <circle cx="28" cy="28" r="21" fill="#fffbee" />
    <circle cx="28" cy="28" r="17" fill="#609855" />
    <path d="M27 11Q12 25 26 40Q7 36 13 21Z" fill="#baea76" />
    <circle cx="35" cy="21" r="7" fill="#fff2c2" />
    <circle cx="35" cy="21" r="4" fill="#f5ab38" />
    <circle cx="21" cy="22" r="4" fill="#ed5432" />
    <circle cx="24" cy="35" r="4" fill="#fa754b" />
    <path stroke="#fff2d0" strokeWidth="2" d="M34 31l5 1m-7 4l4 1" />
  </g>,
  <g transform="rotate(-32 28 28)">
    <ellipse cx="28" cy="28" rx="25" ry="14" fill="#428557" />
    <rect x="7" y="17" width="42" height="18" rx="5" fill="#e1842a" />
    <rect x="7" y="17" width="42" height="14" rx="5" fill="#ffcb65" />
    <ellipse cx="45" cy="26" rx="5" ry="9" fill="#ae561f" stroke="#fee888" strokeWidth="2" />
    <path d="M14 22h19m-16 4h5" stroke="#ed9638" strokeWidth="3" />
  </g>,
  <g transform="rotate(30 28 28)">
    <rect x="16" y="10" width="24" height="37" rx="7" fill="#e5aa4e" />
    <circle cx="23" cy="13" r="6" fill="#348648" />
    <circle cx="33" cy="14" r="6" fill="#f05232" />
    <path d="M16 14L40 30V44Q28 54 16 44Z" fill="#fff0c6" />
    <path fill="#ff6343" d="M16 29L40 40V46L16 36Z" />
  </g>,
];
const colors = ['#ffe4d3', '#ffefd0', '#fbe1de', '#faebd3', '#e1f1df', '#fdefc9', '#fce0ca'];
export function Food({ index }: { index: number }) {
  return (
    <svg
      aria-hidden="true"
      className="food"
      viewBox="0 0 56 56"
      strokeLinecap="round"
      style={{ background: colors[index] }}
    >
      {food[index]}
    </svg>
  );
}
export function Avatar({ index }: { index: number }) {
  const bg = ['#dce8ed', '#fae3ce', '#d7e8d6', '#f6dadb', '#e3dcf5'][index % 5];
  const shirt = ['#22516b', '#d98454', '#16867a', '#d35948', '#544478'][index % 5];
  return (
    <svg viewBox="0 0 52 52" className="avatar" aria-hidden="true">
      <circle cx="26" cy="26" r="26" fill={bg} />
      <path d="M6 52q2-17 20-17t20 17" fill={shirt} />
      <path d="M21 31v7q5 6 10 0v-7" fill="#b97755" />
      <path d="M14 19q0-13 12-13t12 13v10H14Z" fill="#382e29" />
      <rect x="16" y="12" width="20" height="23" rx="10" fill="#df9b6d" />
      <path d="M15 21L15 14Q23 0 35 10l3 10-7-7q-4 6-16 8" fill="#382d28" />
      <path d="M21 22v1m10-1v1" stroke="#35241d" strokeWidth="2" strokeLinecap="round" />
      {index % 2 === 0 && <path fill="#46312a" d="M16 24Q23 30 26 27Q31 29 36 24Q34 37 26 36T16 24" />}
      <path d="M23 29q3 3 6 0" fill="none" stroke="#faf6f4" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
