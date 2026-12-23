#!/usr/bin/env node
/**
 * Loopback Sandbox Gateway & CLI Stress-Test Runner for `TocOperations@3.7.0`
 * (富途女子冠军赛 · 清水湾自调度与政警协同沙盘).
 *
 * Usage:
 *   1. CLI full 4-wave stress test & scorecard:
 *        node foundry/clearwater/sandbox-gateway.mjs --run-all-waves
 *   2. Loopback HTTP Gateway for `TOC_CLEARWATER_DRILL=1 python -m toc_web.server`:
 *        node foundry/clearwater/sandbox-gateway.mjs --serve --port 18497
 */
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildClearwater } from './build.mjs';
import { ClearwaterOntologyRuntime } from './runtime-graph.mjs';
import { ClearwaterStressSimulator } from './stress-sim.mjs';

export async function createClearwaterSandbox(installDir = null) {
  let tempDir = null;
  let targetDir = installDir;
  if (!targetDir) {
    tempDir = await mkdtemp(join(tmpdir(), 'toc-clearwater-370-'));
    targetDir = join(tempDir, 'install');
    await buildClearwater(undefined, targetDir);
  }
  const runtime = await ClearwaterOntologyRuntime.fromInstallationDir(targetDir);
  const simulator = new ClearwaterStressSimulator(runtime);
  await simulator.seedWave1Surge();
  return {
    runtime,
    simulator,
    installDir: targetDir,
    async cleanup() {
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
    },
  };
}

export async function runFourWaveStressReport() {
  const box = await createClearwaterSandbox();
  try {
    const w1 = box.simulator.baselineMetrics;
    await box.simulator.runWave2HkpfTidalControl();
    const w2 = box.simulator.unmitigatedCrisisMetrics;
    await box.simulator.runWave3DualFleetTriageAndLiaison();
    const w3Snap = await box.simulator.getFullSnapshot();
    const w4Snap = await box.simulator.runWave4BlindspotQrfAndEmsHold();

    return {
      ontology: `${box.runtime.pkg.ontology}@${box.runtime.pkg.version}`,
      release: box.runtime.release,
      event: w4Snap.eventId,
      wavesExecuted: 4,
      scorecard: {
        wave1_uncoordinatedSurge: {
          peakDropoffDemandPer15Min: w1.peakDropoffDemand,
          dropoffSlotCapacity: w1.dropoffSlotCapacity,
          clubhouseSpillbackVehicles: w1.spillbackVehicles,
        },
        wave2_hkpfTidalCrisisUnmitigated: {
          hkpfQuotaPer15Min: w2.maxVehiclesPer15Min,
          peak15MinDemand: w2.peak15MinDemand,
          chokepointOverloadVehicles: w2.chokepointOverloadVehicles,
          clubhouseSpillbackVehicles: w2.spillbackVehicles,
          lpgaTeeTimeBreaches: w2.teeTimeBreachCount,
          lpgaWarmUpCompressed: w2.warmUpCompressedCount,
        },
        wave3_afterDualFleetTriageAndLiaisonGreenWave: {
          outerHoldingOccupied: `${w3Snap.pressure.outerHoldingOccupied}/${w3Snap.pressure.outerHoldingCapacity}`,
          chokepointOverloadVehicles: w3Snap.pressure.chokepointOverloadVehicles,
          clubhouseSpillbackVehicles: w3Snap.pressure.spillbackVehicles,
          lpgaTeeTimeBreaches: w3Snap.pressure.teeTimeBreachCount,
        },
        wave4_afterBlindspotQrfAndFsdEmsHoldRecovery: {
          activeControlMode: w4Snap.pressure.controlMode,
          clubhouseSpillbackVehicles: w4Snap.pressure.spillbackVehicles,
          lpgaTeeTimeBreaches: w4Snap.pressure.teeTimeBreachCount,
          coordinationTicketsClosed: w4Snap.tickets.filter((t) => t.ticketState === 'cleared_window').length,
          rnsOfflineQrfRecoveryMessages: w4Snap.rnsFieldAlerts.length,
        },
      },
      governanceAudit: w4Snap.governanceAudit,
      waveTimeline: w4Snap.waveHistory.map(({ wave, title, summary }) => ({ wave, title, summary })),
    };
  } finally {
    await box.cleanup();
  }
}

export async function startSandboxServer({ port = 18497, token = process.env.EIGOS_DEV_TOKEN || 'clearwater-dev-token' } = {}) {
  const box = await createClearwaterSandbox();
  const { runtime, simulator } = box;

  const readBody = (req) =>
    new Promise((resolveBody, reject) => {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 2_000_000) reject(new Error('Payload too large'));
      });
      req.on('end', () => resolveBody(data ? JSON.parse(data) : {}));
      req.on('error', reject);
    });

  const send = (res, status, payload) => {
    const bytes = Buffer.from(JSON.stringify(payload));
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Length': bytes.length,
    });
    res.end(bytes);
  };

  const checkAuth = (req) => {
    if (!token) return true;
    return req.headers.authorization === `Bearer ${token}`;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, {
          ok: true,
          ontology: runtime.pkg.ontology,
          version: runtime.pkg.version,
          ontologyRelease: runtime.release,
        });
      }

      if (!checkAuth(req)) return send(res, 401, { error: 'Unauthorized' });

      if (req.method === 'POST' && url.pathname === '/ontology/query') {
        const body = await readBody(req);
        const result = await runtime.createObjectsReader().query(body.query || {});
        return send(res, 200, result);
      }

      if (req.method === 'POST' && url.pathname === '/ontology/functions') {
        const body = await readBody(req);
        const result = await runtime.callFunction(body.function, body.input || {});
        return send(res, 200, result);
      }

      if (req.method === 'POST' && url.pathname === '/ontology/actions') {
        const body = await readBody(req);
        const result = await runtime.applyAction(body.action, body.input || {}, body.requestId || null);
        return send(res, 200, result);
      }

      if (req.method === 'GET' && url.pathname === '/clearwater/summary') {
        return send(res, 200, await simulator.getFullSnapshot());
      }

      if (req.method === 'POST' && url.pathname === '/clearwater/wave') {
        const body = await readBody(req);
        const target = Number(body.wave);
        let snap;
        if (target === 1) snap = await simulator.seedWave1Surge();
        else if (target === 2) snap = await simulator.runWave2HkpfTidalControl();
        else if (target === 3) snap = await simulator.runWave3DualFleetTriageAndLiaison();
        else if (target === 4) snap = await simulator.runWave4BlindspotQrfAndEmsHold();
        else return send(res, 400, { detail: 'Unsupported wave number (1..4)' });
        return send(res, 200, snap);
      }

      if (req.method === 'POST' && url.pathname === '/clearwater/directive') {
        const body = await readBody(req);
        return send(res, 200, await simulator.issueCustomDirective(body));
      }

      if (req.method === 'POST' && url.pathname === '/clearwater/ticket') {
        const body = await readBody(req);
        if (body.op === 'create_priority_wave') {
          return send(res, 200, await simulator.createPriorityLiaisonTicket());
        }
        return send(res, 200, await simulator.advanceTicket(body.ticketId, body.step, body));
      }

      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      return send(res, 409, { detail: err.message || 'Ontology guard rejected operation' });
    }
  });

  await new Promise((resolveListen) => server.listen(port, '127.0.0.1', resolveListen));
  return { server, port, release: runtime.release, box };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.includes('--run-all-waves')) {
    const report = await runFourWaveStressReport();
    console.log(JSON.stringify(report, null, 2));
  } else if (process.argv.includes('--serve')) {
    const pIdx = process.argv.indexOf('--port');
    const port = pIdx > -1 ? Number(process.argv[pIdx + 1]) : 18497;
    const started = await startSandboxServer({ port });
    console.log(
      JSON.stringify({
        status: 'listening',
        gateway: `http://127.0.0.1:${started.port}`,
        ontology: 'TocOperations@3.7.0',
        TOC_EXERCISE_RELEASE: started.release,
      }),
    );
  } else {
    console.error('Usage: node foundry/clearwater/sandbox-gateway.mjs [--run-all-waves | --serve [--port 18497]]');
    process.exit(1);
  }
}
