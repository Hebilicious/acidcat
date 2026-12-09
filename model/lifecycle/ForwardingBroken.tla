---- MODULE ForwardingBroken ----
EXTENDS Forwarding

TurnFailureIntoInternal(c) ==
    /\ clientPhase[c] = "forwarded"
    /\ upstreamPhase[c] = "ended"
    /\ upstreamOutcome[c] = "failure"
    /\ clientPhase' = [clientPhase EXCEPT ![c] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![c] = "internal"]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

TurnUnavailableIntoInternal(s) ==
    /\ clientPhase[s] = "forwarded"
    /\ upstreamPhase[s] = "failed"
    /\ upstreamOutcome[s] = "unavailable"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![s] = "internal"]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

TurnInternalIntoComplete(s) ==
    /\ clientPhase[s] \in {"forwarded", "active"}
    /\ upstreamPhase[s] = "ended"
    /\ upstreamOutcome[s] = "internal"
    /\ clientPhase' = [clientPhase EXCEPT ![s] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![s] = "complete"]
    /\ UNCHANGED <<upstreamPhase, upstreamOutcome, clientCancelled, upstreamCancelled, localRejected>>

ForwardInvalidInput(x) ==
    /\ clientPhase[x] = "validating"
    /\ upstreamPhase[x] = "unseen"
    /\ clientPhase' = [clientPhase EXCEPT ![x] = "ended"]
    /\ clientOutcome' = [clientOutcome EXCEPT ![x] = "invalid-input"]
    /\ upstreamPhase' = [upstreamPhase EXCEPT ![x] = IF x \in Calls THEN "running" ELSE "pending"]
    /\ localRejected' = localRejected \cup {x}
    /\ UNCHANGED <<upstreamOutcome, clientCancelled, upstreamCancelled>>

BrokenForwardCallOutcomeUnchanged ==
    Init /\ [][Next \/ \E c \in Calls : TurnFailureIntoInternal(c)]_vars

BrokenForwardSubscriptionFailureUnchanged ==
    Init /\ [][Next \/ \E s \in Subscriptions : TurnUnavailableIntoInternal(s)]_vars

BrokenForwardSubscriptionEndUnchanged ==
    Init /\ [][Next \/ \E s \in Subscriptions : TurnInternalIntoComplete(s)]_vars

BrokenForwardCancelPropagates == Init /\ [][Next]_vars

BrokenInvalidInputNotForwarded ==
    Init /\ [][Next \/ \E x \in Work : ForwardInvalidInput(x)]_vars
====
