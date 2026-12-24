declare module "virtual:agent-changelog" {
  export const versions: readonly string[];
  /** The newest dated sections of src/agent/CHANGELOG.md (see scripts/agent-changelog-recent.mjs). */
  const markdown: string;
  export default markdown;
}
