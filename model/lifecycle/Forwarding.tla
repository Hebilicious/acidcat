---- MODULE Forwarding ----
EXTENDS Facts

CONSTANTS Calls, Subscriptions

VARIABLES clientPhase, clientOutcome, upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected

vars == <<clientPhase, clientOutcome, upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

Work == Calls \cup Subscriptions

CallOutcomes == {"value", "failure"} \cup CallFailureKinds

StartFailureKinds == CallFailureKinds

SubscriptionEndKinds == {"complete", "cancelled", "internal"}

Init ==
    /\ clientPhase = [x \in Work |-> "unsent"]
    /\ clientOutcome = [x \in Work |-> "none"]
    /\ upstreamPhase = [x \in Work |-> "unseen"]
    /\ upstreamOutcome = [x \in Work |-> "none"]
    /\ clientCancelled = {}
    /\ upstreamCancelled = {}
    /\ localRejected = {}

ClientCall(c) ==
    /\ clientPhase[c] = "unsent"
    /\ clientPhase' = [clientPhase EXCEPT ![c] = "validating"]
    /\ UNCHANGED <<clientOutcome, upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

\* spec/invocation.md, Forwarding: the first provider validates the input before forwarding.
ProxyRejectInvalid(x) ==
    /\ clientPhase[x] = "validating"
    /\ upstreamPhase[x] = "unseen"
    /\ clientPhase' = [clientPhase EXCEPT ![x] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![x] = "invalid-input"]
    /\ localRejected' = localRejected \cup {x}
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled>>

ProxyCancelValidating(x) ==
    /\ clientPhase[x] = "validating"
    /\ x \in clientCancelled
    /\ upstreamPhase[x] = "unseen"
    /\ clientPhase' = [clientPhase EXCEPT ![x] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![x] = "cancelled"]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

ProxyForwardCall(c) ==
    /\ clientPhase[c] = "validating"
    /\ upstreamPhase[c] = "unseen"
    /\ clientPhase' = [clientPhase EXCEPT ![c] = "forwarded"]
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![c] = "running"]
    /\ UNCHANGED <<clientOutcome, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

UpstreamCallEnds(c, o) ==
    /\ upstreamPhase[c] = "running"
    /\ o \in CallOutcomes
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![c] = "ended"]
    /\ upstreamOutcome' = [upstreamOutcome EXCEPT ![c] = o]
    /\ UNCHANGED <<clientPhase, clientOutcome, clientCancelled, upstreamCancelled, localRejected>>

\* spec/invocation.md, Forwarding: the outcome of the second provider reaches the client without change.
ProxyDeliverCall(c) ==
    /\ clientPhase[c] = "forwarded"
    /\ upstreamPhase[c] = "ended"
    /\ clientPhase' = [clientPhase EXCEPT ![c] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![c] = upstreamOutcome[c]]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

ClientSubscribe(s) ==
    /\ clientPhase[s] = "unsent"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "validating"]
    /\ UNCHANGED <<clientOutcome, upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

ProxyForwardSubscription(s) ==
    /\ clientPhase[s] = "validating"
    /\ upstreamPhase[s] = "unseen"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "forwarded"]
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![s] = "pending"]
    /\ UNCHANGED <<clientOutcome, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

UpstreamSubscriptionFails(s, k) ==
    /\ upstreamPhase[s] = "pending"
    /\ k \in StartFailureKinds
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![s] = "failed"]
    /\ upstreamOutcome' = [upstreamOutcome EXCEPT ![s] = k]
    /\ UNCHANGED <<clientPhase, clientOutcome, clientCancelled, upstreamCancelled, localRejected>>

\* spec/invocation.md, Forwarding: if the second provider refuses the subscription, the subscription
\* fails with that call failure without change.
ProxyDeliverSubscriptionFailure(s) ==
    /\ clientPhase[s] = "forwarded"
    /\ upstreamPhase[s] = "failed"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![s] = upstreamOutcome[s]]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

UpstreamSubscriptionStarts(s) ==
    /\ upstreamPhase[s] = "pending"
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![s] = "active"]
    /\ UNCHANGED <<clientPhase, clientOutcome, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

ProxySubscriptionStarts(s) ==
    /\ clientPhase[s] = "forwarded"
    /\ upstreamPhase[s] = "active"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "active"]
    /\ UNCHANGED <<clientOutcome, upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

Occurrence(s) ==
    /\ clientPhase[s] = "active"
    /\ upstreamPhase[s] = "active"
    /\ UNCHANGED vars

UpstreamSubscriptionEnds(s, e) ==
    /\ upstreamPhase[s] = "active"
    /\ e \in IF s \in upstreamCancelled THEN SubscriptionEndKinds ELSE SubscriptionEndKinds \ {"cancelled"}
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![s] = "ended"]
    /\ upstreamOutcome' = [upstreamOutcome EXCEPT ![s] = e]
    /\ UNCHANGED <<clientPhase, clientOutcome, clientCancelled, upstreamCancelled, localRejected>>

\* spec/invocation.md, Forwarding: the subscription ends when the subscription of the second provider ends.
ProxyDeliverSubscriptionEnd(s) ==
    /\ clientPhase[s] \in {"forwarded", "active"}
    /\ upstreamPhase[s] = "ended"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![s] = upstreamOutcome[s]]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

ClientCancel(x) ==
    /\ clientPhase[x] \in {"validating", "forwarded", "active"}
    /\ x \notin clientCancelled
    /\ clientCancelled' = clientCancelled \cup {x}
    /\ UNCHANGED <<clientPhase, clientOutcome, upstreamPhase, upstreamOutcome, upstreamCancelled, localRejected>>

\* spec/invocation.md, Forwarding: when the client cancels the call or the subscription, the first
\* provider cancels the forwarded call or subscription.
PropagateCancel(x) ==
    /\ x \in clientCancelled
    /\ x \notin upstreamCancelled
    /\ upstreamPhase[x] \in {"running", "pending", "active"}
    /\ upstreamCancelled' = upstreamCancelled \cup {x}
    /\ UNCHANGED <<clientPhase, clientOutcome, upstreamPhase, upstreamOutcome, clientCancelled, localRejected>>

Next ==
    \/ \E x \in Work :
        \/ ProxyRejectInvalid(x)
        \/ ProxyCancelValidating(x)
        \/ ClientCancel(x)
        \/ PropagateCancel(x)
    \/ \E c \in Calls :
        \/ ClientCall(c)
        \/ ProxyForwardCall(c)
        \/ \E o \in CallOutcomes : UpstreamCallEnds(c, o)
        \/ ProxyDeliverCall(c)
    \/ \E s \in Subscriptions :
        \/ ClientSubscribe(s)
        \/ ProxyForwardSubscription(s)
        \/ \E k \in StartFailureKinds : UpstreamSubscriptionFails(s, k)
        \/ ProxyDeliverSubscriptionFailure(s)
        \/ UpstreamSubscriptionStarts(s)
        \/ ProxySubscriptionStarts(s)
        \/ Occurrence(s)
        \/ \E e \in SubscriptionEndKinds : UpstreamSubscriptionEnds(s, e)
        \/ ProxyDeliverSubscriptionEnd(s)

CancelFairness == \A x \in Work : WF_vars(PropagateCancel(x))

Spec == Init /\ [][Next]_vars /\ CancelFairness

ForwardCallOutcomeUnchanged ==
    \A c \in Calls :
        clientPhase[c] = "ended" /\ upstreamPhase[c] = "ended" =>
            clientOutcome[c] = upstreamOutcome[c]

ForwardSubscriptionFailureUnchanged ==
    \A s \in Subscriptions :
        clientPhase[s] = "ended" /\ upstreamPhase[s] = "failed" =>
            clientOutcome[s] = upstreamOutcome[s]

ForwardSubscriptionEndUnchanged ==
    \A s \in Subscriptions :
        clientPhase[s] = "ended" /\ upstreamPhase[s] = "ended" =>
            clientOutcome[s] = upstreamOutcome[s]

\* everystate names a violated temporal property only when the property has one branch, so this
\* property quantifies inside [] and not around ~>.
ForwardCancelPropagates ==
    [](\A x \in Work :
        (x \in clientCancelled /\ upstreamPhase[x] \in {"running", "pending", "active"}) =>
            <>(x \in upstreamCancelled \/ upstreamPhase[x] \in {"failed", "ended"}))

InvalidInputNotForwarded ==
    \A x \in localRejected : upstreamPhase[x] = "unseen"
====
