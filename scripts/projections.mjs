import { projections } from "./projections-runner.mjs";

try {
  await projections(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
