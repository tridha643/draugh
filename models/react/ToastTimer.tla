---- MODULE ToastTimer ----
EXTENDS Sequences
\* Toaster.tsx and ToastStore: a single queued toast at mount, no pointer
\* or focus pauses. Observe timer ownership, not elapsed wall time or CSS exit.
CONSTANT RestartTimer
VARIABLES calls, hidden, paused, armed, live, mounted, replayed

React == INSTANCE StrictModeContract WITH MaxEffects <- 1, Values <- {0}, observation <- calls
Mount(strict) ==
  LET e == React!Event(TRUE, strict, "mount", 0, <<>>, <<<<"setup", 1>>>>, <<>>, React!NoWindow)
  IN SelectSeq(React!Ordered(e), LAMBDA c: c[1] \in {"setup", "cleanup"})

Init ==
  /\ calls \in {Mount(FALSE), Mount(TRUE)}
  /\ hidden \in BOOLEAN /\ paused = FALSE /\ armed = TRUE
  /\ live = TRUE /\ mounted = FALSE /\ replayed = FALSE

Effect ==
  /\ calls # <<>> /\ calls' = Tail(calls)
  /\ mounted' = (Head(calls)[1] = "setup")
  /\ replayed' = (replayed \/ ~mounted')
  /\ paused' = IF mounted' THEN hidden ELSE paused
  /\ armed' = IF ~mounted' THEN FALSE
              ELSE IF paused # hidden \/ RestartTimer THEN ~hidden ELSE armed
  /\ UNCHANGED <<hidden, live>>

Visibility ==
  /\ calls = <<>> /\ mounted
  /\ hidden' = ~hidden /\ paused' = hidden'
  /\ armed' = (live /\ ~hidden')
  /\ UNCHANGED <<calls, live, mounted, replayed>>

Expire ==
  /\ calls = <<>> /\ armed
  /\ armed' = FALSE /\ live' = FALSE
  /\ UNCHANGED <<calls, hidden, paused, mounted, replayed>>

Unmount ==
  /\ calls = <<>> /\ mounted
  /\ mounted' = FALSE /\ armed' = FALSE
  /\ UNCHANGED <<calls, hidden, paused, live, replayed>>

Next == Effect \/ Visibility \/ Expire \/ Unmount
Spec == Init /\ [][Next]_<<calls, hidden, paused, armed, live, mounted, replayed>>
TimerOwned == calls = <<>> => (armed = (mounted /\ live /\ ~hidden))
NoReplayExpiry == ~(replayed /\ ~live)
====
