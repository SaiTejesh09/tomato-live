import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Plus, Minus, LocateFixed, Layers, Motorbike, House, Store, Check } from 'lucide-react';
import { xy, streetPath, names, eta, terminal, type Order, type Rider, type XY } from './data.js';

const avenues = [
  'M-600 70L242 70L313 141L464 141L532 73L775 73L850 144L1700 144',
  'M-300 182L306 182L405 285L839 285L1055 115L1600 115',
  'M-400 500L-32 482L110 380L240 380L240 330L365 330L410 285L530 285L530 230L657 230L719 168L1300 168',
  'M-400 230H138L238 330H365L470 428H810L1135 705',
  'M-400 565L183 565L291 460L458 460L536 380L811 380L1100 90',
  'M-200 330L70 330L171 232H358L483 357H830L980 505H1600',
  'M-220 625L266 625L397 510H685L756 581L1200 581',
  'M-100 10L175 275L175 450L390 650V1050',
  'M-70 -300L320 94L320 183L291 232V465L152 680V1150',
  'M-260 0L53 305V654L312 926',
  'M380 -500L380 48L415 85V170L470 224L470 428L555 510L555 1200',
  'M585 -500L585 91L530 141V231M530 285V380L659 510L659 1200',
  'M662 -450L662 148L719 205V348L665 401V542L960 805',
  'M827 -500V166L783 220V334L844 394V658L1210 1000',
  'M1050 -170L907 15V313L951 355V587L1220 880',
  'M-600 -82H1300M-600 815H1300M-300 700L980 700L1300 810',
];
const arterial = [
  'M-700 305L-50 305Q50 305 115 261L225 193L344 193L434 264L575 328L760 328L838 251L990 251L1250 71',
  'M-350 405L47 405Q117 405 170 461L250 537H517L622 428L793 428L993 630H1500',
  'M107 -390V17Q107 79 164 124L246 194L345 193L392 122L465 48H727L780 -15L781 -600',
  'M923 -300L923 44L843 125V246L882 296V506L746 630V1100',
];
const labels: [string, number, number, number?][] = [
  ['PALACE GROUNDS', 155, 34],
  ['VASANTH NAGAR', 221, 133],
  ['SHIVAJI NAGAR', 387, 211],
  ['H A L A S U R U', 620, 189],
  ['INDIRANAGAR', 810, 230],
  ['RICHMOND TOWN', 411, 409],
  ['DOMLUR', 781, 402],
  ['ASHOK NAGAR', 518, 348],
  ['LANGFORD TOWN', 315, 516],
  ['C O X   T O W N', 720, 26],
  ['SHANTINAGAR', 190, 487],
  ['TIPPASANDRA', 977, 350],
  ['MG Road', 510, 292, 24],
  ['Residency Road', 337, 371, 0],
  ['100 Feet Road', 870, 370, 90],
  ['Old Airport Road', 755, 433, 0],
  ['Museum Road', 463, 375, -90],
  ['Cubbon Road', 298, 197, 0],
  ['Infantry Road', 365, 135, 0],
  ['Cambridge Rd', 654, 319, -90],
  ['Lalbagh Road', 241, 421, 0],
  ['COMMERCIAL ST', 538, 90],
  ['KODIHALLI', 951, 482],
];
const City = memo(function City() {
  return (
    <g pointerEvents="none">
      <defs>
        {[0, 1, 2].map((i) => (
          <pattern
            key={i}
            id={'district' + i}
            patternUnits="userSpaceOnUse"
            patternTransform={'rotate(' + [0, -21, 29][i] + ')'}
            width={159}
            height={124}
          >
            <rect width="159" height="124" fill="#eeede8" />
            <path
              d="M1 0V124M81 0V90M43 0V33M124 60V124M0 2H159M0 62H159M0 33H81M96 32H159M0 91H125M35 91V124M105 0V16"
              stroke="#fff"
              strokeWidth="5"
              fill="none"
            />
            <path
              d="M6 15H68M22 15V33M22 62V91M61 62V79H37M98 64V49H144V33M56 108H123M140 80H159M141 81V110M94 90V64M13 102V124"
              stroke="#fff"
              strokeWidth="2.4"
              fill="none"
            />
            <g fill="#e4e4df">
              <rect x="4" y="5" width="13" height="7" />
              <rect x="53" y="37" width="23" height="11" />
              <rect x="7" y="66" width="11" height="16" />
              <rect x="128" y="100" width="9" height="21" />
              <rect x="89" y="21" width="28" height="6" />
              <rect x="58" y="98" width="19" height="7" />
            </g>
          </pattern>
        ))}
        <pattern id="trees" width="22" height="17" patternUnits="userSpaceOnUse">
          <circle cx="5" cy="4" r="2" fill="#95c99e" />
          <circle cx="15" cy="13" r="2.4" fill="#abd5ac" />
        </pattern>
      </defs>
      <rect x="-1900" y="-1600" width="4900" height="4100" fill="url(#district0)" />
      <path
        fill="url(#district1)"
        d="M-1500-800H560L330 192L240 194L50 302H-1500ZM403 452L621 330H748L928 520L820 974H377ZM720 168L808 -100L1600 -90V93L902 250H755Z"
      />
      <path
        fill="url(#district2)"
        d="M-100 405L111 416L328 600V1000H-500ZM470 219L571 82L724 75L762 173L643 338L467 287ZM930 300L1220 60H1900V950H1250L900 540Z"
      />
      <g fill="#cde7cc" stroke="#bbdfbe" strokeWidth="1.4">
        <path id="park" d="M64 272L149 220L202 224L228 265L214 312L157 361L113 350L94 362L57 330Z" />
        <path d="M-5 101L96 28L148 86L146 111L73 158Z M257 503L276 468H370L326 507Z M838 334L902 300L945 351L870 372Z M340 97L351 77L393 85L389 118H349Z M481 430H531L552 469L486 493Z M694 376L742 364L764 395L709 416Z M951 117L1023 80L1055 133H964Z M551 240H592V274H551Z M650 582L702 601L743 671L610 706L577 669Z" />
        <path d="M24 547L142 480L227 577L182 651H22Z M720 43L772 5L823 34V90L768 96Z" />
      </g>
      <use href="#park" fill="url(#trees)" opacity=".6" />
      <path
        d="M156 228L157 275L124 306L112 347M75 287L127 306L209 300M156 275L212 247M177 49L79 95"
        stroke="#eaf6dc"
        fill="none"
        strokeWidth="4"
      />
      <path
        d="M531 4Q574 18 604 5L647 40L653 103L627 154L581 166L542 145L536 105L508 84Z"
        fill="#cee6ce"
      />
      <path
        d="M537 12Q553 27 585 17L605 19L624 46L635 88L624 119L595 154L567 143L549 117L545 87L520 74Z"
        fill="#abd9f1"
      />
      <path d="M586 93q24-24 21-2t-21 2" fill="#bee1c8" />
      <path d="M1028 421Q961 420 941 469T890 567Q845 615 962 679L1105 567Z" fill="#b1dcef" />
      <path
        d="M-300 592L150 590L282 465L425 464L482 408L690 408L924 170L1200 140"
        stroke="#c3c5c2"
        strokeWidth="6"
        fill="none"
      />
      <path
        d="M-300 592L150 590L282 465L425 464L482 408L690 408L924 170L1200 140"
        stroke="#fff"
        strokeDasharray="8 4"
        strokeWidth="3"
        fill="none"
      />
      <g fill="none" strokeLinejoin="round" strokeLinecap="round">
        {[
          ['#daddd9', 11],
          ['white', 8],
        ].map(([stroke, w]) => (
          <path key={stroke} d={avenues.join(' ')} stroke={String(stroke)} strokeWidth={w} />
        ))}
        {[
          ['#dedbd1', 13],
          ['#fffdf6', 10],
        ].map(([stroke, w]) => (
          <path key={stroke} d={arterial.join(' ')} stroke={String(stroke)} strokeWidth={w} />
        ))}
      </g>
      {labels.map(([word, x, y, turn]) => (
        <text
          key={word}
          transform={'translate(' + x + ' ' + y + ') rotate(' + (turn ?? 0) + ')'}
          textAnchor="middle"
          fontSize={turn === undefined ? 14 : 11}
          letterSpacing={turn === undefined ? 1.65 : 0.25}
          fontWeight={turn === undefined ? 700 : 600}
          fill={turn === undefined ? '#888e91' : '#999b99'}
          strokeWidth="3"
          stroke="#fafaf8"
          paintOrder="stroke"
        >
          {word}
        </text>
      ))}
      <text fill="#52845a" x="141" y="293" fontSize="15" textAnchor="middle" fontWeight="650">
        Cubbon Park
      </text>
      <text fill="#478db3" x="585" y="73" fontSize="13" textAnchor="middle" fontWeight="650">
        Ulsoor Lake
      </text>
    </g>
  );
});

export function CityMap({
  order,
  rider,
  fleet,
  openRider,
  children,
  live,
}: {
  order: Order;
  rider?: Rider;
  fleet: Rider[];
  openRider: (r: Rider) => void;
  children: ReactNode;
  live: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<XY | null>(null);
  const [aspect, ratio] = useState(1.55),
    [zoom, setZoom] = useState(1),
    [offset, pan] = useState<XY>([0, 0]),
    [others, setOthers] = useState(true);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (height > 0) ratio(width / height);
    });
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  function reset() {
    setZoom(1);
    pan([0, 0]);
  }
  useEffect(() => reset(), [order.id]);
  const w = Math.max(930, aspect * 570) / zoom,
    h = w / aspect,
    x0 = 500 - w / 2 + offset[0],
    y0 = 339 - h / 2 + offset[1];
  const pin = ([x, y]: XY): CSSProperties => ({
    left: ((x - x0) / w) * 100 + '%',
    top: ((y - y0) / h) * 100 + '%',
  });
  const pickup = xy(order.pickup),
    dest = xy(order.dropoff),
    here = rider?.online && !terminal(order) ? xy(rider.location) : null;
  const route = (a: XY, b: XY) =>
    streetPath(a, b)
      .map((p) => p.join(','))
      .join(' ');
  // Include the rider's other stops up to this order's destination, in ETA order.
  const stops = rider?.stops ?? [];
  const end = stops.findIndex((s) => s.order_id === order.id && s.action === 'dropoff');
  const ahead = here ? stops.slice(0, end + 1) : [];
  const go = ahead.length
    ? ahead.map((s, i) => route(i ? xy(ahead[i - 1].location) : here!, xy(s.location))).join(' ')
    : route(here ?? pickup, dest);
  const complete = order.status === 'PICKED_UP' || order.status === 'DELIVERED';
  return (
    <div
      className="map"
      ref={ref}
      aria-label="Bengaluru demo route map"
      onPointerDown={(e) => {
        if ((e.target as Element).closest('button,.selection')) return;
        drag.current = [e.clientX, e.clientY];
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const scale = w / e.currentTarget.clientWidth;
        pan([
          Math.max(-490, Math.min(490, offset[0] + (drag.current[0] - e.clientX) * scale)),
          Math.max(-370, Math.min(370, offset[1] + (drag.current[1] - e.clientY) * scale)),
        ]);
        drag.current = [e.clientX, e.clientY];
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <svg className="basemap" viewBox={[x0, y0, w, h].join(' ')} preserveAspectRatio="none">
        <City />
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {here && complete && (
            <polyline
              points={route(pickup, dest)}
              stroke="#ed6155"
              strokeDasharray="6 10"
              strokeWidth="5"
            />
          )}
          <polyline points={go} stroke="white" strokeWidth="12" />
          <polyline
            points={go}
            stroke={terminal(order) ? '#6c9281' : '#f04439'}
            strokeWidth="7.3"
            strokeDasharray={here ? undefined : '10 7'}
          />
        </g>
      </svg>
      {others &&
        fleet.map(
          (r, i) =>
            r.id !== rider?.id &&
            r.online && (
              <button
                key={r.id}
                aria-label={'View ' + names[i]}
                title={names[i]}
                className={'marker smallRider ' + (r.load ? 'occupied' : '')}
                style={pin(xy(r.location))}
                onClick={() => openRider(r)}
              >
                <Motorbike size={18} />
              </button>
            ),
        )}
      <div className="marker endpoint pickup" title="Restaurant" style={pin(pickup)}>
        <Store size={19} />
      </div>
      <div className="marker endpoint home" title="Delivery address" style={pin(dest)}>
        <House size={19} />
      </div>
      {ahead.map(
        (s, i) =>
          s.order_id !== order.id && (
            <button
              key={s.order_id + s.action}
              className="marker waypoint"
              title={'Shared route · Stop ' + (i + 1)}
              style={pin(xy(s.location))}
              onClick={() => openRider(rider!)}
            >
              {i + 1}
            </button>
          ),
      )}
      {here && (
        <button
          className="marker current"
          style={pin(here)}
          onClick={() => openRider(rider!)}
          aria-label="Assigned rider"
        >
          <Motorbike strokeWidth={2.15} size={27} />
          <span className="mapEta">{eta(order.eta_seconds)}</span>
        </button>
      )}
      <div className="maptools">
        <button
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => setZoom(Math.min(2.4, zoom + 0.22))}
          disabled={zoom >= 2.4}
        >
          <Plus />
        </button>
        <button
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => setZoom(Math.max(0.72, zoom - 0.22))}
          disabled={zoom <= 0.72}
        >
          <Minus />
        </button>
        <button title="Recenter route" aria-label="Recenter route" onClick={reset}>
          <LocateFixed />
        </button>
      </div>
      <div className="maplabel">
        <span className={'dot ' + (live ? 'green' : '')} />
        {live ? 'Live map' : terminal(order) ? 'Route map' : 'Connecting'}
      </div>
      <button
        className="layers"
        aria-label={others ? 'Hide other riders' : 'Show other riders'}
        aria-pressed={others}
        title={others ? 'Hide other riders' : 'Show other riders'}
        onClick={() => setOthers(!others)}
      >
        <Layers size={18} />
        {others && <Check size={11} />}
      </button>
      {children}
    </div>
  );
}
