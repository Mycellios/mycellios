### Added

- Self-hosters can split a GGUF model across eligible CPU workers using measured capacity, available memory and network links.

### Fixed

- Long distributed requests could lose the last part of a response when a direct connection closed. Workers now finish pending transfers before switching connections.

### Self-host upgrade notes

- Upgrade the coordinator first and verify that workers can register before updating the remaining workers. Older coordinators can reject the new worker capabilities. If you need to roll back, revert the workers before the coordinator.
