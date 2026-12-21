import Std

/-- The scan uses only traces. Its first hit has nonzero radical
    coordinate, and every preceding coordinate is zero. -/
theorem k3_find_first_nonscalar :
∀ (k : Nat) (r m : Rat) (a b L₁ L₂ : Fin k → Rat),
  r ≠ 0 → m ≠ 0 →
  (∀ i, L₁ i = r * a i) →
  (∀ i, L₂ i = r * (a i * a i + m * b i * b i)) →
  match (List.finRange k).find? (fun i => decide (r * L₂ i ≠ L₁ i * L₁ i)) with
  | some i => b i ≠ 0 ∧ ∀ j : Fin k, j.val < i.val → b j = 0
  | none => ∀ i, b i = 0 := by
  intro k r m a b L₁ L₂ hr hm h₁ h₂
  -- The verifier compiles each file independently. Specialize the
  -- two-trace identity at one index before analyzing the search.
  have scalar (i : Fin k) : r * L₂ i = L₁ i * L₁ i ↔ b i = 0 := by
    have factor : r * L₂ i - L₁ i * L₁ i = m * (r * b i) * (r * b i) := by
      rw [h₁ i, h₂ i]
      grind
    constructor
    · intro he
      rw [he, Rat.sub_self] at factor
      simpa [Rat.mul_eq_zero, hr, hm] using factor.symm
    · intro hb
      rw [hb] at factor
      grind

  split
  next i found =>
    obtain ⟨hit, pos, bound, atPos, before⟩ :=
      List.find?_eq_some_iff_getElem.mp found
    refine ⟨(not_congr (scalar i)).mp (of_decide_eq_true hit), ?_⟩
    -- In finRange the value of an entry is exactly its position.
    have posEq : pos = i.val := by
      rw [← atPos, List.getElem_finRange]
      rfl
    intro j lt
    have skipped := before j.val (by rw [posEq]; exact lt)
    rw [List.getElem_finRange] at skipped
    change (!decide (r * L₂ j ≠ L₁ j * L₁ j)) = true at skipped
    simpa [ne_eq, scalar j] using skipped
  next missing =>
    intro i
    have skipped := List.find?_eq_none.mp missing i (List.mem_finRange i)
    simpa [ne_eq, scalar i] using skipped
