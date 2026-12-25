### Added

- Self-hosters can divide Qwen3 models with experts, such as Qwen3-30B-A3B, between the CPU nodes of a private llama.cpp route.
- Private llama.cpp routes can keep more conversations in the memory of their nodes, so the next message does not read the whole chat again, not even after you stop an answer. This is off by default, and every node of the route needs this version before you turn it on.

### Changed

- In private llama.cpp routes, a long message no longer stops the other chats of the same model, and a new message no longer waits until the others end.
- With llama.cpp, a single node with the complete model now serves several chats at once.
- Nodes that prepare part of a model for llama.cpp keep one copy of its weights instead of two, so they need half of the disk and start sooner.
- In private divided routes, the same `seed` gives another text than in earlier versions.

### Fixed

- In private llama.cpp routes, a request with a temperature failed when the model was divided between nodes, and a single node ignored the temperature.
- With llama.cpp, a single node with the complete model refused long messages.
