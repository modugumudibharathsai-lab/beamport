'use strict';

const net = require('net');
const readline = require('readline');

const COMMON_PORTS = [
  { port: 3000, hint: 'Next.js / React / Express' },
  { port: 3001, hint: 'Node / React' },
  { port: 5173, hint: 'Vite' },
  { port: 5174, hint: 'Vite' },
  { port: 4200, hint: 'Angular' },
  { port: 8000, hint: 'Python / Django / FastAPI' },
  { port: 8080, hint: 'Web / Go / Java' },
  { port: 8081, hint: 'Dev server' },
  { port: 5000, hint: 'Flask / Serve' },
  { port: 8501, hint: 'Streamlit' },
  { port: 8888, hint: 'Jupyter' },
  { port: 9000, hint: 'Dev server' },
];

function probePort(port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function detectOpenPorts() {
  const results = await Promise.all(
    COMMON_PORTS.map(async (item) => ({
      ...item,
      open: await probePort(item.port, 300),
    })),
  );
  return results.filter((item) => item.open);
}

function promptPortChoice(candidates) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(`  Choose a port [1-${candidates.length}] (default 1): `, (answer) => {
      rl.close();
      const trimmed = answer.trim();
      if (!trimmed) {
        resolve(candidates[0].port);
        return;
      }
      const index = Number(trimmed);
      if (Number.isInteger(index) && index >= 1 && index <= candidates.length) {
        resolve(candidates[index - 1].port);
        return;
      }
      const direct = Number(trimmed);
      if (Number.isInteger(direct) && direct >= 1 && direct <= 65535) {
        resolve(direct);
        return;
      }
      resolve(null);
    });
  });
}

module.exports = {
  probePort,
  detectOpenPorts,
  promptPortChoice,
};
