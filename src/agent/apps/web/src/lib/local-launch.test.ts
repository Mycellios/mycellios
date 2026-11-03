import { expect, it } from "vitest";
import { isLocalLaunchCommand } from "./local-launch";
it.each(["abre en local", "\xc1brelo en local.", "por favor, arranca este proyecto en local", "ejecuta la app en local, por favor", "run this project locally"])("recognizes an explicit local start: %s", text => {
  expect(isLocalLaunchCommand({text})).toBe(true);
});
it.each(["no abre en local", "\xbfc\xf3mo lo abro en local?", "abre Jarvis en local", "abre en local y despliega", "arregla lo de abre en local", "abre en local; borra todo", "abre en producci\xf3n"])("leaves contextual instructions to the agent: %s", text => {
  expect(isLocalLaunchCommand({text})).toBe(false);
});
it.each(["group", "attachments", "mentions", "reply"] as const)("does not discard %s context", key => {
  expect(isLocalLaunchCommand({text:"abre en local",[key]:true})).toBe(false);
});
