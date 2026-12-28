import { useTranslation } from 'react-i18next';

type Slice = {
  id: string;
  label: string;
  amount: string;
  share: number;
  color: string;
};

// White labels need contrast on the ring in both themes. Avoid repeating
// the first swatches for wallets with many custom categories.
const colors = [
  '#168369', '#b55d1f', '#406fc7', '#7854c6', '#c2406e', '#627b24',
  '#067994', '#b9473d', '#5861b3', '#926b0a', '#976090', '#51687d',
];

export function ringColor(index: number) {
  return colors[index] ?? `hsl(${index * 137.5 % 360} 58% 32%)`;
}

export function shareText(share: number) {
  if (share > 0 && share < 0.01) return '<1%';
  if (share > 0.99 && share < 1) return '>99%';
  return Math.round(share * 100) + '%';
}

// Fractions of one revolution, clockwise from twelve o'clock.
function point(radius: number, turn: number) {
  const angle = 2 * Math.PI * turn;
  return [128 + radius * Math.sin(angle), 128 - radius * Math.cos(angle)];
}

function sector(start: number, share: number, outer: number) {
  // Narrow the gap for very small slices so they are not erased by a border.
  const gap = Math.min(0.0016, share / 8);
  const from = start + gap;
  const to = start + share - gap;
  const large = to - from > 0.5 ? 1 : 0;
  return `M${point(outer, from)} A${outer} ${outer} 0 ${large} 1 ${point(outer, to)}
    L${point(74, to)} A74 74 0 ${large} 0 ${point(74, from)} Z`;
}

export function SpendingRing({ slices, spheres, selectedId, onSelect }: {
  slices: Slice[]; spheres: boolean; selectedId?: string; onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const items = slices.filter(item => item.share > 0);
  if (!items.length) return null;
  const selected = items.find(item => item.id === selectedId);
  let start = 0;
  return <div className="report-ring">
    <svg viewBox="0 0 256 256" role="group" aria-label={t(spheres ? 'appleReport.sphereShares' : 'appleReport.categoryShares')}>
      {items.map(item => {
        const from = start;
        start += item.share;
        const [x, y] = point(98, from + item.share / 2);
        const active = selected === item;
        const pct = shareText(item.share);
        return <g key={item.id} role="button" tabIndex={0} aria-pressed={active}
          aria-label={`${item.label}, ${pct}, ${item.amount}`}
          onClick={() => onSelect(item.id)}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              if (!event.repeat) onSelect(item.id);
            }
          }}>
          {items.length === 1
            ? <circle cx="128" cy="128" r="98" stroke={item.color} strokeWidth={active ? 55 : 48} fill="none" />
            : <path d={sector(from, item.share, active ? 126 : 122)} fill={item.color} />}
          {/* Below 5% the arc is too narrow. The full legend remains tappable. */}
          {item.share >= 0.05 && <text x={x} y={y} dy=".35em" textAnchor="middle" aria-hidden="true"
            fontSize={item.share < 0.065 ? 13 : 15}>{pct}</text>}
        </g>;
      })}
    </svg>
    <div className="report-ring-center" aria-live="polite" aria-atomic="true">
      {selected ? <>
        <span>{selected.label}</span>
        <strong>{shareText(selected.share)}</strong>
        <span>{selected.amount}</span>
      </> : <>
        <strong>{items.length}</strong>
        <span>{t(spheres ? 'appleReport.sphereCount' : 'appleReport.categoryCount', { count: items.length })}</span>
      </>}
    </div>
  </div>;
}
