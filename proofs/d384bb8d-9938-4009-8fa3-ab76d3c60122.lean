import Init.Data.Rat.Lemmas

/-- Adding an algebraic class with zero transcendental action changes only
    the fiber and divisor coordinates. -/
theorem k3_change_fiber_divisor_coordinates :
∀ (n : Nat) (A : (Fin n → Rat) → Rat → Rat → Prop),
  (∀ w, A w 0 0) →
  (∀ (w z : Fin n → Rat) (a b c d u v : Rat),
    A w a b → A z c d →
    A (fun i => u * w i + v * z i) (u * a + v * c) (u * b + v * d)) →
  ∀ (w z : Fin n → Rat) (x y : Rat), A w x y ↔ A z x y := by
  intro n A zeroAction combine w z x y
  -- The difference between the requested and current coordinates lifts to
  -- a zero-action class, so the same construction works in both directions.
  have move (s t : Fin n → Rat) (hs : A s x y) : A t x y := by
    let delta := fun i => t i - s i
    have sum := combine delta s 0 0 x y 1 1 (zeroAction delta) hs
    simpa only [delta, Rat.one_mul, Rat.zero_add, Rat.sub_add_cancel] using sum
  exact ⟨move w z, move z w⟩
