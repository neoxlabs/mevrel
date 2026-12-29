
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, handler) {
  const wrapped = (_event, payload) => {
    try {
      handler(payload);
    } catch (e) {
      console.error('[skydivePreload] handler error on', channel, e);
    }
  };
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.off(channel, wrapped);
}

const ALLOWED_ACTIONS = new Set([
  'toggle_mic',
  'start_listening',
  'stop_session',
  'emergency_stop',
  'resume_takeover',
  'hide_pill',
  'focus_main',
  'open_settings',
  'finish_speaking',
  'show_menu',
]);

contextBridge.exposeInMainWorld('skydiveBridge', {
  onState: (handler) => subscribe('skydive:state', handler),
  onSttEvent: (handler) => subscribe('stt:stream-event', handler),
  onSpeak: (handler) => subscribe('skydive:speak', handler),
  onStopSpeak: (handler) => subscribe('skydive:stop-speak', handler),
  hello: () => ipcRenderer.send('skydive:hello'),
  action: (name, payload) => {
    if (ALLOWED_ACTIONS.has(name)) {
      ipcRenderer.send('skydive:action', { name, payload });
    }
  },
  setFocusable: (focusable) => ipcRenderer.send('skydive:set-focusable', !!focusable),
  setMode: (mode) => ipcRenderer.invoke('skydive:set-mode', mode),
  respondConfirm: (approved) => ipcRenderer.invoke('skydive:confirm-reply', !!approved),
  sendPartialTranscript: (text) => ipcRenderer.invoke('skydive:transcript-partial', String(text ?? '')),
  sendFinalTranscript: (text, source) => ipcRenderer.invoke('skydive:transcript-final', source ? { text: String(text ?? ''), source } : String(text ?? '')),
  dragBy: (dx, dy) => ipcRenderer.send('skydive:drag', { dx: Number(dx) || 0, dy: Number(dy) || 0 }),
  sttStart: (model) => ipcRenderer.invoke('stt:stream-start', model),
  sttAudio: (streamId, chunk) => ipcRenderer.send('stt:stream-audio', streamId, chunk),
  sttStop: (streamId) => ipcRenderer.invoke('stt:stream-stop', streamId),
  ttsSpeak: (text, voice) => ipcRenderer.invoke('tts:speak', text, voice),
});
