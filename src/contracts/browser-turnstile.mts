type Turnstile = {
  render(element: HTMLElement, options: {
    sitekey: string;
    appearance: "interaction-only";
    "response-field": false;
    callback: (token: string) => void;
    "expired-callback": () => void;
    "error-callback": () => void;
  }): string;
  remove(id: string): void;
};

const scriptUrl = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  const browser = window as Window & { turnstile?: Turnstile };
  if (browser.turnstile) return Promise.resolve(browser.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = scriptUrl;
    script.async = true;
    const timer = window.setTimeout(fail, 10_000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error("Turnstile unavailable"));
    }
    script.onload = () => {
      window.clearTimeout(timer);
      if (browser.turnstile) resolve(browser.turnstile);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

export function mountTurnstile(
  element: HTMLElement,
  sitekey: string,
  onToken: (token: string) => void,
  onError: () => void,
): () => void {
  let active = true;
  let dispose: (() => void) | undefined;
  void loadTurnstile().then((turnstile) => {
    if (!active) return;
    const id = turnstile.render(element, {
      sitekey,
      appearance: "interaction-only",
      "response-field": false,
      callback: (token) => { if (active) onToken(token); },
      "expired-callback": () => { if (active) onToken(""); },
      "error-callback": () => { if (active) onError(); },
    });
    dispose = () => turnstile.remove(id);
  }).catch(() => { if (active) onError(); });
  return () => {
    active = false;
    dispose?.();
  };
}

export function captchaPayload(
  siteKey: string | undefined,
  token: string | undefined,
): Record<string, { captcha_token: string }> {
  if (!siteKey) return {};
  if (!token) throw new Error("Human verification is required.");
  return { gotrue_meta_security: { captcha_token: token } };
}
