import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Heading, Link, Text } from "../ui/primitives";
import type { OpenModels } from "../../../src/contracts/open-models";
import { candidates } from "./engine-candidates";

function useFeed<Input, T>(route: string, interval: number, parse: (value: Input) => T) {
  const [state, set] = useState<{ data?: T; offline: boolean }>({ offline: false });
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function update() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const response = await fetch("/public/v1/" + route, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw new Error();
        const data = parse(await response.json());
        if (!controller.signal.aborted) set({ data, offline: false });
      } catch {
        if (!controller.signal.aborted) set(previous => ({ ...previous, offline: true }));
      } finally { busy = false; }
    }
    void update();
    const timer = setInterval(update, interval);
    document.addEventListener("visibilitychange", update);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [route, interval, parse]);
  return state;
}

function snapshot(value: { requestedModels: Parameters<typeof candidates>[0] }) {
  return candidates(value.requestedModels);
}
function catalog(value: OpenModels) {
  if (!value.updatedAt || !Number.isFinite(Date.parse(value.updatedAt)) || !Array.isArray(value.models)) throw new Error();
  return value;
}
const date = (iso: string) => new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });

function Model({ id, detail }: { id: string; detail: string }) {
  const [author, name] = id.split("/");
  return <Link className="engine-model" href={"https://huggingface.co/" + id}>
    <span><small>{author}</small>{name}</span><small>{detail}</small><ArrowUpRight size={15}/>
  </Link>;
}

export function Models() {
  const network = useFeed("snapshot?view=overview", 60_000, snapshot);
  const radar = useFeed("open-models", 300_000, catalog);
  const updated = radar.data?.updatedAt;
  return <section className="home-shell engine-section" id="engine-models" aria-labelledby="models-title">
    <div className="engine-caption">
      <Heading id="models-title">Open models.</Heading>
      <Link href="/pricing">Pricing <ArrowUpRight size={16}/></Link>
    </div>
    <div className="engine-model-grid">
      <div className="engine-requests">
        <Heading as="h3">Network requests</Heading>
        <Text>Requested for the network. Availability varies.</Text>
        {network.offline && <Text>Requests offline.</Text>}
        {!network.offline && !network.data?.length && <Text>{network.data ? "No candidates yet." : "Loading…"}</Text>}
        {network.data?.map(row => <Model key={row.source} id={row.source}
          detail={row.status === "waiting_capacity" ? "Awaiting capacity" : row.status === "active" ? "Check availability" : "Evaluation"}/>)}
      </div>
      <div className="engine-radar">
        <Heading as="h3">On our radar</Heading>
        <Text>Latest releases from selected labs. Engine support varies.</Text>
        {radar.offline && <Text>Release feed offline.</Text>}
        {updated && <small>{Date.now() - Date.parse(updated) > 6 * 3600_000 ? "Last successful check" : "Checked"} {date(updated)} · {new Date(updated).toISOString().slice(11, 16)} UTC</small>}
        {!radar.offline && !radar.data?.models.length && <Text>{radar.data ? "No releases yet." : "Loading…"}</Text>}
        {(["language", "image", "video"] as const).map(group => {
          const rows = radar.data?.models.filter(row => row.category === group);
          return rows?.length ? <div key={group}>
            <Heading as="h4">{group}</Heading>
            {rows.map(row => <Model key={row.id} id={row.id} detail={(row.license === "mit" ? "MIT" : "Apache 2.0") + " · " + date(row.createdAt)}/>)}
          </div> : null;
        })}
      </div>
    </div>
  </section>;
}
