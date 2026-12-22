import { MicoAvatar } from "./AgentHeroDemo";

function TrailStop({ slot }: { slot: number }) {
  return <svg className="day-stop" viewBox="0 0 180 150" stroke="#352e32" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
    <ellipse cx="90" cy="137" rx="83" ry="7" fill="#122e33" opacity=".25" stroke="none" />
    {slot === 0 ? <>
      <path fill="#ba7954" d="M74 70h17v68H74zM54 77h61v10H54z" />
      <path fill="#ec7655" d="M20 78V49q0-25 25-25h64q24 0 24 25v29Z" />
      <path fill="#58383a" d="M84 78V49a24.5 25 0 0 1 49 0v29Z" />
      <path fill="#fbaf79" d="M84 78h49l33 16H108Z" />
      <path fill="#fff2c7" d="M48 57V10h27v16H54v31z" />
      <circle cx="51" cy="58" r="6" fill="#ffce77" />
      {["translate(90 50) rotate(-19)", "translate(105 60) rotate(10)", "translate(126 103) rotate(21)"].map((position) =>
        <g key={position} transform={position}><rect width="43" height="28" rx="2" fill="#fff9de" /><path d="m1 2 20 15L42 2" fill="#ffdcaa" /></g>)}
    </> : slot === 1 ? <>
      <rect x="15" y="51" width="108" height="76" rx="7" fill="#42596c" />
      <path fill="#afdcdb" d="M23 60h92v59H23z" />
      <path fill="#f7e9c9" d="M4 127h132l-8 10H12Z" />
      <g transform="rotate(6 110 57)">
        <rect x="66" y="17" width="101" height="88" rx="6" fill="#fff7dd" />
        <path d="M66 36h101M75 27h1m7 0h1m7 0h1M82 52h49M82 65h69M82 77h59M82 89h37" fill="none" />
      </g>
      <path d="m127 119 6-17 32-33 10 10-33 33Z" fill="#ffb649" />
    </> : <>
      <path d="M2 134 59 33l62 10 56 82-74 13Z" fill="#f48850" />
      <path d="M2 134 59 33l44 105Z" fill="#ffcd68" />
      <path d="m23 134 34-68 22 70Z" fill="#fff3ac" />
      <path d="M48 22 60 35l9-17m40 39 34 51M7 119v19m165-26v23" fill="none" />
      <path d="M70 35Q108 89 159 48" fill="none" />
      {[87,106,126,145].map((x,i) => <circle key={x} cx={x} cy={[55,64,65,60][i]} r="5" fill="#fff5af" strokeWidth="1" />)}
    </>}
  </svg>;
}

export default function DayLandscape({ slot }: { slot: number }) {
  return <div className="day-landscape" aria-hidden="true">
    <div className="day-sun" />
    <svg viewBox="0 0 1440 420" preserveAspectRatio="none">
      <g fill="#fff9df" opacity={slot === 2 ? .14 : .86}>
        {[[-38,37,1],[392,72,.65],[873,19,.84],[1250,76,1.2]].map(([x,y,k]) =>
          <path key={x} transform={`translate(${x} ${y}) scale(${k})`} d="M0 43q10-21 38-16Q54-7 89 5q19 6 22 23 32-13 46 8 24-2 33 7Z" />)}
      </g>
      {slot === 2 && Array.from({length:44}, (_,i) =>
        <path key={i} transform={`translate(${(i*179)%1440} ${(i*43)%135}) scale(${.5+i%3*.4})`} fill="#fff8cc" d="M0-6 1-1 5 0 1 1 0 6-1 1-5 0-1-1Z" />)}
      <g className="day-peaks">
        <path fill="var(--far)" d="M-160 207 93 84l58 33 82-59 128 99 92-38 78 43 118-69 49 28 43-12 82 47 117-86 56 31 41-28 145 86 113-47 152 46 152-54v237H-160Z" />
        <path fill="#fff5df" opacity=".8" d="m165 107 68-49 71 55-45-16-12 9-18-23-25 25-6-11Zm708 12 67-49 56 31 41-28 67 40-58-14-14 14-12-8-26 17-50-28-12 12-9-4Z" />
      </g>
      <path className="day-hills" fill="var(--mid)" d="M-120 123Q40 124 267 224L423 151l53 9 38-10q160 20 277 85l177-75 82 14 142-76 102 47 95-10 216 75v180H-120Z" />
      <path fill="var(--near)" d="M0 148q171 95 392 77t350 14q201-85 429-28 156-11 269-87v256H0Z" />
      <g fill="var(--near)">
        {Array.from({length:85},(_,i) => <path key={i} transform={`translate(${i*17} ${250-38*Math.cos(i/9)}) scale(${.4+i%7*.09})`} d="M-18 0 0-79 18 0Z" />)}
      </g>
      <path fill="var(--grass)" d="M0 293Q197 237 370 271T714 268Q929 218 1120 269T1440 227V420H0Z" />
      <path d="M-30 296C170 401 358 253 554 311S853 339 989 312 1244 383 1470 269" stroke="#f6d49a" strokeWidth="37" fill="none" />
      <path d="M-30 296C170 401 358 253 554 311S853 339 989 312 1244 383 1470 269" stroke="#936141" strokeWidth="3" strokeDasharray="10 10" strokeLinecap="round" fill="none" />
      <path fill="var(--ground)" d="M0 326Q170 400 459 356T838 372Q1008 339 1222 369L1440 324V420H0Z" />
      {[[18,380,1.6],[96,359,1],[456,281,.64],[513,283,.43],[881,265,.56],[924,268,.84],[1334,352,1.08],[1422,364,1.7]].map(([x,y,k]) =>
        <g key={x} transform={`translate(${x} ${y}) scale(${k})`}>
          <path d="M0 0v-96" stroke="#593d35" strokeWidth="9" />
          <path fill="var(--pine)" d="M0-173-35-104l16-4-31 49 21-5-34 48 63-12 62 12-34-49 20 6-31-49 16 6Z" />
          <path fill="#fff4c4" opacity=".22" d="M0-173-35-104l16-4-31 49 21-5-34 48 51-23-18 1 24-40-16 4 19-41-9 4Z" />
        </g>)}
      {Array.from({length:38},(_,i) => <g key={i} transform={`translate(${i*39} ${365+i*23%41})`}>
        <path d="M-6-7 0 0l3-12m-3 12 10-7" stroke="#a2be84" strokeWidth="2" fill="none" />
        {i%3 === 0 && <circle cx="3" cy="-13" r="4" fill="#ffbf72" />}
      </g>)}
    </svg>
    <div className="day-hiker"><MicoAvatar /></div>
    <TrailStop key={slot} slot={slot} />
  </div>;
}
