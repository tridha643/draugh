import Lake
open Lake DSL

require LemmaScript from ".pdd-kit/vendor/LemmaScript"

package draughWeb where
  packagesDir := ".pdd-kit/vendor/LemmaScript/.lake/packages"

@[default_target]
lean_lib Engine where
  srcDir := "src/engine"
  roots := #[]
