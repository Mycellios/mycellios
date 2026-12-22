const node = "var(--brand-node)";
const gold = "var(--brand-land)";
const ivory = "var(--brand-ivory)";
const line = "var(--home-line)";
const card = "var(--home-card)";
const bg = "var(--home-bg)";
const metal = "color-mix(in srgb, var(--brand-ivory) 46%, var(--home-line))";

const wideRoutes = {
  ask: "M220 197H266Q280 197 280 211V231Q280 245 294 245H340",
  transfer: "M700 245H751Q765 245 765 259V264Q765 278 779 278H830",
  return: "M995 396V458Q995 476 977 476H615Q597 476 597 458V396",
  answer: "M443 396V458Q443 476 425 476H282Q264 476 264 458V345Q264 327 246 327H220",
};
const tallRoutes = {
  ask: "M270 89H316Q334 89 334 107V378Q334 396 316 396H295.2",
  transfer: "M229.28 492.64H316Q334 492.64 334 510V650Q334 668 316 668H295.5",
  return: "M64.5 702H44Q26 702 26 684V510Q26 492.64 44 492.64H130.72",
  answer: "M64.8 396H44Q26 396 26 378V185Q26 167 44 167H90",
};

function Cable({ name, d }: { name: string; d: string }) {
  return <g fill="none" strokeLinecap="round">
    <path d={d} stroke={gold} strokeOpacity=".1" strokeWidth="8"/>
    <path d={d} data-wire={name} stroke={gold} strokeWidth="2"/>
    <path d={d} data-pulse={name} stroke={node} strokeWidth="13" pathLength="100" strokeDasharray="0.01 200" opacity="0"/>
  </g>;
}

function Socket({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="9" fill={bg} stroke={gold} strokeWidth="1.5"/>
    <circle r="4.5" fill={node}/>
  </g>;
}

function Phone({ compact }: { compact: boolean }) {
  const h = compact ? 238 : 360;
  const question = compact ? 44 : 74;
  const reply = compact ? 116 : 190;
  return <g transform={compact ? "translate(90 8)" : "translate(40 90)"}>
    <rect width="180" height={h} rx="29" fill={card} stroke={metal} strokeWidth="2"/>
    <rect x="6" y="6" width="168" height={h - 12} rx="24" fill={bg} stroke={line}/>
    <rect x="66" y="13" width="48" height="11" rx="6" fill={line}/>
    <circle cx="105" cy="18.5" r="3" fill={bg}/>
    <path d={`M64 ${h - 15}h52`} stroke={metal} strokeWidth="3" strokeLinecap="round"/>
    <g transform={`translate(22 ${question})`}>
      <path d="M14 0H127Q141 0 141 14V58H14Q0 58 0 44V14Q0 0 14 0Z" fill={ivory}/>
      <text x="12" y="23" fill={bg} fontSize="15" fontWeight="550">Why do leaves <tspan x="12" dy="20">change color?</tspan></text>
    </g>
    <g transform={`translate(17 ${reply})`}>
      <path d="M14 0H135Q149 0 149 14V67Q149 81 135 81H0V14Q0 0 14 0Z" fill={card} stroke={gold}/>
      <g data-thinking="" opacity="0" fill={node}>
        {[61,75,89].map(x => <circle key={x} cx={x} cy="40" r="3.5"/>)}
      </g>
      <text x="11" y="24" fill={node} fontSize="15" fontWeight="500">
        <tspan data-word="">As </tspan><tspan data-word="">chlorophyll </tspan>
        <tspan data-word="" x="11" dy="20">fades, </tspan><tspan data-word="">other </tspan>
        <tspan data-word="" x="11" dy="20">colors </tspan><tspan data-word="">appear.</tspan>
      </text>
    </g>
    <Socket x={180} y={question + 33}/>
    <Socket x={compact ? 0 : 180} y={reply + (compact ? 43 : 47)}/>
  </g>;
}

// Each plate sits in its own local coordinate system so motion can target its outline.
function Stack({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`} strokeLinejoin="round">
    <g fill="none" stroke={line} strokeWidth="1.5">
      <path d="M-14 119V43L58 0H228M-14 130V146L15 146M207 146H235V125"/>
      <path d="M0 132H174L231 98M0 140H177L234 106" strokeDasharray="3 5"/>
    </g>
    {Array.from({ length: 14 }, (_, i) => <g key={i} transform={`translate(${i * 13} 0)`}>
      <path d="M0 36L60 0H64V99L4 135H0Z" fill={bg}/>
      <path data-blade="" d="M0 36L60 0H64V99L4 135H0ZM4 38L64 2M4 38V135M0 36L4 38"
        fill={gold} fillOpacity=".22" stroke={node} strokeWidth="1.6"/>
      <path d="M1 39V132" stroke={gold} strokeWidth="2"/>
      <path d="M8 47V59M8 64V66M8 109V122" stroke={gold} strokeWidth="1.6"/>
    </g>)}
    <g transform="translate(173 38) skewY(-31)" fill="none" stroke={gold}>
      <rect x="17" y="32" width="27" height="30" rx="2" fill={bg}/>
      <rect x="22" y="37" width="17" height="20" rx="1" fill={gold} fillOpacity=".5"/>
      <path d="M22 32V16L29 9M30 32V20H50M38 32V26H55M44 41H54V53H44M23 62V72L14 81M31 62V88M39 62V76H51M17 47H10V36"/>
      {[[29,9],[50,20],[55,26],[14,81],[31,88],[51,76],[10,36]].map(([cx,cy]) =>
        <circle key={cx} cx={cx} cy={cy} r="2" fill={node} stroke="none"/>)}
    </g>
  </g>;
}

function Laptop({ compact }: { compact: boolean }) {
  return <g transform={compact ? "translate(64.8 316) scale(.64)" : "translate(340 120)"}>
    <rect width="360" height="250" rx="16" fill={card} stroke={metal} strokeWidth="2"/>
    <rect x="10" y="12" width="340" height="226" rx="8" fill={bg} stroke={line}/>
    <circle cx="180" cy="6" r="2.5" fill={metal}/>
    <path d="M27 47V30H44M316 30H333V47M27 202V219H44M316 219H333V202" stroke={metal} fill="none"/>
    <Stack x={64} y={51}/>
    <path d="M0 250H360L390 266Q387 276 369 276H-9Q-27 276-30 266Z" fill={line} stroke={metal} strokeWidth="2"/>
    <path d="M-30 266H390M14 254H346M5 258H355" stroke={metal}/>
    <path d="M145 266L151 271H209L215 266" fill={bg}/>
    <Socket x={0} y={125}/><Socket x={360} y={125}/>
    <Socket x={103} y={276}/><Socket x={257} y={276}/>
  </g>;
}

function Tower({ compact }: { compact: boolean }) {
  return <g transform={compact ? "translate(64.5 580) scale(.7)" : "translate(830 110)"}>
    <path d="M18 286V294H53V286M277 286V294H312V286" fill={line} stroke={metal}/>
    <rect width="330" height="286" rx="12" fill={card} stroke={metal} strokeWidth="2"/>
    <rect x="12" y="12" width="265" height="262" rx="6" fill={bg} stroke={line} strokeWidth="2"/>
    <path d="M289 0V286M27 43H261M27 241H261" stroke={line} strokeWidth="2"/>
    {[25,264].map(x => [26,260].map(y => <circle key={`${x}-${y}`} cx={x} cy={y} r="3" fill={metal}/>))}
    <circle cx="309" cy="26" r="9" fill={bg} stroke={gold}/>
    <circle cx="309" cy="26" r="4" fill={node}/>
    <path d="M303 51H315M303 60H315" stroke={metal} strokeWidth="4" strokeLinecap="round"/>
    <path d="M301 81V267M309 81V267M317 81V267" stroke={metal} strokeWidth="3" strokeDasharray="3 6"/>
    <path d="M42 26H244M42 259H244" stroke={line} strokeWidth="7" strokeDasharray="2 5"/>
    <Stack x={28} y={70}/>
    {compact ? <><Socket x={330} y={126}/><Socket x={0} y={174}/></> :
      <><Socket x={0} y={168}/><Socket x={165} y={286}/></>}
  </g>;
}

function Caption({ x, y, title, layers, compact }: { x: number; y: number; title: string; layers: string; compact: boolean }) {
  return <text x={x} y={y} textAnchor="middle" fill={ivory} fontSize={compact ? 18 : 24} fontWeight="550">
    {title}<tspan x={x} dy={compact ? 19 : 26} fontSize={compact ? 13 : 16} fontFamily="ui-monospace, monospace" fill={node}>{layers}</tspan>
  </text>;
}

export default function ModelDevices({ compact }: { compact: boolean }) {
  return <svg width="100%" viewBox={compact ? "0 0 360 800" : "0 0 1200 520"} aria-hidden="true">
    {Object.entries(compact ? tallRoutes : wideRoutes).map(([name, d]) => <Cable key={name} name={name} d={d}/>)}
    <Phone compact={compact}/>
    <Caption compact={compact} x={compact ? 180 : 520} y={compact ? 278 : 52} title="Laptop · GPU" layers="Layers 0–13"/>
    <Laptop compact={compact}/>
    <Caption compact={compact} x={compact ? 180 : 995} y={compact ? 542 : 52} title="PC · CPU" layers="Layers 14–27"/>
    <Tower compact={compact}/>
  </svg>;
}
