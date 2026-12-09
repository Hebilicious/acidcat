---- MODULE SessionBroken ----
EXTENDS Session

EndsAgain(c) ==
    /\ Ended(c)
    /\ outcome[c] /= "cancelled"
    /\ End(c, "cancelled")

CancelEndsAnother(x, c) ==
    /\ c /= x
    /\ phase[c] = "running"
    /\ phase[x] \in {"running", "pending", "active"}
    /\ x \notin cancelled
    /\ cancelled' = cancelled \cup {x}
    /\ phase' = [phase EXCEPT ![c] = "ended"]
    /\ outcome' = [outcome EXCEPT ![c] = "cancelled"]
    /\ UNCHANGED <<session, late>>

LateSubscriptionStarts(s) ==
    /\ phase[s] = "pending"
    /\ s \in late
    /\ phase' = [phase EXCEPT ![s] = "active"]
    /\ UNCHANGED <<session, outcome, cancelled, late>>

ClosingCancelsSubscription(s) ==
    /\ phase[s] = "active"
    /\ ~Open
    /\ s \notin cancelled
    /\ End(s, "cancelled")

BrokenEndsOnce == Init /\ [][Next \/ \E c \in Calls : EndsAgain(c)]_vars

BrokenCancelEndsNoOther == Init /\ [][Next \/ \E x \in Work, c \in Calls : CancelEndsAnother(x, c)]_vars

BrokenLateWorkIsCancelled == Init /\ [][Next \/ \E s \in Subscriptions : LateSubscriptionStarts(s)]_vars

BrokenClosingCancelsNoSubscription ==
    Init /\ [][Next \/ \E s \in Subscriptions : ClosingCancelsSubscription(s)]_vars

BrokenEveryCallEnds == Init /\ [][Next]_vars /\ SessionFairness /\ SubscriptionFairness

BrokenEverySubscriptionEnds == Init /\ [][Next]_vars /\ SessionFairness /\ CallFairness

BrokenClosingEndsEverything ==
    /\ Init /\ [][Next]_vars /\ SessionFairness /\ SubscriptionFairness
    /\ \A c \in Calls : WF_vars(Open /\ \E o \in CallOutcomes : CallEnds(c, o))
====
