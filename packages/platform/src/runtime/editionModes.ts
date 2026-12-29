/**
 * Agent modes this distribution provides. Mevrel Open is the coding product, so
 * it has a single mode: Code. With one mode the desktop hides the mode
 * switcher, and normalizeAgentMode maps any other stored value to Code.
 */
import type { AgentMode } from './agentMode.js';

export const EDITION_AGENT_MODES: readonly AgentMode[] = ['code'];
