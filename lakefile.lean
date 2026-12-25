import Lake
open Lake DSL

require LemmaScript from ".pdd-kit/vendor/LemmaScript"

package draugh where
  packagesDir := ".pdd-kit/vendor/LemmaScript/.lake/packages"

@[default_target]
lean_lib Domain where
  srcDir := "src/domain"
  roots := #[]
