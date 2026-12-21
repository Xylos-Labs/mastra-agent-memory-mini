# Changelog

## [0.1.0] - 2026-12-21

### Added

- `AgentMemoryStorage`: Mastra memory storage domain (threads, messages,
  resources) over a local JSONL file, plus `createAgentMemoryStore`
  composite helper.
- `createAgentMemoryTools`: remember/recall tools using the
  agent-memory-mini note format, readable by the Python CLI.
- `JsonlStore` note store with keyword recall.
