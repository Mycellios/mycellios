import { Button } from "../ui/primitives";
import NodeRelay from "./NodeRelay";
import EngineChat from "./EngineChat";
import SharedModel from "./SharedModel";
import { nodes, nodeParameters, parametersPerLayer, routeAt, totalParameters } from "./engine-route";

export default function EngineStage({ seconds, visible, prompt, reply, stage, onNext, onSend, onSeek }: {
  seconds: number; visible: boolean; prompt: string; reply: string; stage: number;
  onNext: () => void; onSend: () => void; onSeek: (time: number) => void;
}) {
  const { index: leg, node, layers, fraction } = routeAt(seconds);
  const handingOff = leg >= 0 && fraction < 1;
  const location = node ? (fraction < 1 ? "To " : "") + node.city
    : leg === 3 && fraction < 1 ? "To San Francisco" : "San Francisco";
  const activity = !node ? (leg < 0 ? "Your question" : fraction < 1 ? "Reply on its way" : "Reply received")
    : fraction === 1 ? `Running layer ${layers + 1}`
    : ["Question → Laptop", "Laptop → GPU", "GPU → Phone"][leg];
  const words = Math.floor(Math.max(0, (seconds - 26) / 3.6) * reply.split(" ").length);
  return <>
      <div className="model-pass">
        <div className="model-name"><strong>Qwen3-8B</strong> {totalParameters}B parameters</div>
        <div className="model-route">
          {nodes.map((device, i) => <div key={device.asset} data-active={leg === i}
            style={{flex: device.last - device.first + 1}}>
            <span>{i + 1} · {device.name}</span>
            <div className="device-meter" aria-hidden="true">
              {Array.from({length: device.last - device.first + 1}, (_, k) =>
                <i key={k} data-lit={layers >= device.first + k} data-working={i === leg && fraction === 1 && layers + 1 === device.first + k}/>)}
            </div>
          </div>)}
        </div>
        <div className="model-count"><strong>{layers} / 36 done</strong> ≈{parametersPerLayer}M per layer</div>
      </div>
      <EngineChat {...{ prompt, reply, words, stage, onNext, onSend }}/>
      <div className="journey-earth">
        <svg className="route-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[50, 23, 50, 77].map((y, i) => {
            const path = i === 0 ? "M0 50 H50" : `M50 50 C82 50 79 ${y} 100 ${y}`;
            const outgoing = i === 3 && leg === 3 && fraction < .5;
            const active = outgoing || (i === 0 ? seconds < 4 || leg === 3 : i === 1 && leg === 0 && fraction >= .5);
            const pulse = outgoing ? 1 - fraction * 2 : i !== 0 ? Math.max(0, 2 * fraction - 1)
              : leg === 3 ? Math.min(1, 2 - fraction * 2) : Math.max(0, seconds - 3);
            return <g key={i} opacity={active ? 1 : .25}>
              <path d={path} strokeWidth=".15"/>
              {active && <path d={path} pathLength="1" strokeLinecap="round" strokeWidth=".5" strokeDasharray=".045 1" strokeDashoffset={-pulse}/>}
            </g>;
          })}
        </svg>
        <SharedModel seconds={seconds} visible={visible}/>
        <div className="transfer-label">
          <strong>{activity}</strong>
          <div className="journey-location" data-stage={stage}>{location}</div>
        </div>
      </div>
      <div className="journey-nodes" data-has-active={!!node} role="group" aria-label="Explore model layers">
        <NodeRelay leg={leg} fraction={fraction}/>
        {nodes.map((device, i) => <Button key={device.asset} variant="ghost" className="journey-device"
          aria-pressed={i === leg} data-sending={handingOff && i === leg - 1} data-complete={layers >= device.last}
          onClick={() => onSeek(device.arrival + 2)}>
          <img className={i === 0 ? "journey-still" : undefined} alt="" src={`/assets/landing/engine-devices/node-${device.asset}.svg`}/>
          <span className="device-copy">
            <small>{i + 1} · {device.city}</small>
            <strong>{device.name}</strong>
            <span>Layers {device.first}–{device.last}</span>
            <span className="node-size" title={["Includes input embeddings", "Transformer layers only", "Includes the output head"][i]}>≈{nodeParameters(device)}B params</span>
          </span>
          {(i === leg || (handingOff && i === leg - 1)) &&
            <span className="node-state">{i !== leg ? "Sending" : handingOff ? "Receiving" : "Computing"}</span>}
        </Button>)}
      </div>
  </>;
}
