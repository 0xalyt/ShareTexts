import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise the real engine with synchronous React refs and an in-memory
// IndexedDB boundary. No browser, signaling service, or real sockets.
const bundle = await build({
  stdin: { contents: "export { useMessageEngine } from './src/lib/session/messageEngine';", resolveDir: process.cwd() },
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(process.cwd() + '/package.json')});` },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  define: { 'import.meta.env': JSON.stringify({ VITE_SIGNALING_URL: 'http://localhost:8787', DEV: true }) },
  plugins: [{ name: 'engine-boundaries', setup(builder) {
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'engine-test' }));
    builder.onResolve({ filter: /transferStore$/ }, () => ({ path: 'storage', namespace: 'engine-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'engine-test' }, ({ path }) => ({ contents: path === 'react'
      ? 'export const useRef=value=>({current:value}); export const useCallback=fn=>fn; export const useEffect=()=>{};'
      : 'export const saveSendable=async(id,file)=>globalThis.__sendables.set(id,file); export const getSendable=async id=>globalThis.__sendables.get(id)??null; export const deleteSendable=async id=>globalThis.__sendables.delete(id); export const saveTransferState=async()=>{}; export const deleteTransferState=async()=>{}; export const saveReceivedFile=async()=>{}; export const getReceivedFile=async()=>null; export const deleteReceivedFile=async()=>{};' }));
  } }],
});
const { useMessageEngine } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
globalThis.__sendables = new Map();
const peer = id => ({
  boundId: id, frames: [], bytes: [], reactions: [],
  isDestroyed: () => false, ensureOpen: async () => true,
  send: async function(frame) { this.frames.push(JSON.parse(frame)); },
  sendFile: async function(file, id) { this.bytes.push({ file, id }); },
  resumeTransfer: async function(frame, file, id) { this.frames.push(JSON.parse(frame)); this.bytes.push({ file, id }); },
  sendFileHash() {}, sendReaction(...args) { this.reactions.push(args); },
  isSendLoopActive: () => false,
});
const laptop = peer('laptop'), tablet = peer('tablet');
let session = { messages: [] };
const engine = () => {
  const instance = useMessageEngine({
    getRoomId: () => 'private-test', getMessages: () => session.messages,
    getRenderMessages: () => session.messages, getPeer: () => laptop,
    getRecipients: () => ['tablet'], ensureLink: async () => true,
    setSession: update => { session = update(session); }, sendSeenWhenVisible() {},
  });
  instance.setPcm({ get: id => id === 'tablet' ? tablet : laptop });
  instance.wirePeerHandlers(laptop); instance.wirePeerHandlers(tablet);
  return instance;
};
const file = new File(['only for tablet'], 'private.txt', { type: 'text/plain' });
const attachment = { id: crypto.randomUUID(), type: 'file', name: file.name, size: file.size, mimeType: file.type };
let current = engine();
await current.sendMessage('private', attachment, file);
const message = session.messages.at(-1);
current.reactToMessage(message.id, 'x');
assert.equal(laptop.reactions.length, 0, 'a targeted message ID must not be revealed in an unrelated peer reaction');
laptop.onMessage(JSON.stringify({ kind: 'resend_request', id: message.id }));
await new Promise(setImmediate);
assert.equal(laptop.bytes.length, 0, 'an unaddressed room member must not retrieve retained private bytes');
tablet.onMessage(JSON.stringify({ kind: 'resend_request', id: message.id }));
await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 2, 'the original recipient can still recover the bytes');
console.log('PASS recipient-restricted reactions and retained-file recovery');
