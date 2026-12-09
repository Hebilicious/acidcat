---- MODULE WebhookBroken ----
EXTENDS Webhook

SubscribeOverLimit(p, k) ==
    /\ status[p][k] \in InactiveStatuses
    /\ sub[p][k] /= "running"
    /\ Counted(p) >= MaxPerPrincipal
    /\ status' = [status EXCEPT ![p][k] = "verifying"]
    /\ UNCHANGED <<sub, renewalRefused>>

UnsubscribeWithoutCancel(p, k) ==
    /\ status[p][k] = "active"
    /\ sub[p][k] = "running"
    /\ status' = [status EXCEPT ![p][k] = "unsubscribed"]
    /\ UNCHANGED <<sub, renewalRefused>>

RefuseRenewalAtLimit(p, k) ==
    /\ status[p][k] = "active"
    /\ Counted(p) = MaxPerPrincipal
    /\ renewalRefused' = TRUE
    /\ UNCHANGED <<status, sub>>

BrokenLimitRespectedPerPrincipal ==
    Init /\ [][Next \/ \E p \in Principals, k \in Keys : SubscribeOverLimit(p, k)]_vars

BrokenEndedWebhookCancelsSubscription ==
    Init /\ [][Next \/ \E p \in Principals, k \in Keys : UnsubscribeWithoutCancel(p, k)]_vars

BrokenRenewalAllowedAtLimit ==
    Init /\ [][Next \/ \E p \in Principals, k \in Keys : RefuseRenewalAtLimit(p, k)]_vars

BrokenEveryActiveWebhookEventuallyEnds ==
    Init /\ [][Next]_vars
====
