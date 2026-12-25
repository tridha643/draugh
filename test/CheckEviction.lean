import Eviction
import Lean.Data.Json

-- Candidate sizes are already in eviction order. TypeScript handles references and sorting.
def main : IO Unit := do
  let input ← (← IO.getStdin).readToEnd
  let cases : Array (List Nat × Nat × Nat) ← IO.ofExcept (Lean.Json.parse input >>= Lean.fromJson?)
  IO.println (Lean.toJson (cases.map fun (sizes, held, budget) => evictCount sizes held budget)).compress
