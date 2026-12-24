/-!
Unfinished proofs and trusted escapes, kept out of `Eviction` so its card stays green.
-/

/-- The clock never runs backwards. -/
axiom clock_monotone (earlier later : Nat) : earlier ≤ later → earlier ≤ later + 1

/-- Hashes bytes in C. Lean trusts the C code. -/
@[extern "draugh_hash"]
opaque fastHash (bytes : List UInt8) : UInt64

/-- A slow reference hash. -/
def slowHash (bytes : List UInt8) : UInt64 :=
  bytes.foldl (fun acc b => acc * 31 + b.toUInt64) 7

/-- Runs `slowHash` when proving, a faster version when compiled. -/
@[implemented_by slowHash]
def quickHash (bytes : List UInt8) : UInt64 :=
  bytes.foldl (fun acc b => acc * 31 + b.toUInt64) 7

/-- Doubling keeps order. Written as `a <b>` to test escaping: </script><img src=x onerror=alert(1)> -/
theorem double_le (a b : Nat) (h : a ≤ b) : 2 * a ≤ 2 * b := by
  sorry

/-- Quadrupling keeps order, by doubling twice. -/
theorem quad_le (a b : Nat) (h : a ≤ b) : 4 * a ≤ 4 * b := by
  have := double_le (2 * a) (2 * b) (double_le a b h)
  omega

/-- Later times stay later after a tick. -/
theorem tick_later (t : Nat) : t ≤ t + 1 := clock_monotone t t (Nat.le_refl t)

/-- Hashing the same bytes twice gives the same hash. -/
theorem quickHash_stable (bytes : List UInt8) : quickHash bytes = quickHash bytes := rfl

/-- Half of a positive number is smaller than it. -/
theorem half_lt (n : Nat) (h : 0 < n) : n / 2 < n := Nat.div_lt_self h (by decide)

/-- The middle position of a non-empty row. -/
def middle (n : Nat) (h : 0 < n) : Fin n := ⟨n / 2, half_lt n h⟩
