---- MODULE BoardLoad ----
EXTENDS Naturals, Sequences
\* useBoardState.ts: one successful GET per passive setup. Promises can settle
\* in either order after mount, even after cleanup. No SSE or manual reloads.
CONSTANT GuardLoad
VARIABLES calls, issued, owner, pending, history, loaded, subscribed, edited

React == INSTANCE StrictModeContract WITH MaxEffects <- 1, Values <- {0}, observation <- calls
Mount(strict) ==
  LET e == React!Event(TRUE, strict, "mount", 0, <<>>, <<<<"setup", 1>>>>, <<>>, React!NoWindow)
  IN SelectSeq(React!Ordered(e), LAMBDA c: c[1] \in {"setup", "cleanup"})

Init ==
  /\ calls \in {Mount(FALSE), Mount(TRUE)}
  /\ issued = 0 /\ owner = 0 /\ pending = {}
  /\ history = 0 /\ loaded = 0 /\ subscribed = 0 /\ edited = FALSE

Setup ==
  /\ calls # <<>> /\ Head(calls)[1] = "setup"
  /\ calls' = Tail(calls) /\ issued' = issued + 1
  /\ pending' = pending \cup {issued + 1}
  /\ owner' = issued'
  /\ UNCHANGED <<history, loaded, subscribed, edited>>

Cleanup ==
  /\ owner # 0
  /\ IF calls = <<>> THEN calls' = <<>>
     ELSE Head(calls)[1] = "cleanup" /\ calls' = Tail(calls)
  /\ owner' = 0
  /\ subscribed' = 0
  /\ UNCHANGED <<issued, pending, history, loaded, edited>>

Reply(i) ==
  /\ calls = <<>> /\ i \in pending
  /\ pending' = pending \ {i}
  /\ history' = IF GuardLoad /\ i # owner THEN history ELSE i
  /\ loaded' = IF i # owner THEN loaded ELSE i
  /\ subscribed' = IF i # owner THEN subscribed ELSE i
  /\ UNCHANGED <<calls, issued, owner, edited>>

\* History tokens 1 and 2 identify GETs. Token 3 is a local edit.
Edit ==
  /\ subscribed # 0 /\ ~edited
  /\ history' = 3 /\ edited' = TRUE
  /\ UNCHANGED <<calls, issued, owner, pending, loaded, subscribed>>

Next == Setup \/ Cleanup \/ (\E i \in pending : Reply(i)) \/ Edit
Spec == Init /\ [][Next]_<<calls, issued, owner, pending, history, loaded, subscribed, edited>>
\* A closed board can retain its last history, but can't accept a new reply.
CurrentHistory ==
  /\ history = (IF edited THEN 3 ELSE loaded)
  /\ (subscribed = 0 \/ subscribed = owner)
NoReplayEdit == ~(edited /\ pending = {1} /\ subscribed = 2)
====
