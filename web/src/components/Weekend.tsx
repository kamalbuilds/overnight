import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

// Friday 17:00 to Monday 20:00, Paris time, in hours from the start
const FIRST_HOUR = 17;
const LENGTH = 75;
const EXECUTES = 71; // Monday 16:00, when the fund starts to execute
const REST = 31; // Saturday, midnight
const DAYS = ['Friday', 'Saturday', 'Sunday', 'Monday'];

type Rgb = [number, number, number];
type Bands = [Rgb, Rgb, Rgb];
const NIGHT: Bands = [[8, 18, 48], [13, 29, 72], [22, 45, 98]];
const DAWN: Bands = [[38, 72, 143], [86, 118, 176], [240, 168, 132]];
const DAY: Bands = [[27, 90, 184], [48, 118, 208], [136, 184, 236]];
const DUSK: Bands = [[34, 46, 108], [84, 66, 118], [232, 126, 84]];
// late December in Paris: up near 8:45, down near 17:00
const SKY: [number, Bands][] = [[0, NIGHT], [7.4, NIGHT], [8.8, DAWN], [10.4, DAY], [15.2, DAY], [17, DUSK], [18.8, NIGHT], [24.1, NIGHT]];

const css = (c: Rgb) => `rgb(${c.map(Math.round).join(' ')})`;
const mix = (a: Rgb, b: Rgb, t: number) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, t))) as Rgb;

function skyAt(hour: number) {
  const i = SKY.findIndex(([h]) => h > hour);
  const [from, a] = SKY[i - 1];
  const [to, b] = SKY[i];
  return a.map((c, k) => mix(c, b[k], (hour - from) / (to - from))) as Bands;
}

const chance = (n: number) => (((Math.sin(n * 127.1) * 43758.5453) % 1) + 1) % 1;
/** Rooms above the shops light up after sunset and go dark one by one towards midnight. */
function lit(seed: number, hour: number) {
  const evening = hour >= 16.6 + seed * 1.6 && hour <= 21 + seed * 4.5;
  return seed < 0.8 && (evening || hour < seed * 4.5 - 3 || (hour >= 6.6 + seed * 1.8 && hour < 8.9));
}

const phone = matchMedia('(max-width: 640px)');
const usePhone = () =>
  useSyncExternalStore(
    (l) => {
      phone.addEventListener('change', l);
      return () => phone.removeEventListener('change', l);
    },
    () => phone.matches,
  );

const TOP = 552;
const STREET = 764;
/** Offices behind the shops: x, y, windows across, windows down. */
const BLOCKS = [[790, 396, 4, 3], [986, 444, 3, 2], [1138, 348, 5, 4]];

/** One façade with two shopfronts: the fund's counter with its shutter down, and the desk with its light on. */
function Facade({ t, cash }: { t: number; cash: string }) {
  const small = usePhone();
  const hour = (FIRST_HOUR + t) % 24;
  const [high, middle, low] = skyAt(hour);
  const dark = 1 - (low[2] - 98) / 110;
  const wall = mix([64, 92, 146], [11, 23, 56], dark);
  const trim = mix([88, 118, 172], [19, 36, 82], dark);
  const pane = mix([128, 162, 210], [7, 15, 40], dark);
  const up = hour > 8.7 && hour < 17.2;
  const across = up ? (hour - 8.7) / 8.5 : ((hour + 24 - 17.2) % 24) / 15.5;
  const left = small ? 480 : 60;
  const right = small ? 960 : 1380;
  // to the right of the words, below the bar
  const sky = small
    ? { x: 800 + across * 110, y: 500 - Math.sin(across * Math.PI) * 60 }
    : { x: 1180 + across * 190, y: 470 - Math.sin(across * Math.PI) * 270 };
  const shop = small ? 218 : 520;
  const fund = left + 14;
  const desk = right - shop - 14;
  const open = Math.min(1, Math.max(0, (t - EXECUTES + 0.75) / 0.75));
  const middleX = (fund + shop + desk) / 2;
  const angle = (turn: number) => `rotate(${turn * 360} ${middleX} 600)`;
  const bottom = STREET - 8;
  const height = bottom - 636;
  return (
    <svg className="facade" viewBox="0 0 1440 800" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <rect y="-1200" width="1440" height="1460" fill={css(high)} />
      <rect y="260" width="1440" height="130" fill={css(middle)} />
      <rect y="390" width="1440" height="410" fill={css(low)} />
      <circle cx={sky.x} cy={sky.y} r={up ? 52 : 34} fill={up ? '#ffe7a3' : '#e9eefb'} />
      {!small &&
        BLOCKS.map(([x, y, columns, rows]) => (
          <g key={x}>
            <rect x={x} y={y} width={columns * 44 + 20} height={TOP - y} fill={css(trim)} />
            {Array.from({ length: columns * rows }, (_, i) => (
              <rect
                key={i}
                x={x + 21 + (i % columns) * 44}
                y={y + 22 + Math.floor(i / columns) * 48}
                width="22"
                height="30"
                fill={lit(chance(i + x), hour) ? '#ffcf5c' : css(pane)}
              />
            ))}
          </g>
        ))}
      <rect x={left - 10} y={TOP - 14} width={right - left + 20} height="16" fill={css(trim)} />
      <rect x={left} y={TOP} width={right - left} height={STREET - TOP} fill={css(wall)} />

      <text x={fund} y="622" className="sign" fill="#fff">
        {small ? 'Fund' : 'Fund redemptions'}
      </text>
      <rect x={fund} y="636" width={shop} height={height} fill={open ? '#ffcf5c' : css(pane)} />
      <g style={{ transform: `scaleY(${1 - open})`, transformOrigin: '0 636px' }}>
        <rect x={fund} y="636" width={shop} height={height} fill={css(trim)} />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <rect key={i} x={fund} y={648 + i * 14} width={shop} height="2" fill={css(wall)} />
        ))}
      </g>
      {open < 1 && (
        <>
          <rect x={fund + shop / 2 - (small ? 86 : 138)} y="668" width={small ? 172 : 276} height="58" fill="#f4f7fb" />
          <text x={fund + shop / 2} y={small ? 692 : 704} className={small ? 'notice small' : 'notice'} fill="#0b1738">
            {small ? 'Orders executed' : 'Orders executed Monday'}
          </text>
          {small && (
            <text x={fund + shop / 2} y="714" className="notice small" fill="#0b1738">
              Monday evening
            </text>
          )}
        </>
      )}

      <text x={desk} y="622" className="sign" fill="#fff">
        Overnight
      </text>
      <rect x={desk} y="636" width={shop} height={height} fill="#ffcf5c" />
      <text x={desk + shop / 2} y={small ? 698 : 706} className={small ? 'till small' : 'till'} fill="#0b1738">
        {cash} USDC
      </text>
      <text x={desk + shop / 2} y={small ? 722 : 738} className={small ? 'notice small' : 'notice'} fill="#0b1738">
        in your wallet
      </text>

      {!small && (
        <g stroke="#0b1738" strokeLinecap="round">
          <circle cx={middleX} cy="600" r="36" fill="#f4f7fb" stroke="none" />
          <line x1={middleX} y1="600" x2={middleX} y2="578" strokeWidth="5" transform={angle(hour / 12)} />
          <line x1={middleX} y1="600" x2={middleX} y2="568" strokeWidth="3" transform={angle(hour % 1)} />
        </g>
      )}
      <rect y={STREET} width="1440" height="36" fill="#060e26" />
      <path d={`M${desk} ${STREET}H${desk + shop}L${desk + shop + 50} 800H${desk - 50}Z`} fill="#ffcf5c" opacity=".3" />
    </svg>
  );
}

const clock = (t: number) => {
  const total = Math.round((FIRST_HOUR + t) * 4) * 15;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[Math.floor(total / 1440)]} ${two(Math.floor((total % 1440) / 60))}:${two(total % 60)}`;
};

/** The weekend, in the visitor's hand. `children` stands in the sky, `cost` is the price of the cash after so many hours. */
export function Weekend({ children, cash, cost }: { children: React.ReactNode; cash: string; cost: (hours: number) => string }) {
  const [t, setT] = useState(REST);
  const touched = useRef(false);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      start ||= now;
      if (touched.current) return;
      const p = Math.min(1, (now - start) / 2600);
      setT(REST * (1 - (1 - p) ** 3));
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  const wait = Math.ceil(EXECUTES - t);
  return (
    <section className="weekend" aria-label="A weekend, with the fund and with the desk">
      <div className="weekend-sky">
        <Facade t={t} cash={cash} />
        <div className="weekend-copy wrap">{children}</div>
      </div>
      <div className="weekend-time">
        <div className="wrap">
          <div className="weekend-read">
            <label htmlFor="hour">{clock(t)}</label>
            <p>
              <span>The fund</span> {wait > 0 ? `${wait} hours to wait` : 'executing now'}
            </p>
            <p>
              <span>The desk</span> paid Friday, {cost(t)} USDC so far
            </p>
          </div>
          <input
            id="hour"
            type="range"
            min="0"
            max={LENGTH}
            step="0.25"
            value={t}
            aria-valuetext={`${clock(t)}, Paris time`}
            onChange={(e) => {
              touched.current = true;
              setT(Number(e.target.value));
            }}
          />
          <ol className="weekend-days" aria-hidden="true">
            {DAYS.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
