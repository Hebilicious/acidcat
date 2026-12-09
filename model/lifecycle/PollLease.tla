---- MODULE PollLease ----
EXTENDS Facts

CONSTANTS Keys

VARIABLES lease, sub, faultPending

vars == <<lease, sub, faultPending>>

Init ==
    /\ lease = [k \in Keys |-> "none"]
    /\ sub = [k \in Keys |-> "none"]
    /\ faultPending = [k \in Keys |-> FALSE]

\* spec/surfaces/mcp.md, Poll: no lease for the key starts a lease with a new subscription.
PollOpen(k) ==
    /\ lease[k] \in {"none", "expired"}
    /\ sub[k] /= "running"
    /\ ~faultPending[k]
    /\ lease' = [lease EXCEPT ![k] = "active"]
    /\ sub' = [sub EXCEPT ![k] = "running"]
    /\ UNCHANGED faultPending

\* spec/surfaces/mcp.md, Poll: if a poll fails before the subscription starts, the server starts no lease.
PollFailStart(k) ==
    /\ lease[k] \in {"none", "expired"}
    /\ sub[k] /= "running"
    /\ ~faultPending[k]
    /\ lease' = [lease EXCEPT ![k] = "none"]
    /\ sub' = [sub EXCEPT ![k] = "failed"]
    /\ UNCHANGED faultPending

\* spec/surfaces/mcp.md, Poll: each poll renews its lease.
PollRenew(k) ==
    /\ lease[k] = "active"
    /\ ~faultPending[k]
    /\ UNCHANGED vars

\* spec/surfaces/mcp.md, Poll: when the subscription of a lease is complete, the lease keeps its buffer
\* until the lease ends.
SubCompletes(k) ==
    /\ lease[k] = "active"
    /\ sub[k] = "running"
    /\ ~faultPending[k]
    /\ sub' = [sub EXCEPT ![k] = "complete"]
    /\ UNCHANGED <<lease, faultPending>>

\* spec/surfaces/mcp.md, Poll: when the subscription ends with internal, the next poll with the key gets
\* the error -32603 and the lease ends.
SubFailsInternal(k) ==
    /\ lease[k] = "active"
    /\ sub[k] = "running"
    /\ ~faultPending[k]
    /\ sub' = [sub EXCEPT ![k] = "failed"]
    /\ faultPending' = [faultPending EXCEPT ![k] = TRUE]
    /\ UNCHANGED lease

PollReportsInternal(k) ==
    /\ lease[k] = "active"
    /\ faultPending[k]
    /\ lease' = [lease EXCEPT ![k] = "none"]
    /\ faultPending' = [faultPending EXCEPT ![k] = FALSE]
    /\ UNCHANGED sub

\* spec/surfaces/mcp.md, Poll: a lease that gets no poll for the lease time ends, and its subscription is
\* cancelled.
LeaseExpires(k) ==
    /\ lease[k] = "active"
    /\ lease' = [lease EXCEPT ![k] = "expired"]
    /\ sub' = [sub EXCEPT ![k] = IF sub[k] = "running" THEN "cancelled" ELSE sub[k]]
    /\ faultPending' = [faultPending EXCEPT ![k] = FALSE]

Next ==
    \E k \in Keys :
        \/ PollOpen(k)
        \/ PollFailStart(k)
        \/ PollRenew(k)
        \/ SubCompletes(k)
        \/ SubFailsInternal(k)
        \/ PollReportsInternal(k)
        \/ LeaseExpires(k)

LeaseFairness == \A k \in Keys : WF_vars(LeaseExpires(k))

Spec == Init /\ [][Next]_vars /\ LeaseFairness

ExpiredLeaseCancelsSubscription ==
    \A k \in Keys : lease[k] = "expired" => sub[k] /= "running"

StartFailureLeavesNoLease ==
    \A k \in Keys : (sub[k] = "failed" /\ ~faultPending[k]) => lease[k] /= "active"

InternalErrorEndsLease ==
    [][\A k \in Keys : (faultPending[k] /\ ~faultPending'[k]) => lease'[k] /= "active"]_vars

\* everystate names a violated temporal property only when the property has one branch, so this
\* property quantifies inside [] and not around ~>.
EveryActiveLeaseEventuallyEnds ==
    [](\A k \in Keys : lease[k] = "active" => <>(lease[k] /= "active"))
====
