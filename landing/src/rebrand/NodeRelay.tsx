import type { CSSProperties } from "react";
import "./node-relay.css";

export default function NodeRelay({ leg, fraction }: { leg: number; fraction: number }) {
  const traveling = leg === 1 || leg === 2;
  const position = traveling ? (leg - 1 + fraction) / 2 : leg === 3 ? 1 : 0;
  const strength = leg < 0 ? 0 : leg === 0 ? fraction : leg === 3 ? 1 - fraction : 1;
  const arrival = Math.max(0, 4 * fraction - 3);
  const pulse = leg >= 0 && leg < 3 ? Math.sin(Math.PI * arrival) : 0;

  return (
    <div className="node-relay" aria-hidden="true">
      {[0, 1, 2].map(index => (
        <span key={index} className="relay-stop" data-reached={leg > index || (leg === index && fraction === 1)}
          style={{ "--at": index * 50 + "%" } as CSSProperties}>
          {index === leg && <i style={{ opacity: pulse, transform: `scale(${1 + arrival})` }} />}
        </span>
      ))}
      {[25, 75].map(at => (
        <span key={at} className="relay-arrow" style={{ "--at": at + "%" } as CSSProperties} />
      ))}
      <span className="relay-packet" style={{
        "--at": position * 100 + "%",
        "--wake": traveling ? Math.min(1, fraction * 6, (1 - fraction) * 6) : 0,
        opacity: strength,
      } as CSSProperties} />
    </div>
  );
}
