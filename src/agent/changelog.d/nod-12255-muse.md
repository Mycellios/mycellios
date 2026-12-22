### Fixed

- Simultaneous automations could interrupt one another when using Muse or Qwen. Extra requests now wait for capacity before reserving Credits.
- Muse could lose a tool call when its details arrived in several parts. The coordinator now keeps the call identifier and its arguments together.
