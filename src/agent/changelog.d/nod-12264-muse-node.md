### Added

- Operators can run Muse on a registered Linux node with a dedicated NVIDIA GPU. The node reports when Muse is ready, respects pause and drain requests, and queues work when all configured slots are busy.

### Self-host upgrade notes

- Update the coordinator first. Before enabling Muse on the registered node, drain and stop the standalone Muse service and disable its automatic restart.
