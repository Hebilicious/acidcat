---- MODULE Webhook ----
EXTENDS Facts, FiniteSets, Naturals

CONSTANTS Principals, Keys, MaxPerPrincipal

VARIABLES status, sub, renewalRefused

vars == <<status, sub, renewalRefused>>

\* spec/surfaces/mcp.md, Webhook: a new subscription counts for the limit from the moment the server
\* accepts the request, also while the server verifies the URL.
Counted(p) == Cardinality({k \in Keys : status[p][k] \in {"verifying", "active"}})

InactiveStatuses == {"none", "unsubscribed", "expired", "terminated"}

Init ==
    /\ status = [p \in Principals |-> [k \in Keys |-> "none"]]
    /\ sub = [p \in Principals |-> [k \in Keys |-> "none"]]
    /\ renewalRefused = FALSE

SubscribeStart(p, k) ==
    /\ status[p][k] \in InactiveStatuses
    /\ sub[p][k] /= "running"
    /\ Counted(p) < MaxPerPrincipal
    /\ status' = [status EXCEPT ![p][k] = "verifying"]
    /\ sub' = [sub EXCEPT ![p][k] = "none"]
    /\ UNCHANGED renewalRefused

SubscribeRejectLimit(p, k) ==
    /\ status[p][k] \in InactiveStatuses
    /\ Counted(p) >= MaxPerPrincipal
    /\ UNCHANGED vars

VerifySucceeds(p, k) ==
    /\ status[p][k] = "verifying"
    /\ status' = [status EXCEPT ![p][k] = "active"]
    /\ sub' = [sub EXCEPT ![p][k] = "running"]
    /\ UNCHANGED renewalRefused

VerifyFails(p, k) ==
    /\ status[p][k] = "verifying"
    /\ status' = [status EXCEPT ![p][k] = "none"]
    /\ UNCHANGED <<sub, renewalRefused>>

\* spec/surfaces/mcp.md, Webhook: if a subscription has the key, the server renews it, even when the
\* principal is at MaxPerPrincipal.
Renew(p, k) ==
    /\ status[p][k] = "active"
    /\ UNCHANGED vars

Deliver(p, k) ==
    /\ status[p][k] = "active"
    /\ sub[p][k] = "running"
    /\ UNCHANGED vars

Complete(p, k) ==
    /\ status[p][k] = "active"
    /\ sub[p][k] = "running"
    /\ status' = [status EXCEPT ![p][k] = "none"]
    /\ sub' = [sub EXCEPT ![p][k] = "complete"]
    /\ UNCHANGED renewalRefused

\* spec/surfaces/mcp.md, Webhook: events/unsubscribe cancels the subscription.
Unsubscribe(p, k) ==
    /\ status[p][k] = "active"
    /\ status' = [status EXCEPT ![p][k] = "unsubscribed"]
    /\ sub' = [sub EXCEPT ![p][k] = IF sub[p][k] = "running" THEN "cancelled" ELSE sub[p][k]]
    /\ UNCHANGED renewalRefused

UnsubscribeNotFound(p, k) ==
    /\ status[p][k] \in InactiveStatuses
    /\ UNCHANGED vars

\* spec/surfaces/mcp.md, Webhook: when the lifetime ends with no renewal, the subscription is cancelled.
Expire(p, k) ==
    /\ status[p][k] = "active"
    /\ status' = [status EXCEPT ![p][k] = "expired"]
    /\ sub' = [sub EXCEPT ![p][k] = IF sub[p][k] = "running" THEN "cancelled" ELSE sub[p][k]]
    /\ UNCHANGED renewalRefused

\* spec/surfaces/mcp.md, Webhook: when the subscription ends with internal, the server sends terminated
\* and the subscription ends.
TerminateInternal(p, k) ==
    /\ status[p][k] = "active"
    /\ sub[p][k] = "running"
    /\ status' = [status EXCEPT ![p][k] = "terminated"]
    /\ sub' = [sub EXCEPT ![p][k] = "failed"]
    /\ UNCHANGED renewalRefused

Next ==
    \E p \in Principals, k \in Keys :
        \/ SubscribeStart(p, k)
        \/ SubscribeRejectLimit(p, k)
        \/ VerifySucceeds(p, k)
        \/ VerifyFails(p, k)
        \/ Renew(p, k)
        \/ Deliver(p, k)
        \/ Complete(p, k)
        \/ Unsubscribe(p, k)
        \/ UnsubscribeNotFound(p, k)
        \/ Expire(p, k)
        \/ TerminateInternal(p, k)

WebhookFairness ==
    \A p \in Principals, k \in Keys :
        /\ WF_vars(VerifySucceeds(p, k) \/ VerifyFails(p, k))
        /\ WF_vars(Expire(p, k))

Spec == Init /\ [][Next]_vars /\ WebhookFairness

LimitRespectedPerPrincipal ==
    \A p \in Principals : Counted(p) <= MaxPerPrincipal

EndedWebhookCancelsSubscription ==
    \A p \in Principals, k \in Keys :
        status[p][k] \in {"unsubscribed", "expired", "terminated"} => sub[p][k] /= "running"

RenewalAllowedAtLimit == ~renewalRefused

\* everystate names a violated temporal property only when the property has one branch, so this
\* property quantifies inside [] and not around ~>.
EveryActiveWebhookEventuallyEnds ==
    [](\A p \in Principals, k \in Keys :
        status[p][k] \in {"verifying", "active"} => <>(status[p][k] \notin {"verifying", "active"}))
====
