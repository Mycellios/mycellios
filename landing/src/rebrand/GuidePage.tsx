import { useInitialAnchor } from "./useInitialAnchor";
import { useState } from "react";
import { ArrowLeft, ArrowUpRight, ArrowRight, Check, Copy, Globe } from "lucide-react";
import { GUIDE_INDEXES, MARKETING_GUIDES } from "../../../src/contracts/marketing-guides";
import { seoPageForPath } from "../seo";
import { Button, Disclosure, DisclosureSummary, Heading, Link, Select, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL } from "./MarketingHeader";
import { examples } from "./api-examples";
import { DirectorySearch, FieldHero, WorldCover, world } from "./FieldHero";
import "./guide-page.css";

type Guide = typeof MARKETING_GUIDES[number];

const categories = {
  all: ["All", "Todas"],
  start: ["First steps", "Primeros pasos"],
  models: ["Models & AI", "Modelos e IA"],
  automation: ["Automation", "Automatización"],
  network: ["Network & Credits", "Red y Créditos"],
  dev: ["Developers", "Desarrollo"],
} as const;

function categoryLabel(item: Guide, es: boolean) {
  return categories[item.category][es ? 1 : 0];
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function Catalog({ guides, es }: { guides: Guide[]; es: boolean }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const words = normalize(query).trim().split(/\s+/);
  const matches = guides.filter(item => {
    if (filter !== "all" && item.category !== filter) return false;
    const text = normalize([item.title, item.description, categoryLabel(item, es),
      ...item.sections.flatMap(section => [section.title, ...section.paragraphs])].join(" "));
    return words.every(word => text.includes(word));
  });
  const searching = Boolean(query.trim() || filter !== "all");
  return <>
    <div className="guide-tools">
      <DirectorySearch label={es ? "Buscar guías" : "Search guides"}
        placeholder={es ? "Busca una tarea o herramienta" : "Find a task or tool"} query={query} onChange={setQuery} />
      <Select aria-label={es ? "Categorías" : "Categories"} value={filter} onChange={event => setFilter(event.target.value)}>
        {Object.entries(categories).map(([key, labels]) => <option key={key} value={key}>
          {key === "all" ? (es ? "Todas las categorías" : "All categories") : labels[es ? 1 : 0]}
        </option>)}
      </Select>
      <div role="group" aria-label={es ? "Categorías" : "Categories"}>
        {Object.entries(categories).map(([key, labels]) =>
          <Button key={key} size="sm" variant={filter === key ? "primary" : "ghost"}
            aria-pressed={filter === key} onClick={() => setFilter(key)}>{labels[es ? 1 : 0]}</Button>)}
      </div>
    </div>
    <div className="guide-results" role="status">
      {matches.length ? (matches.length === 1 ? (es ? "1 guía" : "1 guide") : es ? `${matches.length} guías` : `${matches.length} guides`) : (es ? "No hay coincidencias" : "No matching guides")}
      {searching && <Button variant="ghost" size="sm" onClick={() => { setQuery(""); setFilter("all"); }}>{es ? "Limpiar filtros" : "Clear filters"}</Button>}
    </div>
    <nav className="guide-shelf" aria-label={es ? "Guías" : "Guides"}>
      {matches.map(item => <GuideCard key={item.path} item={item} es={es} featured={!searching && item.scene === "first-mico"} />)}
    </nav>
  </>;
}

function topic(item: Guide, es: boolean) {
  const path = es ? item.alternate : item.path;
  if (item.sample) {
    const sample = item.sample;
    const costs = item.scene === "pricing";
    return {
      scene: item.scene, title: item.title, description: item.description,
      sample: sample === "Python" || sample === "JavaScript" || sample === "curl" ? examples[sample] : sample,
      href: item.category === "dev" ? "/#build-api" : costs ? "/pricing#pricing-model-title" : MARKETING_AGENT_URL,
      action: item.category === "dev" ? (es ? "Ver ejemplos de API" : "See API examples")
        : costs ? (es ? "Estimar costes" : "Estimate costs") : (es ? "Abrir Mycellios" : "Open Mycellios"),
    };
  }
  if (path === "/guides/models-and-credits") return {
    scene: "models-and-credits",
    title: es ? "Modelos y Créditos" : "Models & Credits",
    description: es ? "Elige proveedor y comprueba el coste antes de enviar una tarea." : "Choose a provider and check costs before sending a task.",
    sample: es ? "Proveedor elegido · Modelo · Precio de entrada y salida · Saldo disponible" : "Selected provider · Model · Input and output prices · Available balance",
    action: es ? "Estimar costes" : "Estimate costs", href: "/pricing#pricing-model-title",
  };
  if (path === "/guides/contribute-compute") return {
    scene: "contribute",
    title: es ? "Comparte potencia" : "Share computing power",
    description: es ? "Activa o pausa tu aportación y verifica los Créditos recibidos." : "Start or pause contribution and verify earned Credits.",
    sample: es ? "Dispositivo · Horas disponibles · Consumo eléctrico · Tareas verificadas · Créditos recibidos" : "Device · Available hours · Electricity use · Verified tasks · Credits received",
    action: es ? "Explorar el cálculo" : "Explore the estimate", href: "/earn#earn-economics-title",
  };
  return {
    scene: "first-mico",
    title: es ? "Crea tu primer Mico" : "Create your first Mico",
    description: es ? "Dale una tarea a tu agente de IA y revisa su primera respuesta." : "Give your AI agent a task and review its first reply.",
    sample: es ? "Redacta un correo de menos de 80 palabras para invitar al equipo a una reunión el viernes. Deja la hora por confirmar. No lo envíes." : "Draft an email under 80 words inviting the team to a meeting on Friday. Leave the time open. Do not send it.",
    action: es ? "Abrir Mycellios" : "Open Mycellios", href: MARKETING_AGENT_URL,
  };
}

function readProgress(item: Guide, scene: string) {
  try {
    const saved = JSON.parse(localStorage.getItem("mycellios.guide." + scene) || "[]");
    return item.sections.map((_, i) => saved?.[i] === true);
  } catch { return item.sections.map(() => false); }
}

function GuideCard({ item, es, featured: first }: { item: Guide; es: boolean; featured: boolean }) {
  const { scene, title, description } = topic(item, es);
  const done = readProgress(item, scene);
  const pending = done.indexOf(false);
  const resume = pending >= 0 && done.some(Boolean);
  const label = resume ? (es ? "Continuar" : "Continue")
    : pending < 0 ? (es ? "Repasar" : "Review")
    : first ? (es ? "Empezar" : "Start here") : (es ? "Ver guía" : "Read guide");
  return <Link className={first ? "guide-feature" : "guide-tile"} href={resume ? item.path + "#step-" + (pending + 1) : item.path}>
    <div className="guide-art">
      <WorldCover src={world(scene)} lazy={!first} />
      {first && <svg aria-hidden="true" preserveAspectRatio="xMidYMid slice" viewBox="0 0 619 270">
        <g className="guide-leaf">
          <path fill="#fff4d3" stroke="#c7ad7a" d="M315 132Q358 69 484 84L537 120Q417 101 326 176Z" />
          {[0, 6, 12, 18].map(n => <path key={n} transform={`translate(${n} ${n})`} stroke="#d8c8a1" fill="none" d="M342 122Q396 83 477 94" />)}
        </g>
      </svg>}
    </div>
    <div className="guide-copy">
      <small>{categoryLabel(item, es)}</small>
      <Heading as="h2">{title}</Heading>
      <Text>{description}</Text>
      <span>{label} <ArrowRight size={17} /></span>
    </div>
  </Link>;
}

function Reader({ item, es }: { item: Guide; es: boolean }) {
  const { scene, title, description, sample, action, href } = topic(item, es);
  const storageKey = "mycellios.guide." + scene;
  const [done, setDone] = useState(() => readProgress(item, scene));
  const [copy, setCopy] = useState("");
  const count = done.filter(Boolean).length;
  const first = scene === "first-mico";
  function toggle(index: number) {
    const next = done.map((value, i) => index === i ? !value : value);
    setDone(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Session only. */ }
  }
  async function copyExample() {
    try {
      await navigator.clipboard.writeText(sample);
      setCopy(es ? "Copiado" : "Copied");
    } catch { setCopy(es ? "Selecciona el texto y cópialo manualmente" : "Select the text and copy it manually"); }
  }
  return <>
    <FieldHero cover={world(scene)}>
      <Heading as="h1">{title}</Heading><Text>{description}</Text>
    </FieldHero>
    <div className="guide-reader">
      <nav aria-label={es ? "Contenido" : "Contents"}>
        <strong aria-live="polite">{count} / {done.length} {es ? "pasos completados" : "steps complete"}</strong>
        <div className="guide-track"><i style={{width: count / done.length * 100 + "%"}} /></div>
        {item.sections.map((section, i) => <Link key={section.title} href={`#step-${i + 1}`}>
          <span>{done[i] ? <Check size={17} /> : "0" + (i + 1)}</span>{section.title}
        </Link>)}
      </nav>
      <div className="guide-article">
        {item.sections.map((section, i) => <section id={`step-${i + 1}`} key={section.title}>
          <small className="guide-position">{es ? "Paso" : "Step"} {i + 1} / {done.length}</small>
          <Heading as="h2">{section.title}</Heading>
          <Text>{section.paragraphs[0]}</Text>
          {i === 1 && <>
            {first && <figure>
              <img src="/assets/landing/guide-agent-chat.webp" width="1140" height="306" alt={es ? "Un Mico responde a una petición de saludo breve." : "A Mico responds to a request for a short greeting."} />
              <figcaption>{es ? "Chat de Agent en una versión anterior" : "Agent chat in an earlier version"}</figcaption>
            </figure>}
            <div className="guide-example">
              <strong>{sample.includes(" · ") ? (es ? "Lista de comprobación" : "Checklist") : (es ? "Ejemplo" : "Example")}</strong>
              {sample.includes("\n") ? <pre><code>{sample}</code></pre> : <Text>{sample}</Text>}
              <Button variant="secondary" onClick={copyExample}><Copy size={15} />{es ? "Copiar" : "Copy"}</Button>
              <small role="status">{copy}</small>
            </div>
          </>}
          {section.paragraphs.length > 1 && <Disclosure>
            <DisclosureSummary>{es ? "Más detalles" : "More details"}</DisclosureSummary>
            {section.paragraphs.slice(1).map(p => <Text key={p}>{p}</Text>)}
          </Disclosure>}
          <div className="guide-actions">
            <Button variant={done[i] ? "secondary" : "primary"} aria-pressed={done[i]} onClick={() => toggle(i)}>
              <Check size={16} />{done[i] ? (es ? "Completado" : "Completed") : (es ? "Marcar como hecho" : "Mark complete")}
            </Button>
            {i === (first ? 0 : 1) && <Link href={href}>{action} <ArrowUpRight size={15} /></Link>}
          </div>
        </section>)}
      </div>
    </div>
  </>;
}

export function GuidePage() {
  useInitialAnchor();
  const path = window.location.pathname.replace(/\/+$/, "");
  const page = seoPageForPath(path);
  const content = page.staticContent!;
  const spanish = page.language === "es";
  const guide = MARKETING_GUIDES.find(entry => entry.path === path);
  const index = GUIDE_INDEXES.find(entry => entry.language === page.language)!;
  const guides = MARKETING_GUIDES.filter(entry => entry.language === page.language);
  const language = <Link className="guide-language" href={page.alternatePath!} lang={spanish ? "en" : "es"} hrefLang={spanish ? "en" : "es"}>
    <Globe size={16} aria-hidden="true" />{spanish ? "Read in English" : "Leer en español"}
  </Link>;
  return <main className="marketing-page guide-page"><MarketingHeader active="guides" />
    <div className="marketing-shell" lang={page.language}>
      {guide ? <>
        <nav className="guide-navigation" aria-label={spanish ? "Navegación de guías" : "Guide navigation"}>
          <Link href={index.path}><ArrowLeft size={16} />{index.title}</Link>{language}
        </nav>
        <Reader key={guide.path} item={guide} es={spanish} />
      </> : <>
        <header className="world-heading"><Heading as="h1">{content.heading}</Heading>{language}</header>
        <Catalog guides={guides} es={spanish} />
      </>}
      {guide && <Text className="guide-lead">{content.paragraphs[1]}</Text>}
      <nav className="guide-related" aria-label={spanish ? "Más recursos" : "Related resources"}>
        <Heading as="h2">{spanish ? "Continúa por aquí" : "Keep exploring"}</Heading>
        {content.links.filter(link => guide || !guides.some(entry => entry.path === link.href)).map(link =>
          <Link key={link.href} href={link.href}>{link.label}<ArrowUpRight size={15} aria-hidden="true" /></Link>)}
        <Link href="https://github.com/Mycellios/mycellios/blob/main/docs/STATUS_AND_EVIDENCE.md">{spanish ? "Estado y evidencias del proyecto" : "Project status and evidence"}<ArrowUpRight size={15} aria-hidden="true" /></Link>
      </nav>
    </div><MarketingFooter />
  </main>;
}
