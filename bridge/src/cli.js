import path from 'node:path';
import readline from 'node:readline/promises';

import { QuickShareBridgeRuntime } from './control/runtime.js';
import { QuickShareReceiver } from './receiver.js';
import { QuickShareLoopbackSender } from './sender.js';
import { redactEventValue, redactText } from './redact.js';
import { runDoctor, formatDoctorReport } from './doctor.js';

function jsonify(value) {
  return JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? item.toString() : item));
}

function jsonifyRedacted(value) {
  return jsonify(redactEventValue(value));
}

function parseArgs(argv) {
  const args = { positional: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      args.positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq >= 0) {
      args[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (index + 1 < argv.length && !argv[index + 1].startsWith('--')) {
      args[arg.slice(2)] = argv[index + 1];
      index += 1;
    } else {
      args[arg.slice(2)] = true;
    }
  }
  return args;
}

function numberArg(args, name, fallback) {
  if (args[name] === undefined) return fallback;
  const value = Number(args[name]);
  if (!Number.isFinite(value)) throw new Error(`--${name} must be numeric`);
  return value;
}

async function promptConsent(request) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    console.error('\nIncoming Quick Share transfer');
    console.error(`  device: ${request.remoteDevice?.deviceName ?? 'unknown'}`);
    console.error(`  PIN:    ${request.pinCode} (compare with the sender before accepting)`);
    for (const file of request.files) console.error(`  file:   ${file.name} (${file.size} bytes)`);
    for (const text of request.texts) console.error(`  text:   ${text.textTitle ?? 'untitled'} (${text.size} bytes)`);
    const answer = await rl.question('Accept? [y/N] ');
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function receiveControlCommand(args) {
  if (args['auto-accept'] || args.yes) throw new Error('--control cannot be combined with --auto-accept; browser consent is the security boundary');
  const receiverOptions = {
    deviceName: args['device-name'] ?? undefined,
    host: args.host ?? '0.0.0.0',
    port: numberArg(args, 'port', 0),
    stagingDir: path.resolve(args['staging-dir'] ?? 'received'),
    advertise: args['no-mdns'] ? false : true,
    advertiseAddresses: args.address ? [String(args.address)] : undefined,
    maxFileBytes: numberArg(args, 'max-file-bytes', undefined),
    maxTotalBytes: numberArg(args, 'max-total-bytes', undefined),
    consentTimeoutMs: numberArg(args, 'consent-timeout-ms', undefined),
  };
  const runtime = new QuickShareBridgeRuntime({
    deviceName: args['device-name'] ?? undefined,
    receiver: receiverOptions,
    control: {
      host: '127.0.0.1',
      port: numberArg(args, 'control-port', Number(process.env.SHARETEXTS_QUICKSHARE_CONTROL_PORT) || 47653),
      allowLocalhostOrigins: Boolean(args['dev-browser']),
    },
  });
  runtime.on('event', (event) => console.log(jsonifyRedacted(event)));
  await runtime.start();
  console.log(jsonify({
    type: 'control-ready',
    url: `http://127.0.0.1:${runtime.controlPort}`,
    deviceName: runtime.deviceName,
    receiverPort: runtime.receiverPort,
  }));
  console.error(`Quick Share helper is ready. Return to ShareTexts in your browser. Receiving into ${receiverOptions.stagingDir}`);
  const shutdown = async () => {
    await runtime.stop();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function receiveCommand(args) {
  if (args.control) return receiveControlCommand(args);
  const autoAccept = Boolean(args['auto-accept'] ?? args.yes);
  const receiver = new QuickShareReceiver({
    deviceName: args['device-name'] ?? undefined,
    host: args.host ?? '0.0.0.0',
    port: numberArg(args, 'port', 0),
    stagingDir: path.resolve(args['staging-dir'] ?? 'received'),
    advertise: args['no-mdns'] ? false : true,
    advertiseAddresses: args.address ? [String(args.address)] : undefined,
    requestConsent: autoAccept ? async () => true : promptConsent,
    maxFileBytes: numberArg(args, 'max-file-bytes', undefined),
    maxTotalBytes: numberArg(args, 'max-total-bytes', undefined),
    consentTimeoutMs: numberArg(args, 'consent-timeout-ms', undefined),
  });
  receiver.on('ready', (advertisement) => {
    console.log(jsonify({ type: 'receiver-ready', advertisement }));
    console.error(`Quick Share bridge listening on TCP ${advertisement.port}; receiving into ${receiver.stagingDir}`);
    if (!autoAccept) console.error('Consent prompts are local-terminal only. Compare the four-digit PIN before accepting.');
  });
  receiver.on('event', (event) => console.log(jsonify(event)));
  receiver.on('error', (error) => console.error(`receiver error: ${redactText(error.message)}`));
  await receiver.start();
  const shutdown = async () => {
    await receiver.stop();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function sendTestCommand(args) {
  const files = args.positional;
  if (files.length === 0) throw new Error('send-test requires at least one file path');
  const sender = new QuickShareLoopbackSender({
    host: args.host ?? '127.0.0.1',
    port: numberArg(args, 'port', 0),
    deviceName: args['device-name'] ?? 'Loopback test sender',
  });
  const result = await sender.sendFiles(files.map((file) => path.resolve(file)));
  console.log(jsonify({ type: 'send-test-complete', result }));
}

async function main() {
  const [command = 'receive', ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === 'receive') await receiveCommand(args);
  else if (command === 'send-test') await sendTestCommand(args);
  else if (command === 'doctor') {
    const report = await runDoctor({ stagingDir: path.resolve(args['staging-dir'] ?? 'received') });
    console.log(formatDoctorReport(report));
    if (report.checks.some((check) => check.status === 'fail')) process.exitCode = 1;
  }
  else throw new Error(`unknown command ${command}; expected receive, send-test, or doctor`);
}

main().catch((error) => {
  console.error(redactText(error.stack ?? error.message));
  process.exitCode = 1;
});
