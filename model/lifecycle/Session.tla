---- MODULE Session ----
EXTENDS Facts

CONSTANTS Calls, Subscriptions

VARIABLES session, phase, outcome, cancelled, late

vars == <<session, phase, outcome, cancelled, late>>

Work == Calls \cup Subscriptions

\* spec/invocation.md, Outcomes
CallOutcomes == {"value", "failure"} \cup CallFailureKinds

\* spec/events.md, Subscribing: a subscription that cannot start fails before the first occurrence with
\* any call failure kind.
StartFailureKinds == CallFailureKinds

SubscriptionEndKinds == {"complete", "cancelled", "internal"}

Ended(x) == phase[x] = "ended"

Open == session = "open"

Init ==
    /\ session = "open"
    /\ phase = [x \in Work |-> "unsent"]
    /\ outcome = [x \in Work |-> "none"]
    /\ cancelled = {}
    /\ late = {}

End(x, o) ==
    /\ phase' = [phase EXCEPT ![x] = "ended"]
    /\ outcome' = [outcome EXCEPT ![x] = o]
    /\ UNCHANGED <<session, cancelled, late>>

Call(c) ==
    /\ phase[c] = "unsent"
    /\ phase' = [phase EXCEPT ![c] = "running"]
    /\ late' = IF Open THEN late ELSE late \cup {c}
    /\ UNCHANGED <<session, outcome, cancelled>>

\* spec/invocation.md, Sessions: a call after the session starts to close fails as cancelled. The session
\* also cancels the calls that run, but as with a cancel of the client, a call can end with its result first.
CallEnds(c, o) ==
    /\ phase[c] = "running"
    /\ o \in IF c \in late THEN {"cancelled"} ELSE CallOutcomes
    /\ End(c, o)

Subscribe(s) ==
    /\ phase[s] = "unsent"
    /\ phase' = [phase EXCEPT ![s] = "pending"]
    /\ late' = IF Open THEN late ELSE late \cup {s}
    /\ UNCHANGED <<session, outcome, cancelled>>

\* spec/events.md, Sessions and concurrency: a subscription that starts after the session starts to
\* close fails as cancelled. The provider can start or fail a subscription before that time, and the
\* client reads it after, so the rule applies to a subscription that the client sent after that time.
SubscriptionStarts(s) ==
    /\ phase[s] = "pending"
    /\ s \notin late
    /\ phase' = [phase EXCEPT ![s] = "active"]
    /\ UNCHANGED <<session, outcome, cancelled, late>>

SubscriptionFails(s, k) ==
    /\ phase[s] = "pending"
    /\ k \in IF s \in late THEN {"cancelled"} ELSE StartFailureKinds
    /\ End(s, k)

\* spec/events.md, Ending: through a protocol surface, the client can get occurrences after it cancels a
\* subscription, until the subscription ends. A language surface gives none after a cancellation
\* (spec/surfaces/programmatic.md, Event handles), which is one of the orders that the model allows.
Occurrence(s) ==
    /\ phase[s] = "active"
    /\ UNCHANGED vars

\* spec/events.md, Ending, and Sessions and concurrency: only a subscription that the client stops
\* ends as cancelled. When the session starts to close, each subscription ends as complete. The client
\* can still read an internal end after that time, because a surface gives the end of a subscription after
\* the occurrences that the client did not read (spec/surfaces/programmatic.md, Event handles).
SubscriptionEnds(s, e) ==
    /\ phase[s] = "active"
    /\ e \in IF s \in cancelled THEN SubscriptionEndKinds ELSE SubscriptionEndKinds \ {"cancelled"}
    /\ End(s, e)

\* spec/invocation.md, Cancellation and concurrency, and spec/events.md, Sessions and concurrency:
\* the client cancels one call or one subscription, and only that one stops.
Cancel(x) ==
    /\ phase[x] \in {"running", "pending", "active"}
    /\ x \notin cancelled
    /\ cancelled' = cancelled \cup {x}
    /\ UNCHANGED <<session, phase, outcome, late>>

StartClosing ==
    /\ session = "open"
    /\ session' = "closing"
    /\ UNCHANGED <<phase, outcome, cancelled, late>>

Close ==
    /\ session = "closing"
    /\ session' = "closed"
    /\ UNCHANGED <<phase, outcome, cancelled, late>>

Next ==
    \/ StartClosing
    \/ Close
    \/ \E c \in Calls : Call(c) \/ \E o \in CallOutcomes : CallEnds(c, o)
    \/ \E s \in Subscriptions :
        \/ Subscribe(s)
        \/ SubscriptionStarts(s)
        \/ \E k \in StartFailureKinds : SubscriptionFails(s, k)
        \/ Occurrence(s)
        \/ \E e \in SubscriptionEndKinds : SubscriptionEnds(s, e)
    \/ \E x \in Work : Cancel(x)

Stopped(s) == s \in cancelled \/ ~Open

StoppedSubscriptionEnds(s) ==
    /\ Stopped(s)
    /\ \/ \E k \in StartFailureKinds : SubscriptionFails(s, k)
       \/ \E e \in SubscriptionEndKinds \ {"internal"} : SubscriptionEnds(s, e)

\* spec/README.md, Vocabulary: a session opens, and later it closes.
SessionFairness == WF_vars(StartClosing) /\ WF_vars(Close)

\* spec/invocation.md: each call ends exactly one time.
CallFairness == \A c \in Calls : WF_vars(\E o \in CallOutcomes : CallEnds(c, o))

\* spec/events.md, Design notes: only the client or the end of the session stops a subscription.
SubscriptionFairness == \A s \in Subscriptions : WF_vars(StoppedSubscriptionEnds(s))

Spec == Init /\ [][Next]_vars /\ SessionFairness /\ CallFairness /\ SubscriptionFairness

EndsOnce == [][\A x \in Work : Ended(x) => Ended(x)' /\ outcome'[x] = outcome[x]]_vars

CancelEndsNoOther ==
    [][\A x \in Work : x \notin cancelled /\ x \in cancelled' =>
        \A y \in Work \ {x} : Ended(y)' => Ended(y)]_vars

LateWorkIsCancelled ==
    [][\A x \in late : phase'[x] /= phase[x] => Ended(x)' /\ outcome'[x] = "cancelled"]_vars

ClosingCancelsNoSubscription ==
    [][\A s \in Subscriptions : ~Open /\ phase[s] = "active" /\ s \notin cancelled /\ Ended(s)' =>
        outcome'[s] /= "cancelled"]_vars

\* everystate names a violated temporal property only when the property has one branch, so these two
\* properties quantify inside [] and not around ~>.
EveryCallEnds == [](\A c \in Calls : phase[c] = "running" => <>Ended(c))

EverySubscriptionEnds == [](\A s \in Subscriptions : phase[s] \in {"pending", "active"} => <>Ended(s))

ClosingEndsEverything == ~Open ~> \A x \in Work : phase[x] \in {"unsent", "ended"}
====
