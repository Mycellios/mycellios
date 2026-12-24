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
