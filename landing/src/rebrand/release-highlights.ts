import type { ChangelogRelease } from "../../../src/contracts/marketing-changelog";

// Short introductions for notable releases. The archive remains the full record.
interface Highlight {
  title: string;
  points: string[];
}

export const highlights: Partial<Record<string, Highlight>> = {
  "desktop-0-118-0": {
    title: "Sign in to Composio without an API key",
    points: [
      "Integration guides and examples now use your interface language.",
    ],
  },
  "desktop-0-117-0": {
    title: "Check the cost of backup models",
    points: ["In Settings → Models, see whether backups can spend Credits and when both requests may be charged."],
  },
  "desktop-0-116-0": {
    title: "Choose which model takes over",
    points: [
      "Set your backup order in Settings → Models or switch providers in chat.",
      "Paid backups share a daily limit across Micos. Both requests may be charged.",
      "Expand sidebar errors to open the affected chats.",
    ],
  },
  "desktop-0-115-1": {
    title: "Voice calls now use the updated model",
    points: ["Fixed an issue that kept some hosted calls on the previous voice. Calls with Credits now use Qwen Omni."],
  },
  "desktop-0-115-0": {
    title: "Preview three voices before calling",
    points: [
      "Try Tina, Katerina or Ryan in Settings on servers with Qwen Omni enabled.",
      "Calls last up to 15 minutes and cost at most 0.20 Credits, fees included.",
    ],
  },
  "desktop-0-114-0": {
    title: "Screen guidance and task reminders",
    points: [
      "Share your screen with Lens for spoken guidance. A session lasts up to 10 minutes and costs at most 0.10 Credits, fees included.",
      "Micos now check unfinished work by default. You pay only when they find work. Manage these checks in Mico settings and Routines.",
      "Private alerts use your automatic memory budget even when a review finds nothing.",
    ],
  },
  "desktop-0-113-0": {
    title: "Connect missing apps right in the chat",
    points: ["When a Mico needs access to an app, a card guides you through connecting it. You approve the connection before the Mico continues."],
  },
  "desktop-0-112-0": {
    title: "See what needs your attention",
    points: ["Open “Everything that needs you” in the sidebar to review pending tasks. Set up a weekday briefing or an evening check in Routines."],
  },
  "desktop-0-111-0": {
    title: "Find apps by name in Integrations",
    points: ["Search the Composio catalog for apps like Gmail or Google Sheets. You can even type “gsheet”."],
  },
  "desktop-0-110-8": {
    title: "Reserved Credits return after a call outage",
    points: ["If the server loses the final receipt for a voice call during an outage, your reserved Credits are returned automatically."],
  },
  "desktop-0-110-7": {
    title: "More reliable dictation on phones",
    points: ["Dictation can continue even when the browser’s speech recognition misses your voice."],
  },
  "desktop-0-110-6": {
    title: "Clearer messages when an image request fails",
    points: ["If Codex refuses an image request on your computer, the message now identifies the request and explains the type of refusal."],
  },
};

const sentenceBreak = /(?<=[.!?])\s+(?=[A-Z])/u;

export function releasePreview(release: ChangelogRelease) {
  const first = release.groups[0]?.items[0];
  if (!first || release.title) return release.summary;
  const sentence = first.split(sentenceBreak, 1)[0]!;
  return sentence.length <= 210 ? sentence : sentence.slice(0, 207).replace(/\s+\S*$/, "") + "…";
}
