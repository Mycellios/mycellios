import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import "./api-quick-start.css";

function makeExamples(support: boolean) {
  const messages = support ? [
    { role: "system", content: "Return one label: Billing question, Bug report, or Feature request." },
    { role: "user", content: "I was charged twice this month." },
  ] : [{ role: "user", content: "Hello, Mycellios." }];
  // These string-only messages are valid literals in all three snippets.
  const formatted = (indent: string) => JSON.stringify(messages, null, 2).replaceAll("\n", "\n" + indent);
  return {
    Python: `from openai import OpenAI
import os

client = OpenAI(
    base_url="https://www.mycellios.com/v1",
    api_key=os.environ["MYCELLIOS_API_KEY"],
)

response = client.chat.completions.create(
    model="MODEL_ID",
    messages=${formatted("    ")},
)
print(response.choices[0].message.content)`,
    JavaScript: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://www.mycellios.com/v1",
  apiKey: process.env.MYCELLIOS_API_KEY,
});

const response = await client.chat.completions.create({
  model: "MODEL_ID",
  messages: ${formatted("  ")},
});
console.log(response.choices[0].message.content);`,
    curl: `curl https://www.mycellios.com/v1/chat/completions \\
  -H "Authorization: Bearer $MYCELLIOS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "MODEL_ID",
    "messages": ${formatted("    ")}
  }'`,
  };
}

const greetingExamples = makeExamples(false);
const supportExamples = makeExamples(true);

// Keep the examples as the single source for display and clipboard text.
function highlight(code: string) {
  return code.split(/("[^"\n]*"|\b(?:const|import|from|await|curl|print|OpenAI)\b|https:\/\/\S+)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    return <span key={i} className={part.startsWith('"') || part.startsWith("https") ? "api-string" : "api-keyword"}>{part}</span>;
  });
}

export default function ApiQuickStart({ example = "greeting" }: { example?: "greeting" | "support" }) {
  const examples = example === "support" ? supportExamples : greetingExamples;
  const [language, setLanguage] = useState<keyof typeof examples>("Python"), [status, setStatus] = useState("");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    window.clearTimeout(timer.current);
    try { await navigator.clipboard.writeText(examples[language]); setStatus("Example copied"); }
    catch { setStatus("Select the code to copy it manually."); }
    timer.current = window.setTimeout(() => setStatus(""), 3000);
  }
  return <div className="api-quick-start" data-ui="api-example"><header><Heading as="h3">{example === "support" ? "Sort a support message" : "Your first request"}</Heading><Button variant="ghost" className="api-copy" aria-label="Copy API example" onClick={() => void copy()}>{status === "Example copied" ? <Check size={16} /> : <Copy size={16} />}<span>{status === "Example copied" ? "Copied" : "Copy"}</span></Button></header><div className="api-languages" role="group" aria-label="API example language">{(Object.keys(examples) as Array<keyof typeof examples>).map(value => <Button key={value} variant="ghost" className="marketing-toggle" aria-pressed={language === value} onClick={() => { setLanguage(value); setStatus(""); }}>{value}</Button>)}</div><pre tabIndex={0} aria-label={`${language} API example`}><code key={language}>{highlight(examples[language])}</code></pre><Text className="api-example-hint">Replace MODEL_ID with a chat model available to your API key. Keep your API key on your server.</Text><div className="api-example-footer"><Text as="small" role="status">{status || "OpenAI-compatible API"}</Text><Link href="/docs">Read the quickstart<ArrowUpRight size={13} /></Link></div></div>;
}
