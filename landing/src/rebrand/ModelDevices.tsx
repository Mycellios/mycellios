const node = "var(--brand-node)";
const gold = "var(--brand-land)";
const ivory = "var(--brand-ivory)";
const bg = "var(--brand-night)";
const card = "#0d1512";
const line = "#344c41";
const metal = "#93a89f";
const rim = "#53695f";

const routes = {
  ask: "M300 145H239Q215 145 215 169V560",
  transfer: "M410 650H600",
  return: "M600 740H410",
  answer: "M260 560V340Q260 320 280 320H300",
};

function Cables() {
  return <g data-cables="" fill="none" strokeLinecap="round">
    {Object.entries(routes).map(([name, d]) => <g key={name}>
      <path d={d} stroke={gold} strokeOpacity=".1" strokeWidth="11"/>
      <path d={d} data-wire={name} stroke={gold} strokeWidth="3"/>
      <path d={d} data-pulse={name} stroke={node} strokeWidth="16" pathLength="100" strokeDasharray="0.01 200" opacity="0"/>
    </g>)}
  </g>;
}

function Socket({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="10" fill={bg} stroke={gold} strokeWidth="2.5"/>
    <circle r="5" fill={node}/>
  </g>;
}

function Peers() {
  return <g data-peers="" fill="none" stroke={metal} strokeWidth="2">
    <path opacity=".27" strokeDasharray="6 10"
      d="M90 325L300 211M90 325L120 560M90 325L676 535M700 170L905 325L885 506M905 325L398 560M905 325L608 548M90 325L180 502L364 560M700 100L805 115L905 325"/>
    <g fill={rim} stroke="none">
      <circle cx="180" cy="502" r="5"/><circle cx="805" cy="115" r="5"/>
    </g>
    <g opacity=".54" fill={bg} strokeWidth="3">
      <rect x="29" y="281" width="122" height="79" rx="7"/>
      <path d="M29 360H151L166 371H14Z" fill={line}/>
      <path d="M40 347V292H139V347Z" stroke={rim}/>
      <rect x="836" y="270" width="138" height="91" rx="8"/>
      <path d="M836 345H974M895 361L891 380H919L915 361M872 380H938"/>
      <circle cx="905" cy="353" r="2"/>
    </g>
  </g>;
}

function Phone() {
  return <g data-phone="" fontSize="42" fontWeight="500" letterSpacing="-1">
    <path d="M297 196V241M297 254V278M703 152V227" stroke={metal} strokeWidth="6" strokeLinecap="round"/>
    <rect x="300" y="20" width="400" height="455" rx="53" fill={line} stroke={metal} strokeWidth="3"/>
    <rect x="309" y="29" width="382" height="437" rx="45" fill={bg} stroke={rim} strokeWidth="2"/>
    <rect x="456" y="43" width="88" height="18" rx="9" fill={line}/>
    <circle cx="532" cy="52" r="5" fill={bg}/>
    <circle cx="533" cy="51" r="2" fill={rim}/>
    <path d="M448 448H552" stroke={metal} strokeWidth="5" strokeLinecap="round"/>
    <path d="M358 80H647Q675 80 675 108V210H358Q330 210 330 182V108Q330 80 358 80Z" fill={ivory}/>
    <text x="351" y="134" fill={bg} fontWeight="550">Why do leaves <tspan x="351" y="181">change color?</tspan></text>
    <g data-reply="">
      <path d="M353 232H642Q670 232 670 260V382Q670 410 642 410H325V260Q325 232 353 232Z"
        fill={card} stroke={gold} strokeWidth="2"/>
      <g data-thinking="" opacity="0" fill={node}>
        {[466, 497, 528].map(x => <circle key={x} cx={x} cy="321" r="8"/>)}
      </g>
      <text x="345" y="285" fill={node}>
        <tspan data-word="">As </tspan><tspan data-word="">chlorophyll </tspan>
        <tspan data-word="" x="345" y="332">fades, </tspan><tspan data-word="">other </tspan>
        <tspan data-word="" x="345" y="379">colors </tspan><tspan data-word="">appear.</tspan>
      </text>
    </g>
    <Socket x={300} y={145}/><Socket x={300} y={320}/>
  </g>;
}

const diamond = "M0 -88.5L216 0L0 88.5L-216 0Z";
const ticks = Array.from({ length: 9 }, (_, i) => i - 4);
const blades = Array.from({ length: 14 }, (_, i) => 39 - i * 6);
const project = (u: number, v: number) => `${27 * (u - v)} ${(88.5 / 8) * (u + v)}`;
const grid = ticks.map(i =>
  `M${project(i, -4)}L${project(i, 4)}M${project(-4, i)}L${project(4, i)}`
).join("");

function Lattice() {
  return <g transform="translate(0 -39)">
    <path d={grid} fill="none" stroke={metal} strokeOpacity=".65" strokeWidth="1.6"/>
    <path d="M-162 0L-108 -22.125L-54 0L27 -33.1875L135 11.0625L162 0M-54 0L27 33.1875L81 11.0625L54 0L81 -11.0625"
      fill="none" stroke={gold} strokeWidth="4"/>
    {ticks.map(u => ticks.map(v => {
      const lit = Math.abs(u + v) <= 4 - Math.abs(Math.abs(u - v) - 6) || (u === 0 && v === 0);
      return <circle key={`${u}:${v}`} cx={27 * (u - v)} cy={(88.5 / 8) * (u + v)}
        r={lit ? 4.5 : 2.6} fill={lit ? node : metal}/>;
    }))}
  </g>;
}

// Keep placement separate from the animated transform in model coordinates.
function Stack({ placement }: { placement: string }) {
  return <g transform={placement}>
    <g data-stack="">
      {blades.map((y, i) => <path key={y} data-blade="" transform={`translate(0 ${y})`} d={diamond}
        fill={card} stroke={i === 13 ? node : gold} strokeWidth={i === 13 ? 3 : 2}
        strokeOpacity={i === 13 ? 1 : .45 + i * .035}/>)}
      <Lattice/>
    </g>
  </g>;
}

function Caption({ x, title, layers }: { x: number; title: string; layers: string }) {
  return <text x={x} y="905" textAnchor="middle" fill={ivory} fontSize="42" fontWeight="550">
    {title}<tspan x={x} y="950" fontSize="40" fontFamily="ui-monospace, monospace" fill={node}>{layers}</tspan>
  </text>;
}

function Laptop() {
  return <g data-device="">
    <rect x="90" y="560" width="320" height="230" rx="17" fill={line} stroke={metal} strokeWidth="3"/>
    <rect x="100" y="573" width="300" height="204" rx="9" fill={bg} stroke={rim} strokeWidth="2"/>
    <circle cx="250" cy="566.5" r="3" fill={metal}/>
    <path d="M116 612V590H138M362 590H384V612M116 738V760H138M362 760H384V738" stroke={rim} strokeWidth="2" fill="none"/>
    <path d="M90 790H410L460 834V838Q456 850 440 850H60Q44 850 40 838V834Z" fill={line} stroke={metal} strokeWidth="3"/>
    <path d="M40 834H460M105 791H395" stroke={metal} strokeWidth="2"/>
    <path d="M109 797H391L411 815H89Z" fill={bg} stroke={rim}/>
    {[0, 1, 2].map(i => <path key={i} d={`M${109 - i * 6} ${800 + i * 6}h${282 + i * 12}`}
      stroke={rim} strokeWidth="3" strokeDasharray="15 4"/>)}
    <path d="M207 819H293L300 830H200ZM203 834H297L290 841H210Z" fill={bg} stroke={rim}/>
    <path d="M395 842H412" stroke={node} strokeWidth="3"/>
    <Socket x={215} y={560}/><Socket x={260} y={560}/>
    <Socket x={410} y={650}/><Socket x={410} y={740}/>
    <Caption x={250} title="Laptop · GPU" layers="Layers 0–13"/>
  </g>;
}

function Tower() {
  return <g data-device="">
    <path d="M615 837V850H652V837M779 837V850H816V837" fill={rim}/>
    <path d="M600 540L670 495H900L830 540Z" fill={line} stroke={metal} strokeWidth="3"/>
    <path d="M830 540L900 495V795L830 840Z" fill={card} stroke={metal} strokeWidth="3"/>
    <path d="M663 529L699 506H846L810 529Z" fill={bg} stroke={rim}/>
    <path d="M681 523H817M690 517H826M699 511H835" stroke={rim} strokeWidth="3" strokeDasharray="4 5"/>
    <g transform="translate(865 536) skewY(-32)">
      <circle cy="20" r="13" fill={line} stroke={gold} strokeWidth="2"/>
      <circle cy="20" r="6" fill={node}/>
      <path d="M-12 50H12M-12 61H12" stroke={metal} strokeWidth="5"/>
      {[-16,-8,0,8,16].map(x => <path key={x} d={`M${x} 83V267`} stroke={rim} strokeDasharray="4 5" strokeWidth="4"/>)}
    </g>
    <rect x="600" y="540" width="230" height="300" rx="4" fill={line} stroke={metal} strokeWidth="3"/>
    <rect x="609" y="550" width="212" height="280" rx="4" fill={bg} stroke={rim} strokeWidth="2"/>
    <path d="M610 586H820M610 794H820" stroke={line} strokeWidth="3"/>
    <path d="M643 568H787M643 812H787" stroke={rim} strokeWidth="12" strokeDasharray="3 6"/>
    {[626,804].map(x => [568,812].map(y => <circle key={`${x}:${y}`} cx={x} cy={y} r="4" fill={metal}/>))}
    <path d="M625 644V621H664L682 603H749L767 621H805V644M625 736V759H664L682 777H749L767 759H805V736"
      fill="none" stroke={line} strokeWidth="2"/>
    <Socket x={600} y={650}/><Socket x={600} y={740}/>
    <Caption x={750} title="PC · CPU" layers="Layers 14–27"/>
  </g>;
}

export default function ModelDevices() {
  return <svg width="100%" viewBox="0 0 1000 1000" aria-hidden="true" strokeLinejoin="round">
    <Peers/>
    <Cables/>
    <Phone/>
    <Laptop/>
    <Tower/>
    <Stack placement="translate(250 675) scale(.58)"/>
    <Stack placement="translate(715 690) scale(.46)"/>
  </svg>;
}
