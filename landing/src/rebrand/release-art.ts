import prints from "./release-prints.json";

// Original cut-paper silhouettes. Each path sits on a 100 × 100 artboard.
const subjects = [
  // Balloon
  "M41 72C-27 0 127 0 59 72ZM46 71Q12 8 50 18Q22 25 46 71M54 71Q88 8 50 18Q78 25 54 71M42 77H58L56 87H44Z",
  // Lighthouse
  "M26 96L39 37H61L74 96ZM40 52L37 66L64 53L61 41ZM34 36V31H66V36ZM39 30V16H61V30ZM44 27H56V19H44ZM33 14L50 2L67 14Z",
  // Sailing boat
  "M5 80H96L80 94H19ZM45 75V5L7 75ZM51 11L91 75H52Q67 48 51 11",
  // Observatory
  "M10 97V61H90V97ZM20 71V84H27V71ZM72 71V84H79V71ZM10 57A40 40 0 0 1 87 42L62 48L88 47L90 57ZM49 32L89 6L97 20L59 40Z",
  // Rocket
  "M38 70Q26 33 50 3Q74 33 62 70ZM42 38A8 8 0 1 0 58 38A8 8 0 1 0 42 38M31 48L20 60L17 86L35 70ZM69 48L80 60L83 86L65 70ZM43 76L50 98L57 76Z",
  // Windmill
  "M31 97L40 51H60L69 97ZM46 97V81H54V97ZM50 46L14 27L22 16L50 46L69 10L80 18L50 46L86 65L78 76L50 46L31 82L20 74Z",
  // Palm
  "M39 98Q57 63 46 36Q27 35 12 59Q10 32 41 30Q20 22 5 33Q15 10 43 25Q36 9 23 7Q48 1 50 25Q69 0 88 15Q61 20 56 29Q87 17 96 47Q74 32 56 36Q86 41 72 66Q68 43 51 37Q65 68 52 98Z",
  // Mountain cabin
  "M16 96V59L50 29L84 59V96ZM28 66V79H41V66ZM54 96H68V66H54ZM3 57L50 15L71 34V18H81V43L97 57L90 63L50 25L10 63Z",
  // Saturn
  "M19 48A31 31 0 0 1 79 35ZM21 62L81 48A31 31 0 0 1 21 62M2 62Q-4 53 18 48Q-25 72 92 38L81 35Q136 38 2 62Z",
  // Cactus
  "M42 98V69Q9 70 9 48V29A7 7 0 0 1 23 29V47Q23 56 42 56V13A8 8 0 0 1 58 13V45Q76 45 76 35V19A7 7 0 0 1 90 19V35Q90 60 58 59V98Z",
  // Pagoda
  "M50 3L55 17Q75 32 87 26Q86 34 65 36V44Q83 54 94 48Q91 58 69 59V69Q87 78 99 70Q95 82 73 83V98H27V83Q5 82 1 70Q13 78 31 69V59Q9 58 6 48Q17 54 35 44V36Q14 34 13 26Q25 32 45 17ZM45 36V44H55V36ZM45 59V69H55V59ZM44 98V84H56V98Z",
  // Whale tail
  "M43 96Q49 66 24 55Q7 48 4 20Q38 21 50 41Q61 20 95 19Q91 48 78 53Q54 62 60 96Z",
  // Castle
  "M11 97V38H29V62H41V26H59V62H71V38H89V97ZM42 97V82A8 8 0 0 1 58 82V97ZM5 35L20 11L35 35ZM65 35L80 11L95 35ZM35 24L50 0L65 24Z",
  // Parasol mushroom
  "M4 48C4 1 96 1 96 48Q76 54 57 53Q55 78 64 97H37Q48 68 43 53Q19 53 4 48M20 39Q35 15 50 19Q35 21 20 39M9 46Q50 40 91 46Q50 53 9 46",
  // Radio telescope
  "M14 22L82 62Q19 80 14 22M48 39L63 17L66 19L52 42ZM59 14A6 6 0 1 0 71 14A6 6 0 1 0 59 14M31 96L46 69H55L70 96Z",
  // Airship
  "M8 48C8 17 94 12 98 47C96 75 8 78 8 48M13 48Q50 33 94 48Q50 39 13 48M8 41L1 26L18 34ZM8 54L1 67L19 60ZM40 72H64L59 79H45Z",
];

const horizons = [
  "M0 89L45 48L66 67L119 17L190 85L248 52L320 99",
  "M0 32H42V49H54V81H92V92H232V70H249V35H293V20H320",
  "M0 65Q35 18 83 71T187 63T320 71",
  "M0 96V46H21V72H29V31H47V86H65V57H84V98H230V66H251V36H267V81H283V51H320",
  "M0 78Q64 10 114 87H93Q62 41 25 94L227 89Q277 5 320 67",
  "M0 42L48 57L78 101H202L256 30L283 57L320 11",
  "M0 74L14 29L27 65L45 12L63 70L78 42L93 85H231L252 31L267 76L291 21L320 80",
  "M0 32Q24 99 82 98T201 74T320 25",
  "M0 68L75 36L96 40L121 34L198 91L270 45L320 60",
  "M0 91Q0 18 57 27Q101 28 93 91H194Q230 17 278 38Q320 41 320 79",
  "M0 85L73 77L105 51L137 79L194 72L220 46L245 73L320 56",
  "M0 70H31V53H49V36H64V53H82V70H107V87H232V63H257V41H297V63H320",
  "M0 27L89 75L194 96L259 54L320 34",
  "M0 86Q38 48 85 86T173 86T261 86T320 86",
  "M0 90L40 27L60 68L83 40L111 93L228 84L252 21L279 63L291 38L320 91",
];

const inks = [
  ["#ffac79","#ffedac","#db5a51","#793c66","#271e42"],
  ["#6fcac1","#ffefb7","#26989a","#20546a","#102c3b"],
  ["#9791e1","#ffe4a2","#7263be","#583687","#241740"],
  ["#ffcf64","#fff5d7","#ef7544","#a33937","#421c35"],
  ["#e6e899","#fff8ce","#91b457","#2c795d","#0d3936"],
  ["#ffabbe","#fff0bd","#d45c80","#774781","#342053"],
  ["#6bbce4","#fff2cc","#388bbd","#394a89","#102441"],
] as const;

// Walk both coprime lists together. A complete cycle has 240 different pairs.
// Later cycles change the ink, orientation and terrain as well.
export function releaseArt(index: number) {
  const id = prints[index];
  if (id) return `/assets/landing/prints/${id}.webp`;

  // Keep future versions illustrated even if the reviewed print collection runs out.
  const subject = index % subjects.length;
  const horizon = index % horizons.length;
  const [sky, sun, far, near, dark] = inks[index % inks.length]!;
  const mirror = (index + Math.floor(index / (subjects.length * horizons.length))) % 2 ? "translate(320 0) scale(-1 1)" : "";
  const x = 80 + index * 37 % 72;
  const y = 43 + index * 17 % 26;
  const hills = Array.from({ length: 17 }, (_, i) =>
    (i ? "L" : "M") + i * 20 + " " + Math.round(101 + 10 * Math.sin(i * .58 + index) + 5 * Math.sin(i * 3 + index * .41))).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 150">
    <defs><pattern id="grain" width="3" height="3" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".65" fill="${dark}"/></pattern></defs>
    <rect width="320" height="150" fill="${sky}"/>
    <g transform="${mirror}">
      <circle cx="${x}" cy="${y}" r="36" fill="${sun}"/>
      <circle cx="${x}" cy="${y}" r="41" stroke="${sun}" fill="none"/>
      <path stroke="${sun}" stroke-width="2" d="M6 43h73m-56 5h92m123-12h75m-90 5h41M83 22h44"/>
      <path fill="${far}" d="${horizons[horizon]}V150H0Z"/>
      <path fill="${near}" d="${hills}V150H0Z"/>
      <path fill="${sun}" opacity=".6" d="M29 114h112l-48 3zm38 7h82l-55 3zm-34 8h81l-63 2z"/>
      <path fill="${dark}" d="M0 127Q38 124 90 141Q147 113 204 111T320 89V150H0Z"/>
      <path fill="${dark}" fill-rule="evenodd" transform="translate(145 18)" d="${subjects[subject]}"/>
      <path fill="none" stroke="${dark}" stroke-width="1.6" d="M31 31q6-3 10 2q3-6 9-5m-3-9q5-3 9 1q4-5 9-4"/>
    </g>
    <rect width="320" height="150" fill="url(#grain)" opacity=".24"/>
  </svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
