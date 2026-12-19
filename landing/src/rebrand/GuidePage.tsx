import { ArrowLeft, ArrowUpRight, Cpu, Globe, Layers, Sprout } from "lucide-react";
import { GUIDE_INDEXES, MARKETING_GUIDES } from "../../../src/contracts/marketing-guides";
import { seoPageForPath } from "../seo";
import { Heading, Link, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter } from "./MarketingHeader";
import { FieldHero } from "./FieldHero";
import "./guide-page.css";

export function GuidePage() {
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
        <div className="guide-reader">
          <nav aria-label={spanish ? "Contenido" : "Contents"}>
            {guide.sections.map((section, i) => <Link key={section.title} href={`#step-${i + 1}`}><span>0{i + 1}</span>{section.title}</Link>)}
          </nav>
          <div className="guide-article">
            <Heading as="h1">{content.heading}</Heading>
            <Text className="guide-description">{content.paragraphs[0]}</Text>
            {guide.sections.map((section, i) => <section id={`step-${i + 1}`} key={section.title}>
              <Heading as="h2">{section.title}</Heading>
              {section.paragraphs.map(paragraph => <Text key={paragraph}>{paragraph}</Text>)}
            </section>)}
          </div>
        </div>
      </> : <>
        <FieldHero motif="book">
          <Heading as="h1">{content.heading}</Heading>
          <Text>{content.paragraphs[0]}</Text>
          {language}
        </FieldHero>
        <nav className="guide-shelf" aria-label={index.title}>
          {guides.map((item, i) => {
            const Icon = [Sprout, Layers, Cpu][i] ?? Sprout;
            return <Link key={item.path} href={item.path}>
              <Icon size={26} aria-hidden="true" />
              <span><strong>{item.title}</strong><Text>{item.description}</Text></span>
              <ArrowUpRight size={21} aria-hidden="true" />
            </Link>;
          })}
        </nav>
      </>}
      <Text className="guide-lead">{content.paragraphs[1]}</Text>
      <nav className="guide-related" aria-label={spanish ? "Más recursos" : "Related resources"}>
        <Heading as="h2">{spanish ? "Continúa por aquí" : "Keep exploring"}</Heading>
        {content.links.filter(link => guide || !guides.some(entry => entry.path === link.href)).map(link =>
          <Link key={link.href} href={link.href}>{link.label}<ArrowUpRight size={15} aria-hidden="true" /></Link>)}
        <Link href="https://github.com/Mycellios/mycellios/blob/main/docs/STATUS_AND_EVIDENCE.md">{spanish ? "Estado y evidencias del proyecto" : "Project status and evidence"}<ArrowUpRight size={15} aria-hidden="true" /></Link>
      </nav>
    </div><MarketingFooter />
  </main>;
}
