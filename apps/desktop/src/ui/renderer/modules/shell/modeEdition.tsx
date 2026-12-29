/**
 * Mode edition seam for the renderer. Mevrel Open only has Code mode, so the
 * Work home starters, Work project pages and the Pilot shell are absent:
 * components are null and the hooks report "not active".
 */
import type React from 'react';
import type { SessionItem } from './Sidebar';
import type { VoiceCallBinding } from '../voice-mode/VoiceMode';

export interface WorkProjectsPageProps { onOpenProject: (dir: string) => void; onClose: () => void; zh: boolean }
export interface WorkProjectPageProps { dir: string; onBack: () => void; onOpenSession: (id: string) => void; onNewTask: (prompt: string) => void; zh: boolean }

export const WorkStarters: React.ComponentType<{ isZh: boolean }> | null = null;

export const WorkProjectsPage: React.ComponentType<WorkProjectsPageProps> | null = null;
export const WorkProjectPage: React.ComponentType<WorkProjectPageProps> | null = null;

export interface PilotShell {
  active: boolean;
  sidebar: React.ReactNode | undefined;
  rightPanel: React.ReactNode | undefined;
  sidebarCollapsed: boolean | undefined;
  rightPanelCollapsed: boolean | undefined;
  wrapMain: (main: React.ReactNode) => React.ReactNode;
  overlays: React.ReactNode;
}

export interface PilotShellInput {
  active: boolean;
  sessions: SessionItem[];
  runtime: unknown;
  onSelectSession: (id: string) => void;
}

const INACTIVE_PILOT_SHELL: PilotShell = {
  active: false,
  sidebar: undefined,
  rightPanel: undefined,
  sidebarCollapsed: undefined,
  rightPanelCollapsed: undefined,
  wrapMain: (main) => main,
  overlays: null,
};

export const usePilotShell: (input: PilotShellInput) => PilotShell = () => INACTIVE_PILOT_SHELL;

const NO_CALL = { call: null, end: () => {} };

export const usePilotCallController: () => { call: VoiceCallBinding | null; end: () => void } = () => NO_CALL;
