import { createRoot } from "react-dom/client";
import { Panel } from "../../landing/src/Panel";
import { initializeDesignProfile } from "../../landing/src/ui/design-profile";
import "./styles.css";
import "../../landing/src/button-style.css";
import "../../landing/src/logo-style.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing mobile root element");

// The standalone browser already ships its public metadata in index.html.
const robots = document.querySelector<HTMLMetaElement>('meta[name="robots"]')!;
const description = document.querySelector<HTMLMetaElement>('meta[name="description"]')!;
const publicPage = { title: document.title, description: description.content, robots: robots.content };
function updateBrowserMetadata() {
  const privateView = new URLSearchParams(window.location.search).has("view");
  robots.content = privateView ? "noindex, nofollow, noarchive" : publicPage.robots;
  document.title = privateView ? "Mycellios network console" : publicPage.title;
  description.content = privateView ? "Private operational view of the Mycellios network." : publicPage.description;
}

initializeDesignProfile();
updateBrowserMetadata();
createRoot(root).render(<Panel mobileEntry onLocationChange={updateBrowserMetadata} />);

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("./sw.js", { scope: "./" });
  });
}
