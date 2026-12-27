#!/usr/bin/env node
import { cleanupRun, doctorRun, launchRun, loadState, printHelp, restartRun } from "./common.mjs";
import { driveRun, listFeaturesHelp, validateFeatureSelection } from "./drive.mjs";

const KNOWN_FLAGS = new Set(["run-id", "feature", "port", "skip-build", "help"]);

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  let index = 0;
  while (index < argv.length) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      flags.help = true;
      index += 1;
      continue;
    }
    if (argument === "--skip-build") {
      flags["skip-build"] = true;
      index += 1;
      continue;
    }
    if (argument.startsWith("--")) {
      const body = argument.slice(2);
      const equalsIndex = body.indexOf("=");
      if (equalsIndex >= 0) {
        const key = body.slice(0, equalsIndex);
        if (!KNOWN_FLAGS.has(key)) {
          throw new Error(`Unknown flag --${key}. Run help to see supported flags.`);
        }
        flags[key] = body.slice(equalsIndex + 1);
        index += 1;
        continue;
      }
      if (!KNOWN_FLAGS.has(body)) {
        throw new Error(`Unknown flag --${body}. Run help to see supported flags.`);
      }
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Missing value for --${body}.`);
      }
      flags[body] = next;
      index += 2;
      continue;
    }
    positionals.push(argument);
    index += 1;
  }
  return { command: positionals[0] ?? null, flags };
}

function requireRunId(flags) {
  const runId = flags["run-id"] ?? process.env.K3_VERIFY_RUN_ID;
  if (!runId) {
    throw new Error(
      "A run id is required. Pass --run-id <id> (or set K3_VERIFY_RUN_ID). Use a unique id per verification run.",
    );
  }
  return runId;
}

async function main() {
  const { command, flags } = parseArgv(process.argv.slice(2));
  if (!command || command === "help" || command === "features" || flags.help) {
    if (flags.help && command && command !== "help" && command !== "features") {
      console.log(printHelp());
      if (command === "drive") {
        console.log(`Features:\n${JSON.stringify(listFeaturesHelp(), null, 2)}\n`);
      }
      return;
    }
    console.log(printHelp());
    if (command === "features") {
      console.log(`Available drive features:\n${JSON.stringify(listFeaturesHelp(), null, 2)}\n`);
    }
    return;
  }

  if (command === "launch") {
    const runId = requireRunId(flags);
    const summary = await launchRun({
      runId,
      port: flags.port,
      skipBuild: flags["skip-build"] === true,
    });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (command === "doctor") {
    const runId = requireRunId(flags);
    const result = await doctorRun(runId);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "drive") {
    const runId = requireRunId(flags);
    const feature = flags.feature;
    if (!feature) {
      throw new Error(
        "drive requires --feature. Use one of: org-switch, uploader-upload, viewer-readonly, safe-download, upload-failure, all.",
      );
    }
    validateFeatureSelection(feature);
    const summary = await driveRun({ runId, feature });
    console.log(JSON.stringify(summary, null, 2));
    if (summary.status !== "passed") {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "restart") {
    const runId = requireRunId(flags);
    const state = loadState(runId);
    const { state: restartedState, record } = await restartRun(state, {
      evidenceLabel: "manual-restart",
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          runId,
          record,
          state: {
            pid: restartedState.pid,
            port: restartedState.port,
            baseUrl: restartedState.baseUrl,
            restarts: restartedState.restarts.length,
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "cleanup") {
    const runId = requireRunId(flags);
    const receipt = await cleanupRun(runId);
    console.log(JSON.stringify(receipt, null, 2));
    if (receipt.server?.reason) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command '${command}'. Run help to see supported commands.`);
}

main().catch((error) => {
  const message = String(error?.message ?? error);
  console.error(JSON.stringify({ ok: false, error: message }, null, 2));
  process.exitCode = 1;
});
