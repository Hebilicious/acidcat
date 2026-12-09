---- MODULE FixtureSession ----
EXTENDS Facts

CONSTANTS Calls, Subscriptions

VARIABLES session, phase, outcome, cancelled, late, released

vars == <<session, phase, outcome, cancelled, late, released>>

S == INSTANCE Session

Work == S!Work
CallOutcomes == S!CallOutcomes
StartFailureKinds == S!StartFailureKinds
SubscriptionEndKinds == S!SubscriptionEndKinds
Ended(x) == S!Ended(x)
Open == S!Open

\* Conformance fixture held calls (fixture.hold + fixture.release): a held call ends with value only after
\* fixture.release releases it, and ends as cancelled only after its own cancel or session close.
HeldOutcomes(c) ==
    IF c \in late THEN {"cancelled"}
    ELSE (IF c \in released THEN {"value"} ELSE {})
         \cup (IF c \in cancelled \/ ~Open THEN {"cancelled"} ELSE {})

Init ==
    /\ S!Init
    /\ released = {}

Call(c) ==
    /\ S!Call(c)
    /\ UNCHANGED released

Release(c) ==
    /\ phase[c] = "running"
    /\ c \notin released
    /\ released' = released \cup {c}
    /\ UNCHANGED S!vars

CallEnds(c, o) ==
    /\ phase[c] = "running"
    /\ o \in HeldOutcomes(c)
    /\ S!CallEnds(c, o)
    /\ UNCHANGED released

Subscribe(s) ==
    /\ S!Subscribe(s)
    /\ UNCHANGED released

SubscriptionStarts(s) ==
    /\ S!SubscriptionStarts(s)
    /\ UNCHANGED released

SubscriptionFails(s, k) ==
    /\ S!SubscriptionFails(s, k)
    /\ UNCHANGED released

Occurrence(s) ==
    /\ S!Occurrence(s)
    /\ UNCHANGED released

SubscriptionEnds(s, e) ==
    /\ S!SubscriptionEnds(s, e)
    /\ UNCHANGED released

Cancel(x) ==
    /\ S!Cancel(x)
    /\ UNCHANGED released

StartClosing ==
    /\ S!StartClosing
    /\ UNCHANGED released

Close ==
    /\ S!Close
    /\ UNCHANGED released

Next ==
    \/ StartClosing
    \/ Close
    \/ \E c \in Calls :
        \/ Call(c)
        \/ Release(c)
        \/ \E o \in {"value", "cancelled"} : CallEnds(c, o)
    \/ \E s \in Subscriptions :
        \/ Subscribe(s)
        \/ SubscriptionStarts(s)
        \/ \E k \in StartFailureKinds : SubscriptionFails(s, k)
        \/ Occurrence(s)
        \/ \E e \in SubscriptionEndKinds : SubscriptionEnds(s, e)
    \/ \E x \in Work : Cancel(x)

StoppedSubscriptionEnds(s) ==
    /\ S!StoppedSubscriptionEnds(s)
    /\ UNCHANGED released

SessionFairness == WF_vars(StartClosing) /\ WF_vars(Close)

CallFairness == \A c \in Calls : WF_vars(\E o \in {"value", "cancelled"} : CallEnds(c, o))

SubscriptionFairness == \A s \in Subscriptions : WF_vars(StoppedSubscriptionEnds(s))

Spec == Init /\ [][Next]_vars /\ SessionFairness /\ CallFairness /\ SubscriptionFairness

\* Step refinement of Session: every FixtureSession step is a Session step or stutters Session variables.
RefinesSession == [][S!Next]_S!vars

\* everystate names a violated temporal property only when the property has one branch and is defined
\* directly in the module, so these properties quantify inside [] and are written directly here.
EveryCallEnds == [](\A c \in Calls : phase[c] = "running" => <>Ended(c))

EverySubscriptionEnds == [](\A s \in Subscriptions : phase[s] \in {"pending", "active"} => <>Ended(s))

ClosingEndsEverything == ~Open ~> \A x \in Work : phase[x] \in {"unsent", "ended"}

HeldCallCancelledOnlyByOwnCancelOrClose ==
    \A c \in Calls : Ended(c) /\ outcome[c] = "cancelled" => c \in cancelled \/ ~Open

HeldCallValueOnlyAfterRelease ==
    \A c \in Calls : Ended(c) /\ outcome[c] = "value" => c \in released
====
