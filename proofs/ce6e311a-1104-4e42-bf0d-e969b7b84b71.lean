import Init.GrindInstances.Ring.Rat

/-- Two rational coordinate pairs span the real quadratic action space
    precisely when their determinant is nonzero. -/
theorem k3_action_span_iff :
∀ (a b c d : Rat),
  a * d - b * c ≠ 0 ↔
  ∀ (x y : Rat), ∃ (u v : Rat),
    u * a + v * c = x ∧ u * b + v * d = y := by
  intro a b c d
  constructor
  · intro h x y
    -- Cramer's rule, using the same denominator for both coordinates.
    let D := a * d - b * c
    have cancel : D * D⁻¹ = 1 := Rat.mul_inv_cancel D h
    refine ⟨(x * d - y * c) * D⁻¹, (a * y - b * x) * D⁻¹, ?_, ?_⟩
    · calc
        _ = x * (D * D⁻¹) := by
          unfold D
          grind
        _ = x := by rw [cancel, Rat.mul_one]
    · calc
        _ = y * (D * D⁻¹) := by
          unfold D
          grind
        _ = y := by rw [cancel, Rat.mul_one]
  · intro span h
    -- Coefficients producing the two basis vectors form a left inverse.
    obtain ⟨u, v, hx, hy⟩ := span 1 0
    obtain ⟨w, z, hs, ht⟩ := span 0 1
    have det :
        (u * a + v * c) * (w * b + z * d) -
          (u * b + v * d) * (w * a + z * c) =
        (u * z - v * w) * (a * d - b * c) := by grind
    rw [hx, hy, hs, ht, h] at det
    grind
