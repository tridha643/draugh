import Lean
open Lean Meta

/-! Prints one JSON line per human-written declaration in the given modules (and their submodules),
then one line saying whether Lean's kernel accepted them again.
Run from a built Lake project: `lake env lean --run lean-extract.lean Module...` -/

structure LeanDecl where
  name : String
  kind : String
  module : String
  line : Nat
  doc : Option String
  given : Array String
  promises : String
  statementUses : Array String
  proofUses : Array String
  axioms : Array String
  usesSorry : Bool
  extern : Bool
  implementedBy : Option String
  body : Option String
  deriving ToJson

def kindOf : ConstantInfo → String
  | .thmInfo _ => "theorem"
  | .axiomInfo _ => "axiom"
  | .opaqueInfo _ => "opaque"
  | .inductInfo _ => "inductive"
  | .defnInfo _ => "def"
  | _ => "other"

def moduleOf (env : Environment) (n : Name) : Option Name :=
  env.getModuleIdxFor? n |>.map fun idx => env.header.moduleNames[idx.toNat]!

/-- Constants Lean made itself, such as `_proof_1`, `match_1` and recursors, have no source range of their own. -/
def isHumanWritten (n : Name) : MetaM Bool := do
  let env ← getEnv
  let some ci := env.find? n | return false
  if n.isInternalDetail || isAuxRecursor env n || isNoConfusion env n || isMatcherCore env n then return false
  if ci matches .ctorInfo _ | .recInfo _ | .quotInfo _ then return false
  return (← findDeclarationRanges? n).isSome

/-- Project declarations an expression uses, looking through compiler helpers to the lemmas behind them. -/
partial def projectUses (inProject : Name → Bool) (e : Expr) : MetaM (Array String) := do
  let rec go (todo : List Name) (seen : NameSet) (found : Array String) : MetaM (Array String) := do
    match todo with
    | [] => return found
    | n :: rest =>
      if seen.contains n || !inProject n then go rest seen found
      else if ← isHumanWritten n then go rest (seen.insert n) (found.push n.toString)
      else
        let inner := match (← getEnv).find? n with
          | some ci => ci.type.getUsedConstants ++ ((ci.value? (allowOpaque := true)).map Expr.getUsedConstants |>.getD #[])
          | none => #[]
        go (inner.toList ++ rest) (seen.insert n) found
  go e.getUsedConstants.toList {} #[]

def showExpr (e : Expr) : MetaM String := return (← ppExpr e).pretty 100

/-- Splits a statement into what it is given and what it promises. Values bound after a hypothesis,
as in `∀ fewer < count, ...`, stay in the promise. -/
def statementParts (type : Expr) : MetaM (Array String × String) :=
  forallTelescope type fun xs body => do
    let mut cut := xs.size
    let mut afterHypothesis := false
    for i in [:xs.size] do
      let isHypothesis ← isProp (← inferType xs[i]!)
      if afterHypothesis && !isHypothesis then
        cut := i
        break
      afterHypothesis := afterHypothesis || isHypothesis
    let given ← xs[:cut].toArray.mapM fun x => do
      let d ← x.fvarId!.getDecl
      let type ← showExpr d.type
      return if d.userName.hasMacroScopes then type else s!"{d.userName} : {type}"
    return (given, ← showExpr (← mkForallFVars xs[cut:] body))

/-- A definition's body as written, read from its unfolding equation so recursion stays readable. -/
def bodyOf (n : Name) : MetaM (Option String) := do
  let some eqn ← getUnfoldEqnFor? n (nonRec := true) | return none
  forallTelescope (← getConstInfo eqn).type fun _ eq => return some (← showExpr eq.appArg!)

def describe (inProject : Name → Bool) (n : Name) (ci : ConstantInfo) : MetaM LeanDecl := do
  let env ← getEnv
  let (given, promises) ← statementParts ci.type
  let axioms ← collectAxioms n
  let line := (← findDeclarationRanges? n).map (·.range.pos.line) |>.getD 0
  let proofUses ← match ci with
    | .thmInfo t => projectUses inProject t.value
    | .defnInfo d => projectUses inProject d.value
    | _ => pure #[]
  let body ← if ci matches .defnInfo _ then (try bodyOf n catch _ => pure none) else pure none
  return {
    name := n.toString, kind := kindOf ci, module := (moduleOf env n).getD .anonymous |>.toString, line
    doc := ← findDocString? env n, given, promises
    statementUses := ← projectUses inProject ci.type, proofUses
    axioms := axioms.map toString, usesSorry := axioms.contains ``sorryAx
    extern := isExtern env n, implementedBy := (Compiler.getImplementedBy? env n).map toString, body }

/-- Sends every project constant through the kernel again, on top of the modules the project imports. -/
def kernelRecheck (env : Environment) (inModules : Name → Bool) : IO Nat := do
  let mut imports : Array Import := #[]
  for name in env.header.moduleNames, data in env.header.moduleData do
    if inModules name then
      imports := imports ++ data.imports.filter (!inModules ·.module)
  let base ← importModules imports {}
  let mut constants : Std.HashMap Name ConstantInfo := {}
  for (n, ci) in env.constants.map₁.toList do
    if (moduleOf env n).any inModules then constants := constants.insert n ci
  discard <| base.toKernelEnv.replay constants
  return constants.size

unsafe def main (args : List String) : IO UInt32 := do
  enableInitializersExecution
  initSearchPath (← findSysroot)
  let roots := args.map String.toName
  let env ← importModules (roots.map ({ module := · })).toArray {} (loadExts := true)
  let inModules (m : Name) := roots.any (·.isPrefixOf m)
  let inProject (n : Name) := (moduleOf env n).any inModules
  let names := env.constants.map₁.toList.filter (inProject ·.1)
  let (decls, _) ← (names.filterMapM fun (n, ci) => do
      if ← isHumanWritten n then return some (← describe inProject n ci) else return none
    ).run'.toIO { fileName := "lean-extract", fileMap := default } { env }
  for decl in decls.toArray.qsort (fun a b => a.module < b.module || (a.module == b.module && a.line < b.line)) do
    IO.println (toJson decl).compress
  try
    IO.println (Json.mkObj [("kernelChecked", ← kernelRecheck env inModules)]).compress
    return 0
  catch e =>
    IO.eprintln s!"Lean's kernel rejected a declaration: {e}"
    return 3
