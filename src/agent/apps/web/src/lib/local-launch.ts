/** Only a complete, unambiguous command for the current project is a native action.
 * Longer instructions still reach the agent with their full context. */
export function isLocalLaunchCommand(input: {
  text: string; group?: boolean; attachments?: boolean; mentions?: boolean; reply?: boolean;
}): boolean {
  if (input.group || input.attachments || input.mentions || input.reply) return false;
  const text = input.text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim().replace(/[.!]+$/, "").replace(/\s+/g, " ");
  return /^(?:(?:por favor,? )?(?:abre|abrelo|arranca|arrancalo|inicia|inicialo|ejecuta|ejecutalo|lanza|lanzalo)(?: (?:el proyecto|este proyecto|la app|esta app))? en local(?:,? por favor)?|(?:open|start|run)(?: (?:it|this project|the project|the app))? locally)$/.test(text);
}
