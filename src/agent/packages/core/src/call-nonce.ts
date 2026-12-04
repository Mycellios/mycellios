/**
 * clientNonce prefix for messages a client sends from a live voice call. The
 * nonce is the only channel that carries the call's identity: the server reads
 * it to answer in spoken sentences, and clients group one call's exchange into
 * a single transcript card.
 */
export const CALL_CLIENT_NONCE_PREFIX = "call:";

// Spoken composer turns share the chat without creating a phone-call transcript.
const SPOKEN_TURN_NONCE = /^spoken:(auto|[a-z]{2,3}):[a-z0-9-]+$/;

export function spokenTurnClientNonce(language?: string): string {
  const tag = language?.split("-")[0]?.toLowerCase() ?? "";
  return `spoken:${/^[a-z]{2,3}$/.test(tag) ? tag : "auto"}:${globalThis.crypto.randomUUID()}`;
}

export function spokenTurnLanguage(nonce: string | null | undefined): string | undefined {
  return nonce ? SPOKEN_TURN_NONCE.exec(nonce)?.[1] : undefined;
}

export function callClientNonce(callId: string): string {
  if (callId.includes(":")) throw new Error(`callId must not contain ":": ${callId}`);
  const unique =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${CALL_CLIENT_NONCE_PREFIX}${callId}:${unique}`;
}

export function isCallClientNonce(clientNonce: string | null | undefined): boolean {
  return Boolean(clientNonce?.startsWith(CALL_CLIENT_NONCE_PREFIX));
}

export function callIdFromClientNonce(clientNonce: string | null | undefined): string | undefined {
  if (!clientNonce || !isCallClientNonce(clientNonce)) return undefined;
  const rest = clientNonce.slice(CALL_CLIENT_NONCE_PREFIX.length);
  const suffixAt = rest.lastIndexOf(":");
  return suffixAt === -1 ? undefined : rest.slice(0, suffixAt) || undefined;
}
