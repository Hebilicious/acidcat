---- MODULE PollLeaseBroken ----
EXTENDS PollLease

LeaseExpiresWithoutCancel(k) ==
    /\ lease[k] = "active"
    /\ sub[k] = "running"
    /\ lease' = [lease EXCEPT ![k] = "expired"]
    /\ UNCHANGED <<sub, faultPending>>

PollFailStartKeepsLease(k) ==
    /\ lease[k] \in {"none", "expired"}
    /\ sub[k] /= "running"
    /\ ~faultPending[k]
    /\ lease' = [lease EXCEPT ![k] = "active"]
    /\ sub' = [sub EXCEPT ![k] = "failed"]
    /\ UNCHANGED faultPending

PollReportsInternalKeepsLease(k) ==
    /\ lease[k] = "active"
    /\ faultPending[k]
    /\ faultPending' = [faultPending EXCEPT ![k] = FALSE]
    /\ UNCHANGED <<lease, sub>>

BrokenExpiredLeaseCancelsSubscription ==
    Init /\ [][Next \/ \E k \in Keys : LeaseExpiresWithoutCancel(k)]_vars

BrokenStartFailureLeavesNoLease ==
    Init /\ [][Next \/ \E k \in Keys : PollFailStartKeepsLease(k)]_vars

BrokenInternalErrorEndsLease ==
    Init /\ [][Next \/ \E k \in Keys : PollReportsInternalKeepsLease(k)]_vars

BrokenEveryActiveLeaseEventuallyEnds ==
    Init /\ [][Next]_vars
====
