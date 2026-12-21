import Init.Data.Rat.Lemmas

/-- In the rational coordinate model for a K3 square with real quadratic
    multiplication, one algebraic nonscalar action suffices. The existence
    of such an action is the right side of the equivalence. -/
theorem k3_algebraicity_iff_nonscalar :
∀ (n : Nat) (A : (Fin n → Rat) → Rat → Rat → Prop),
  (∀ w, A w 0 0) →
  (∀ (w z : Fin n → Rat) (a b c d u v : Rat),
    A w a b → A z c d →
    A (fun i => u * w i + v * z i) (u * a + v * c) (u * b + v * d)) →
  (∃ w, A w 1 0) →
  ((∀ (w : Fin n → Rat) (a b : Rat), A w a b) ↔
    ∃ (w : Fin n → Rat) (a b : Rat), A w a b ∧ b ≠ 0) := by
  intro n A zeroAction combine diagonal
  constructor
  · intro allClasses
    exact ⟨fun _ => 0, 0, 1, allClasses _ _ _, by simp⟩
  · rintro ⟨s, a, b, hs, hb⟩ w x y
    obtain ⟨d, hd⟩ := diagonal
    -- The determinant of (1, 0) and (a, b) is b. Specializing the
    -- spanning criterion gives the two coefficients explicitly.
    have span : ∃ u v : Rat, u * 1 + v * a = x ∧ u * 0 + v * b = y := by
      refine ⟨x - (y / b) * a, y / b, ?_, ?_⟩
      · rw [Rat.mul_one, Rat.sub_add_cancel]
      · rw [Rat.mul_zero, Rat.zero_add, Rat.div_mul_cancel hb]
    obtain ⟨u, v, hx, hy⟩ := span
    have result := combine d s 1 0 a b u v hd hs
    rw [hx, hy] at result

    -- Correct the remaining coordinates by a zero-action class.
    -- In particular, the diagonal's coordinates d need not vanish.
    have move (t : Fin n → Rat) (ht : A t x y) : A w x y := by
      let delta := fun i => w i - t i
      have sum := combine delta t 0 0 x y 1 1 (zeroAction delta) ht
      simpa only [delta, Rat.one_mul, Rat.zero_add, Rat.sub_add_cancel] using sum
    exact move _ result
