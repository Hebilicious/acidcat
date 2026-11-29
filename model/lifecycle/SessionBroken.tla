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

LateCallGivesValue(c) ==
    /\ phase[c] = "running"
    /\ c \in late
    /\ End(c, "value")

StartsAfterClosing(s) ==
    /\ phase[s] = "pending"
    /\ ~Open
    /\ phase' = [phase EXCEPT ![s] = "active"]
    /\ UNCHANGED <<session, outcome, cancelled, late>>

ClosingCancelsSubscription(s) ==
    /\ phase[s] = "active"
    /\ ~Open
    /\ s \notin cancelled
    /\ End(s, "cancelled")

BrokenEndsOnce == Init /\ [][Next \/ \E c \in Calls : EndsAgain(c)]_vars

BrokenCancelEndsNoOther == Init /\ [][Next \/ \E x \in Work, c \in Calls : CancelEndsAnother(x, c)]_vars

BrokenLateCallsAreCancelled == Init /\ [][Next \/ \E c \in Calls : LateCallGivesValue(c)]_vars

BrokenClosingStopsSubscribing == Init /\ [][Next \/ \E s \in Subscriptions : StartsAfterClosing(s)]_vars

BrokenClosingCompletesSubscriptions ==
    Init /\ [][Next \/ \E s \in Subscriptions : ClosingCancelsSubscription(s)]_vars

BrokenEveryCallEnds == Init /\ [][Next]_vars /\ SessionFairness /\ SubscriptionFairness

BrokenEverySubscriptionEnds == Init /\ [][Next]_vars /\ SessionFairness /\ CallFairness

BrokenClosingEndsEverything ==
    /\ Init /\ [][Next]_vars /\ SessionFairness /\ SubscriptionFairness
    /\ \A c \in Calls : WF_vars(Open /\ \E o \in CallOutcomes : CallEnds(c, o))
====
