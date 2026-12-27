import path from "node:path";
import { REPO_ROOT } from "../src/config/env.js";
import { runIntentEvaluation, type EvalMode } from "../src/eval/intentEvaluator.js";

function parseMode(argv: string[]): EvalMode {
  const arg = argv.find((a) => a.startsWith("--mode="));
  const raw = arg ? arg.split("=")[1] : "mock";
  if (raw !== "mock" && raw !== "live") {
    throw new Error(`Invalid --mode="${raw}". Use --mode=mock or --mode=live.`);
  }
  return raw;
}

async function main(): Promise<void> {
  const mode = parseMode(process.argv.slice(2));
  const reportsDir = path.join(REPO_ROOT, "reports");

  console.log(`Running Twiggy Genie 40-intent evaluation in ${mode.toUpperCase()} mode...`);
  const { report, jsonReportPath, markdownReportPath } = await runIntentEvaluation({
    mode,
    writeReportsDir: reportsDir,
  });

  console.log("\n=== Evaluation Summary ===");
  console.log(`Mode: ${report.mode}`);
  console.log(`Model: ${report.model}`);
  console.log(`Total: ${report.total_intents} | Passed: ${report.passed_intents} | Failed: ${report.failed_intents} (${report.success_percentage}%)`);
  console.log("Violations:", JSON.stringify(report.violations));
  console.log("Accuracy:", JSON.stringify(report.accuracy));
  console.log("Performance:", JSON.stringify(report.performance));
  console.log("Usage:", JSON.stringify(report.gemini_usage));
  console.log(`JSON Report: ${jsonReportPath}`);
  console.log(`Markdown Report: ${markdownReportPath}`);

  if (report.failed_intents > 0) {
    console.log("\nFailed intents:");
    for (const r of report.results.filter((x) => !x.passed)) {
      console.log(`  - Intent #${r.id} (${r.city}): ${r.failure_reasons.join(" | ")}`);
    }
  }
}

main().catch((err) => {
  console.error("Evaluation failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
