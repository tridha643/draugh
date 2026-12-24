/-!
The eviction rule from `selectEvictions` in `src/domain/assets.ts`.
`sizes` lists the files that may go, oldest first. `held` is what the server would hold
with the upload, and `budget` is the most it may hold.
-/

/-- Bytes freed by evicting the `count` oldest files. -/
def freedBytes (sizes : List Nat) (count : Nat) : Nat :=
  (sizes.take count).sum

/-- How many of the oldest files to evict so the upload fits, or `none` when even evicting all of them is not enough. -/
def evictCount (sizes : List Nat) (held budget : Nat) : Option Nat :=
  if held ≤ budget then some 0
  else match sizes with
    | [] => none
    | size :: older => (evictCount older (held - size) budget).map (· + 1)

/-- Evicting one more file frees that file's bytes too. -/
theorem freedBytes_succ (size : Nat) (older : List Nat) (count : Nat) :
    freedBytes (size :: older) (count + 1) = size + freedBytes older count := by
  simp [freedBytes]

/-- After evicting the counted files, the upload fits. -/
theorem evictCount_fits (sizes : List Nat) (held budget count : Nat)
    (h : evictCount sizes held budget = some count) :
    held - freedBytes sizes count ≤ budget := by
  induction sizes generalizing held count with
  | nil =>
    unfold evictCount at h
    split at h
    · cases h; simpa [freedBytes]
    · cases h
  | cons size older ih =>
    unfold evictCount at h
    split at h
    · cases h; simpa [freedBytes]
    · simp only [Option.map_eq_some_iff] at h
      obtain ⟨rest, hrest, rfl⟩ := h
      have := ih (held - size) rest hrest
      simpa [freedBytes_succ, Nat.sub_sub] using this

/-- No smaller count would make the upload fit. -/
theorem evictCount_fewest (sizes : List Nat) (held budget count : Nat)
    (h : evictCount sizes held budget = some count) :
    ∀ fewer < count, budget < held - freedBytes sizes fewer := by
  induction sizes generalizing held count with
  | nil =>
    unfold evictCount at h
    split at h
    · cases h; intro _ hlt; omega
    · cases h
  | cons size older ih =>
    unfold evictCount at h
    split at h
    · cases h; intro _ hlt; omega
    · rename_i over
      simp only [Option.map_eq_some_iff] at h
      obtain ⟨rest, hrest, rfl⟩ := h
      intro fewer hlt
      cases fewer with
      | zero => simpa [freedBytes] using Nat.lt_of_not_le over
      | succ fewer =>
        have := ih (held - size) rest hrest fewer (by omega)
        simpa [freedBytes_succ, Nat.sub_sub] using this

/-- It refuses only when evicting every candidate still leaves too much. -/
theorem evictCount_refuses (sizes : List Nat) (held budget : Nat)
    (h : evictCount sizes held budget = none) :
    budget < held - sizes.sum := by
  induction sizes generalizing held with
  | nil =>
    unfold evictCount at h
    split at h
    · cases h
    · simpa using Nat.lt_of_not_le ‹_›
  | cons size older ih =>
    unfold evictCount at h
    split at h
    · cases h
    · simp only [Option.map_eq_none_iff] at h
      simpa [Nat.sub_sub] using ih (held - size) h
