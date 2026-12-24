import type { ReactNode } from "react";
import { ArrowUpRight, Search, type LucideIcon } from "lucide-react";
import { Card, Heading, Input, Link, Text } from "../ui/primitives";
import "./field-hero.css";

// Use editorial slugs, never a result's position in the current filter.
export const world = (name: string) => `/assets/landing/worlds/${name}.webp`;

export function Spores() {
  return <span className="world-spores" aria-hidden="true"><i /><i /><i /><i /><i /><i /></span>;
}

export function WorldCover({ src, lazy = false }: { src: string; lazy?: boolean }) {
  return <div className="world-cover" aria-hidden="true">
    <img src={src} width={619} height={270} loading={lazy ? "lazy" : "eager"} alt="" />
    <Spores />
  </div>;
}

export function FieldHero({ cover, children }: { cover: string; children: ReactNode }) {
  return <div className="field-hero">
    <div className="field-copy">{children}</div>
    <WorldCover src={cover} />
  </div>;
}

type WorldCardProps = {
  href: string;
  cover: string;
  icon: LucideIcon;
  category: string;
  title: string;
  description: string;
  action: string;
  detail?: string;
  heading?: "h2" | "h3";
};

export function WorldCard({ href, cover, icon: Icon, category, title, description, action, detail, heading }: WorldCardProps) {
  return <Card className="world-card">
    <WorldCover src={cover} lazy />
    <div className="world-meta">
      <span><Icon size={25} strokeWidth={1.6} aria-hidden="true" /></span>
      <small>{category}</small>
    </div>
    <Heading as={heading ?? "h2"}>{title}</Heading>
    <Text>{description}</Text>
    <div className="world-action">
      {detail && <small>{detail}</small>}
      <Link variant="primary" size="xl" href={href} aria-label={`${action} · ${title}`}>{action}<ArrowUpRight size={16} aria-hidden="true" /></Link>
    </div>
  </Card>;
}

export function DirectorySearch({ label, placeholder, query, onChange }: {
  label: string; placeholder: string; query: string; onChange: (query: string) => void;
}) {
  return <div className="world-search">
    <Search size={18} aria-hidden="true" />
    <Input type="search" aria-label={label} placeholder={placeholder} value={query} onChange={event => onChange(event.target.value)} />
  </div>;
}
