export type {
  AgentHarness,
  HarnessApprovalCategory,
  HarnessApprovalDecision,
  HarnessApprovalRequest,
  HarnessAttachment,
  HarnessAvailability,
  HarnessCapabilities,
  HarnessDescriptor,
  HarnessEvent,
  HarnessInjectWhen,
  HarnessInjectedMessage,
  HarnessKind,
  HarnessModelInfo,
  HarnessResolveRequest,
  HarnessResolver,
  HarnessTurnInput,
  HarnessTurnResult,
} from './contract.js';

export {
  BUILTIN_HARNESS_ID,
  createHarnessRegistry,
  defaultHarnessRegistry,
  type HarnessRegistry,
} from './registry.js';

export {
  AcpHarnessTransport,
  StdioJsonRpcClient,
  cleanHarnessEnv,
  createAcpTurnState,
  mapAcpSessionUpdate,
  resolveSpawnCommand,
  type AcpTransportConfig,
  type AcpTurnState,
} from './transports/acpTransport.js';

export {
  PiAgentHarness,
  PiRpcClient,
  PI_HARNESS_CAPABILITIES,
  createPiNdjsonParser,
  type PiHarnessOptions,
  type PiNdjsonParser,
  type PiParsedState,
  type PiTransportMode,
} from './adapters/piHarness.js';

export {
  OpenCodeAgentHarness,
  OPENCODE_HARNESS_CAPABILITIES,
  createOpenCodeNdjsonParser,
  type OpenCodeHarnessOptions,
  type OpenCodeNdjsonParser,
  type OpenCodeParsedState,
  type OpenCodeTransportMode,
} from './adapters/openCodeHarness.js';

export {
  HermesAgentHarness,
  HERMES_HARNESS_CAPABILITIES,
  createHermesStreamJsonParser,
  type HermesHarnessOptions,
  type HermesParsedState,
  type HermesStreamJsonParser,
  type HermesTransportMode,
} from './adapters/hermesHarness.js';

export {
  wrapChatEngineAsHarness,
  type LegacyChatEngine,
  type LegacyChatEngineResult,
  type LegacyChatEngineTurn,
} from './adapters/legacyChatEngineAdapter.js';
