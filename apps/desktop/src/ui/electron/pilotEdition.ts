/**
 * Pilot edition seam for the main process. Mevrel Open only has Code mode, so
 * there is no Pilot: nothing is registered, nothing rings, and no session is a
 * cloud Pilot session.
 */
import type { CallUserRequest, CallUserResult } from '@mevrel/core';
import type { MobileBridgeServer } from './mobile-bridge/wsServer.js';

export const pilotBusyCount: () => number = () => 0;

export const registerPilotIpcHandlers: (opts: { isDev: boolean; dirname: string }) => void = () => {};
export const shutdownPilotCalls: () => void = () => {};

export const bootPilotTelegram: () => void = () => {};
export const stopPilotTelegram: () => void = () => {};

export const isCloudPilotSession: (sessionId: string | null | undefined) => boolean = () => false;

export const ringPilotUser: ((req: CallUserRequest, source: 'agent' | 'reminder') => Promise<CallUserResult>) | null = null;

export const removePilotCallLog: (sessionId: string) => Promise<void> = async () => {};

export const attachPilotPhoneLink: (server: MobileBridgeServer) => Promise<void> = async () => {};
