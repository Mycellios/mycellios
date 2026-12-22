const node = "var(--brand-node)";
const gold = "var(--brand-land)";
const ivory = "var(--brand-ivory)";
const bg = "var(--brand-night)";
const card = "#0d1512";
const line = "#344c41";
const metal = "#93a89f";
const rim = "#53695f";

const planes = [
  { y: 190, radius: 205, steps: 8 },
  { y: 450, radius: 310, steps: 10 },
  { y: 760, radius: 440, steps: 12 },
].map(({ y, radius, steps }, index) => {
  const step = radius / steps;
  const ticks = Array.from({ length: steps + 1 }, (_, i) => i);
  const project = (u: number, v: number) => ({
    cx: 500 + step * (u - v),
    cy: y + step * .41 * (u + v - steps),
  });
  const point = (u: number, v: number) => {
    const { cx, cy } = project(u, v);
    return `${cx} ${cy}`;
  };
  const grid = ticks.map(i =>
    `M${point(i, 0)}L${point(i, steps)}M${point(0, i)}L${point(steps, i)}`
  ).join("");
  return <g key={index} data-plane={index}>
    <path d={grid} fill="none" stroke={index === 2 ? gold : metal} strokeOpacity=".48" strokeWidth="1.6"/>
    {ticks.map(u => ticks.map(v => {
      const hub = (u * 7 + v * 13 + u * v) % 11 < 2;
      return <circle key={`${u}:${v}`} {...project(u, v)} r={hub ? 5.4 : 2.3}
        fill={hub || index !== 2 ? metal : gold} opacity={hub ? 1 : .73}/>;
    }))}
  </g>;
});

const routes = {
  ask: "M469 222V437.29L407 462.71L345 437.29V619.75",
  transfer: "M410 687L500 723.9L610 678.8",
  return: "M610 725L500 770.1L410 733.2",
  answer: "M376 632.46V475.42L438 500.84L531 462.71V198",
};

function Socket({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="10" fill={bg} stroke={gold} strokeWidth="2.5"/>
    <circle r="4" fill={node}/>
  </g>;
}

function Cables() {
  return <g data-cables="" fill="none" strokeLinecap="round">
    {Object.entries(routes).map(([name, d]) => <g key={name}>
      <path d={d} stroke={bg} strokeWidth="9"/>
      <path d={d} data-wire={name} stroke={gold} strokeWidth="3.5"/>
      <path d={d} data-pulse={name} stroke={node} strokeWidth="15" pathLength="100" strokeDasharray="0.01 200" opacity="0"/>
    </g>)}
    {([[469,222],[469,437.29],[407,462.71],[345,437.29],[345,619.75],
      [376,632.46],[376,475.42],[438,500.84],[531,462.71],[531,198],
      [410,687],[610,678.8],[610,725],[410,733.2]] as const).map(([x,y]) =>
      <Socket key={`${x}-${y}`} x={x} y={y}/>)}
  </g>;
}

function Phone() {
  return <g data-phone="" fontSize="37" fontWeight="500" letterSpacing="-.8">
    <g transform="matrix(1 .41 -1 .41 541 124)">
      <rect x="13" y="13" width="76" height="158" rx="15" fill={line} stroke={metal} strokeWidth="2"/>
      <rect width="76" height="158" rx="15" fill={rim} stroke={metal} strokeWidth="2"/>
      <rect x="4" y="4" width="68" height="150" rx="12" fill={bg}/>
      <rect x="27" y="9" width="22" height="5" rx="2.5" fill={rim}/>
      <path d="M23 148H53" stroke={metal} strokeWidth="2.5" strokeLinecap="round"/>
      <path d="M14 39H59V61H14ZM14 76H62V110H14Z" fill={line}/>
      <path d="M23 50H50M23 87H53M23 98H42" stroke={node} strokeWidth="3"/>
    </g>
    <path d="M90 29H374Q394 29 394 49V115L412 133H90Q70 133 70 113V49Q70 29 90 29Z" fill={ivory}/>
    <text x="95" y="73" fill={bg} fontWeight="550">Why do leaves <tspan x="95" y="111">change color?</tspan></text>
    <g data-reply="">
      <path d="M622 10H910Q930 10 930 30V132Q930 152 910 152H584L602 134V30Q602 10 622 10Z"
        fill={card} stroke={gold} strokeWidth="2"/>
      <g data-thinking="" opacity="0" fill={node}>
        {[737,766,795].map(x => <circle key={x} cx={x} cy="81" r="7"/>)}
      </g>
      <text x="626" y="51" fill={node}>
        <tspan data-word="">As </tspan><tspan data-word="">chlorophyll </tspan>
        <tspan data-word="" x="626" y="89">fades, </tspan><tspan data-word="">other </tspan>
        <tspan data-word="" x="626" y="127">colors </tspan><tspan data-word="">appear.</tspan>
      </text>
    </g>
  </g>;
}

export const stackAnchors = [{ x: 290, y: 679 }, { x: 715, y: 733 }] as const;
const blades = Array.from({ length: 14 }, (_, i) => 39 - i * 6);

function Stack({ x, y }: { x: number; y: number }) {
  return <g data-stack="" transform={`translate(${x} ${y}) scale(.38)`}>
    {blades.map((offset, i) => <path key={offset} data-blade="" transform={`translate(0 ${offset})`}
      d="M0 -88.56L216 0L0 88.56L-216 0Z" fill={card} stroke={i === 13 ? node : gold}
      strokeWidth={i === 13 ? 4 : 2.5} strokeOpacity={i === 13 ? 1 : .45 + i * .035}/>)}
    <g transform="translate(0 -39)">
      <path d="M-108 -44.28L108 44.28M-108 44.28L108 -44.28M-108 0L0 -44.28L108 0L0 44.28Z"
        fill="none" stroke={gold} strokeWidth="2"/>
      {[-108,0,108].map(x => <circle key={x} cx={x} r="8" fill={node}/>)}
    </g>
  </g>;
}

function Caption({ x, title, layers }: { x: number; title: string; layers: string }) {
  return <text x={x} y="919" textAnchor="middle" fill={node} fontSize="38" fontWeight="550">
    {title}<tspan x={x} y="962" fontSize="36" fontWeight="450" fill={ivory}>{layers}</tspan>
  </text>;
}

function Laptop() {
  return <g data-device="">
    <g stroke={metal} strokeWidth="2">
      <path d="M170 557L180 551Q185 548 191 551L412 642Q420 645 420 654V805L410 810Z" fill={rim}/>
      <g transform="matrix(1 .41 0 1 170 548)">
        <rect width="240" height="164" rx="9" fill={line}/>
        <rect x="8" y="11" width="224" height="144" rx="4" fill={bg} stroke={rim}/>
        <circle cx="120" cy="5.5" r="2" stroke="none" fill={metal}/>
      </g>
      <path d="M49 762L289 860L410 810V820L292 869Q287 871 281 868L54 775Q49 773 49 769Z" fill={line}/>
      <path d="M289 860V869L410 820V810Z" fill={card}/>
      <g transform="matrix(1 .41 -1 .41 170 712)">
        <rect width="240" height="121" rx="7" fill={rim}/>
        <rect x="14" y="10" width="212" height="65" rx="4" fill={card} stroke={line}/>
        {[18,31,44,57].map(y => <path key={y} d={`M20 ${y}h200`} stroke={rim} strokeWidth="8" strokeDasharray="12 4"/>)}
        <path d="M77 67H163" stroke={rim} strokeWidth="7"/>
        <rect x="84" y="81" width="72" height="33" rx="3" fill={line}/>
      </g>
      <path d="M343 843L360 836M368 833L381 828" strokeWidth="3" strokeLinecap="round"/>
    </g>
    <Caption x={256} title="Laptop · GPU" layers="Layers 0–13"/>
  </g>;
}

function Tower() {
  return <g data-device="">
    <g stroke={metal} strokeWidth="2">
      <path d="M610 606L713 564Q718 562 723 564L928 648L820 692Z" fill={rim}/>
      <path d="M610 606L820 692V860L610 774Z" fill={line}/>
      <path d="M820 692L928 648V811Q928 816 923 818L820 860Z" fill={card}/>
      <g transform="matrix(1 .41 0 1 610 606)">
        <rect x="8" y="9" width="194" height="150" rx="5" fill={bg} stroke={rim}/>
        {[16,194].map(x => [17,151].map(y => <circle key={`${x}:${y}`} cx={x} cy={y} r="2.4" fill={rim} stroke="none"/>))}
      </g>
      <g transform="matrix(1 -.41 0 1 820 692)">
        <rect x="7" y="7" width="94" height="154" rx="4" stroke={line} fill="none"/>
        <circle cx="54" cy="32" r="10" fill={line} stroke={gold}/>
        <circle cx="54" cy="32" r="4" fill={node} stroke="none"/>
        <path d="M32 58H49M59 58H76" strokeWidth="4" strokeLinecap="round"/>
        {Array.from({ length: 9 }, (_, i) => <path key={i} d={`M${22 + i * 8} 79v64`}
          stroke={rim} strokeWidth="3" strokeLinecap="round"/>)}
      </g>
      <path d="M662 606L717 583L875 648L820 671Z" fill={line} stroke="none"/>
      <path d="M691 606L831 663M702 601L842 658M713 596L853 653" stroke={bg} strokeWidth="4" strokeDasharray="3 5"/>
    </g>
    <Caption x={755} title="PC · CPU" layers="Layers 14–27"/>
  </g>;
}

export default function ModelDevices() {
  return <svg width="100%" viewBox="0 0 1000 1000" aria-hidden="true" strokeLinejoin="round">
    {planes}
    <Phone/>
    <Laptop/>
    <Tower/>
    <Cables/>
    {stackAnchors.map(anchor => <Stack key={anchor.x} {...anchor}/>)}
  </svg>;
}
