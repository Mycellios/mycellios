import { MicoAvatar } from "./AgentHeroDemo";

export default function DayDial({ time }: { time: string }) {
  return <div className="day-dial" aria-hidden="true">
    <span className="day-hour">{time}</span>
    <svg viewBox="-500 -80 1000 160" preserveAspectRatio="none" fill="none" stroke="currentColor">
      {Array.from({ length: 121 }, (_, i) => {
        const angle = Math.PI * i / 120;
        const x = -490 * Math.cos(angle);
        const y = 146 * Math.sin(angle) - 76;
        const length = i % 10 === 0 ? 1 : .4;
        return <line key={i} x1={x} y1={y} x2={x * (1 - .05 * length)} y2={y - 15 * length * Math.sin(angle)}
          opacity={length} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
    <MicoAvatar className="day-shadow" />
    <MicoAvatar />
  </div>;
}

export function ModelArtifact({ index }: { index: number }) {
  return <svg className="choice-art" viewBox="0 0 240 160" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden="true">
    {index === 0 ? <g transform="rotate(-28 120 80)">
      {[6, 4, 2, 0].map(offset => <path key={offset} transform={`translate(0 ${offset})`}
        opacity={offset ? .55 : 1} fill="#101913" fillRule="evenodd"
        d="M101 69H217L225 77 216 86H206L200 80 192 88H182L174 80 166 88H148L141 84H101A40 40 0 1 1 101 69ZM45 65a12 12 0 1 0 .01 0Z" />)}
      <circle cx="45" cy="77" r="15" />
      <path d="M97 69a36 36 0 1 0 0 15M106 74H215M106 77H215M110 65v23m4-23v23" />
      {Array.from({ length: 12 }, (_, i) => <path key={i} opacity=".55" d={`M${66+i*2} 51l9 51`} />)}
    </g> : index === 1 ? <g transform="translate(0 3)">
      <rect x="37" y="15" width="166" height="102" rx="6" />
      <rect x="41" y="20" width="158" height="92" rx="2" />
      <path d="M37 117 10 135Q11 141 21 141H219Q229 141 230 135L203 117ZM10 135H230M94 135l3-6h46l3 6" />
      {[120, 123, 126].map((y, i) => <path key={y} d={`M${45-i*4} ${y}H${195+i*4}`} strokeWidth="1.6" strokeDasharray="9 2" />)}
      {Array.from({ length: 16 }, (_, i) => <path key={i} opacity=".68"
        d={`M42 ${93-i*2}C98 ${92-i*5} 122 ${5+i*7} 198 ${46+i*3}`} />)}
    </g> : <g transform="translate(120 80) rotate(22)">
      <circle r="68" />
      {Array.from({ length: 7 }, (_, i) => <ellipse key={i} rx={68*Math.sin(i*Math.PI/14)} ry="68" opacity=".65" />)}
      {Array.from({ length: 13 }, (_, i) => {
        const a = (i-6)*Math.PI/14;
        return <ellipse key={i} cy={66*Math.sin(a)} rx={68*Math.cos(a)} ry={14*Math.cos(a)} opacity=".58" />;
      })}
      <path d="M-55 21Q-41-53 29-42T51 36Q-14 60-55 21Z" strokeWidth="1.6" />
      {[[-55,21],[29,-42],[51,36]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="4" fill="currentColor" />)}
    </g>}
  </svg>;
}
