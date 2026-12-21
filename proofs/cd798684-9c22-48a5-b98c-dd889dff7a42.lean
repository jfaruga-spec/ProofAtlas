import Init.GrindInstances.Ring.Rat

/-- The two trace formulas detect the nonscalar coordinate without
    choosing a sign for the square root of the radicand. -/
theorem k3_trace_detects_nonscalar :
∀ (r m a b L₁ L₂ : Rat),
  r ≠ 0 → m ≠ 0 →
  L₁ = r * a → L₂ = r * (a * a + m * b * b) →
  (r * L₂ - L₁ * L₁ = m * (r * b) * (r * b)) ∧
  (r * L₂ ≠ L₁ * L₁ ↔ b ≠ 0) := by
  intro r m a b L₁ L₂ hr hm h₁ h₂
  have factor : r * L₂ - L₁ * L₁ = m * (r * b) * (r * b) := by
    rw [h₁, h₂]
    grind
  refine ⟨factor, not_congr ?_⟩
  constructor
  · intro scalar
    rw [scalar, Rat.sub_self] at factor
    simpa [Rat.mul_eq_zero, hr, hm] using factor.symm
  · intro hb
    rw [hb] at factor
    grind
