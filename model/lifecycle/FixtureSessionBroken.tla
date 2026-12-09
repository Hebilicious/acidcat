---- MODULE FixtureSessionBroken ----
EXTENDS FixtureSession

ReopenSession ==
    /\ session = "closed"
    /\ session' = "open"
    /\ UNCHANGED <<phase, outcome, cancelled, late, released>>

\* Cancelling one call causes a different held call to end as cancelled in a separate step while the
\* session is still open and the other call was not cancelled.
CancelTriggersOtherEnd(c) ==
    /\ phase[c] = "running"
    /\ Open
    /\ c \notin cancelled
    /\ \E other \in Calls \ {c} : other \in cancelled
    /\ S!End(c, "cancelled")
    /\ UNCHANGED released

EndsValueBeforeRelease(c) ==
    /\ phase[c] = "running"
    /\ c \notin late
    /\ c \notin released
    /\ S!End(c, "value")
    /\ UNCHANGED released

BrokenRefinesSession == Init /\ [][Next \/ ReopenSession]_vars

BrokenEveryCallEnds == Init /\ [][Next]_vars /\ SessionFairness /\ SubscriptionFairness

BrokenEverySubscriptionEnds == Init /\ [][Next]_vars /\ SessionFairness /\ CallFairness

BrokenClosingEndsEverything ==
    /\ Init /\ [][Next]_vars /\ SessionFairness /\ SubscriptionFairness
    /\ \A c \in Calls : WF_vars(Open /\ \E o \in {"value", "cancelled"} : CallEnds(c, o))

BrokenHeldCallCancelledOnlyByOwnCancelOrClose ==
    Init /\ [][Next \/ \E c \in Calls : CancelTriggersOtherEnd(c)]_vars

BrokenHeldCallValueOnlyAfterRelease ==
    Init /\ [][Next \/ \E c \in Calls : EndsValueBeforeRelease(c)]_vars
====
